/** What every git command works with: the repository, where it writes, and what it asks of the shell. */
import type { ProcessIO, Running } from "@/lib/process";
import { Input, rawText } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { openEditor } from "@/commands/linux/editors";
import { note } from "@/commands/linux/util";
import { boolOf, Config } from "@/lib/git/config";
import { Failed, Fatal, setQuotePath } from "@/lib/git/errors";
import { Files } from "@/lib/git/files";
import { Paint, painter } from "@/lib/git/patch";
import { configPaths, discover, isTrusted, Repo, Where } from "@/lib/git/repo";
import type { Args, Row } from "./options";

type Result = number | void;

/** One of git's commands: `git NAME`. */
export interface Sub {
  name: string;
  /** What it is for, in a line. */
  about: string;
  usage: string[];
  options?: Row[];
  /** For its manual page. */
  details?: string;
  examples?: [command: string, meaning: string][];
  /** Its output goes through the pager when it is long. */
  pages?: boolean | ((args: Args) => boolean);
  /** It reads its words itself. */
  own?: boolean;
  /** Options that are not in the list are left for it, in `args.rest`. */
  loose?: boolean;
  /** The first word ends the options. */
  stop?: boolean;
  /** Not listed by `git help`, nor offered by Tab. */
  hidden?: boolean;
  run(args: Args, git: Git, words: string[]): Result | Running<Result>;
}

export class Git {
  /** Text kept for the pager. */
  private held: string | null = null;
  private found?: Repo;
  /** A repository that belongs to someone else, which is not read. */
  private strange?: string;
  private wantsColour?: boolean;
  /** The words after the name of the command, as typed. */
  words: string[] = [];

  constructor(
    readonly session: ShellSession,
    readonly io: ProcessIO,
    /** From -c. */
    readonly given: [string, string | null][] = [],
    private where?: Partial<Where>
  ) {}

  get env(): Record<string, string> {
    return this.session.envVars;
  }

  // ---- The repository ------------------------------------------------------------

  /** The repository the shell is in, or null. */
  get maybeRepo(): Repo | null {
    if (this.found) return this.found;
    const { session, env } = this;
    const gitDir = this.where?.gitDir ?? env.GIT_DIR;
    let where: Where | null;
    if (gitDir) {
      const at = session.resolvePath(gitDir);
      if (!session.getFile(`${at}/HEAD`)) throw new Fatal(`not a git repository: '${gitDir}'`);
      where = { gitDir: at, workTree: session.resolvePath(this.where?.workTree ?? env.GIT_WORK_TREE ?? ".") };
    } else where = discover(new Files(session), session.cwd);
    if (where && !gitDir && !isTrusted(new Files(session), where)) {
      this.strange = where.workTree ?? where.gitDir;
      return null;
    }
    if (where) {
      this.found = new Repo(session, where, this.given);
      setQuotePath(this.found.config.bool("core.quotepath", true));
    }
    return this.found ?? null;
  }

  get repo(): Repo {
    const repo = this.maybeRepo;
    if (this.strange) throw new Failed(`fatal: detected dubious ownership in repository at '${this.strange}'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory ${this.strange}\n`, 128);
    if (!repo) throw new Fatal("not a git repository (or any of the parent directories): .git");
    return repo;
  }

  /** A repository with files to work on. */
  get work(): Repo {
    if (!this.repo.workTree) throw new Fatal("this operation must be run in a work tree");
    return this.repo;
  }

  /** The same, for a command that changes the index. */
  get toChange(): Repo {
    const { work } = this;
    if (!this.session.can(work.gitDir, "w")) throw new Fatal(`Unable to create '${work.stagePath}.lock': Permission denied`);
    return work;
  }

  /** Settings, inside a repository or not. */
  get config(): Config {
    return this.maybeRepo?.config ?? new Config(new Files(this.session), configPaths(this.session), this.given);
  }

  // ---- Output ----------------------------------------------------------------------

  /** Whether the output is the pane. */
  get live(): boolean {
    return this.io.interpreter.isLive(this.io);
  }

  out(text: string): void {
    if (text === "") return;
    if (this.held !== null) this.held += text;
    else this.io.write([rawText(text)]);
  }

  /** To standard error. Only what went wrong is shown as an error; the rest is news. */
  err(text: string): void {
    for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) this.io.write([{ ...rawText(line, "error"), info: !/^(fatal|error):/.test(line) }]);
  }

  /** An aside from the simulator. */
  note(text: string): void {
    this.io.write([note(text)]);
  }

  /** "hint: ..." lines, unless the user turned that advice off. */
  hint(name: string, text: string): void {
    if (!this.config.bool(`advice.${name}`, true)) return;
    this.err(this.hintText(text));
  }
  hintText(text: string): string {
    return text.split("\n").map((l) => `${this.paint("advice.hint", l ? `hint: ${l}` : "hint: ")}\n`).join("");
  }

  hold(): void {
    this.held = "";
  }
  /** Give back what was kept, to print or to page. */
  release(): string {
    const text = this.held ?? "";
    this.held = null;
    return text;
  }

  /** --color=always, never or auto. */
  colour(when: string | boolean | undefined): void {
    if (when === undefined) return;
    if (when === "auto") this.wantsColour = undefined;
    else if (typeof when === "string" && !["always", "never"].includes(when)) throw new Failed(`error: option \`color' expects "always", "auto", or "never"\n`, 129);
    else this.wantsColour = when !== false && when !== "never";
  }

  get coloured(): boolean {
    if (this.wantsColour !== undefined) return this.wantsColour;
    const set = this.config.get("color.ui");
    if (set === "always") return true;
    return this.live && (set === undefined || set === "auto" || boolOf(set) !== false);
  }

  get paint(): Paint {
    return painter(this.maybeRepo, this.coloured);
  }

  /** Columns for --stat and the like. */
  get columns(): number {
    return this.live ? this.session.columns ?? 80 : 80;
  }

  // ---- Asking the shell --------------------------------------------------------------

  /** Run a program, and return its exit status. */
  *command(argv: string[], io: Partial<ProcessIO> = {}): Running {
    return yield* this.io.interpreter.call(argv, { ...this.io, ...io });
  }

  /** Run a line of shell, as aliases with "!", GIT_EDITOR and `bisect run` need. */
  *shell(source: string, args: string[] = [], io: Partial<ProcessIO> = {}): Running {
    return yield* this.io.interpreter.script(`${source}${args.length > 0 ? ' "$@"' : ""}\n`, source.split(" ")[0], args, { ...this.io, ...io });
  }

  /** Open a file in the user's editor and wait. A failure ends the command. */
  *edit(path: string, sequence = false): Running<void> {
    const { env, config, session } = this;
    const wanted = [sequence && env.GIT_SEQUENCE_EDITOR, sequence && config.get("sequence.editor"), env.GIT_EDITOR, config.get("core.editor"), env.VISUAL, env.EDITOR].find(Boolean) || "nano";
    const known = wanted.match(/^(?:\S*\/)?(vim?|nvim|nano|editor)(?: |$)/)?.[1];
    if (known && this.live) {
      const status = yield* openEditor(session, known.includes("v") ? "vim" : "nano", path);
      if (status !== 0) throw new Failed(`error: There was a problem with the editor '${wanted}'.\n`);
      return;
    }
    if (known) throw new Failed(`error: Terminal is dumb, but EDITOR unset\n`);
    const status = yield* this.shell(wanted, [path]);
    if (status !== 0) throw new Failed(`error: There was a problem with the editor '${wanted}'.\n`);
  }

  /** Run a hook, if there is one that can run. False when it says no. */
  *hook(name: string, args: string[] = [], input?: string): Running<boolean> {
    const { repo, session } = this;
    const dir = repo.config.get("core.hookspath");
    const path = `${dir ? session.resolvePath(dir, repo.workTree ?? repo.gitDir) : `${repo.commonDir}/hooks`}/${name}`;
    if (session.getFile(path)?.type !== "file") return true;
    if (!session.can(path, "x")) {
      this.hint("ignoredHook", `The '${path.replace(`${repo.workTree}/`, "")}' hook was ignored because it's not set as executable.\nYou can disable this warning with \`git config advice.ignoredHook false\`.`);
      return true;
    }
    const { cwd } = session;
    session.cwd = repo.workTree ?? repo.gitDir;
    try {
      // What a hook says goes to standard error, for the output to stay clean.
      return (yield* this.command([path, ...args], { out: this.io.err, in: new Input(input ?? "") })) === 0;
    } finally {
      session.cwd = cwd;
    }
  }

  /** Ask the user something, when there is someone to answer. */
  *ask(prompt: string): Running<string | null> {
    if (this.io.in) return this.io.in.line();
    if (!this.live) return null;
    return (yield { ask: { prompt } }) ?? null;
  }
}
