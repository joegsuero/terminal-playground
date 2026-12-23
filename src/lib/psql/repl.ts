/** psql at the keyboard: the lines of the pane go to it until \q. */
import { join } from "../bytes";
import { Interpreter } from "../interpreter";
import { Interrupt, ProcessIO, Running, Screen, waitOf } from "../process";
import type { Pause } from "../process";
import type { Attachable, CompletionResult, ExecResult, LiveRun, LiveStep, PaneSize } from "../repl";
import type { ShellSession } from "../ShellSession";
import { completeSql } from "./complete";
import { Feed, Outcome, Psql } from "./psql";

const HISTORY_FILE = ".psql_history";
/** Lines ~/.psql_history keeps: HISTSIZE. */
const HISTORY_SIZE = 500;
/** How the file keeps the line breaks of a statement typed over several lines. */
const BREAK = "\x01";

export class PsqlRepl implements Attachable {
  readonly farewell = "\\q";
  readonly language = "sql";
  commandHistory: string[];
  size?: PaneSize;
  private readonly screen = new Screen();
  private readonly psql: Psql;
  private readonly feed: Feed;
  /** The lines of the statement that is being typed. */
  private typed: string[] = [];

  /** @param psql connected already. From now on it writes to the pane. */
  constructor(psql: Psql, private readonly shell: ShellSession, io: ProcessIO) {
    this.psql = psql;
    const interpreter = new Interpreter(shell, this.screen);
    Object.assign(psql.io, { ...io, in: null, out: this.screen, err: this.screen.stderr, interpreter, write: (lines) => lines.forEach((l) => this.screen.write(l)) } satisfies ProcessIO);
    this.feed = new Feed(function* () {
      return (yield { ask: { prompt: "" } }) ?? null;
    }, undefined, true);
    this.commandHistory = (shell.vfs.getItem(this.historyPath)?.content ?? "").split("\n").filter(Boolean).map((l) => l.replaceAll(BREAK, "\n"));
    psql.history = this.commandHistory;
  }

  private get historyPath() {
    return `${this.shell.user.home}/${HISTORY_FILE}`;
  }

  execute(input: string): ExecResult {
    const { psql, feed } = this;
    this.typed.push(input);
    const source = this.typed.join("\n");
    const body = psql.line(input, feed);
    const finish = (outcome: Outcome | "stopped"): LiveStep => {
      const more = feed.buffer.text !== "" && outcome !== "stopped";
      if (!more) {
        this.remember(source);
        this.typed = [];
      }
      return { lines: this.screen.flush(), next: null, done: true, more: more || undefined, source, code: outcome === "ok" || outcome === "quit" ? 0 : 1, exit: outcome === "quit" || undefined };
    };
    const step = (resume: () => IteratorResult<Pause, Outcome>): LiveStep => {
      let result: IteratorResult<Pause, Outcome>;
      try {
        result = resume();
      } catch (e) {
        if (!(e instanceof Interrupt)) throw e;
        feed.reset();
        return finish("stopped");
      }
      if (result.done) return finish(result.value as Outcome);
      const pause = result.value as Pause;
      return {
        lines: this.screen.flush(),
        next: waitOf(pause) ?? null,
        ask: "ask" in pause ? pause.ask : undefined,
        frame: "frame" in pause ? pause.frame : undefined,
        until: "until" in pause ? pause.until : undefined,
      };
    };
    const { done, next, ...first } = step(() => body.next());
    if (done) return first;
    const signal = () => step(() => body.throw(new Interrupt()));
    const stream: LiveRun = { delay: next ?? 0, tick: (answer) => step(() => body.next(answer)), interrupt: () => signal().lines, signal };
    return { ...first, stream };
  }

  /** Keep a statement, with its lines, in the history. */
  private remember(text: string): void {
    const control = this.psql.variables.get("HISTCONTROL") ?? "none";
    if (!text.trim() || (/space|both/.test(control) && text.startsWith(" ")) || (/dups|both/.test(control) && this.commandHistory.at(-1) === text)) return;
    this.commandHistory.push(text);
    const { vfs, user } = this.shell;
    const line = `${text.replaceAll("\n", BREAK)}\n`;
    const before = vfs.getItem(this.historyPath)?.content ?? "";
    vfs.writeFile(this.historyPath, join(before, line).split("\n").slice(-HISTORY_SIZE - 1).join("\n"));
    if (before) return;
    vfs.chown(this.historyPath, user.name, user.groups[0]);
    vfs.chmod(this.historyPath, "-rw-------");
  }

  prompt(): string {
    return this.psql.prompt(this.feed);
  }
  welcome(): string {
    return "";
  }
  /** What the status bar says. */
  getStatus(): string {
    const { session } = this.psql;
    return session ? `${session.user}@${session.database}` : "not connected";
  }

  /** Ctrl+C at the prompt forgets the statement, and the \if it is in. */
  cancel(): void {
    this.typed = [];
    this.feed.reset();
    this.feed.ifs = [];
  }

  complete(before: string): CompletionResult {
    return completeSql(this.psql, this.shell, this.feed.buffer.text, before);
  }
}
