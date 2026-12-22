/** The list `docker compose` shows while it works: what it makes or removes, and how each thing is going. */
import { ANSI } from "@/lib/ansi";
import { rawText, Screen } from "@/lib/process";
import type { ProcessIO } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { info } from "@/commands/linux/util";

/** Whether what goes to standard error lands in the pane, where it can be drawn over. */
export const isOnScreen = ({ io }: { io: ProcessIO }) => io.interpreter.screen instanceof Screen && io.err === io.interpreter.screen.stderr;

interface Row {
  label: string;
  state: string;
  done: boolean;
  failed: boolean;
  started: number;
  ended: number;
}

export class Board {
  private rows: Row[] = [];
  private drawn = 0;
  private readonly tty: boolean;

  constructor(
    private readonly client: { io: ProcessIO; session: ShellSession },
    private readonly verb = "Running",
    private readonly quiet = false
  ) {
    this.tty = isOnScreen(client);
  }

  /** How something is going. The last state is the one that stays. */
  set(label: string, state: string, how: "working" | "done" | "failed" = "done") {
    let row = this.rows.find((r) => r.label === label);
    if (!row) this.rows.push((row = { label, state, done: false, failed: false, started: Date.now(), ended: 0 }));
    Object.assign(row, { state, done: how !== "working", failed: how === "failed", ended: Date.now() });
    // Without a place to draw over, each change is a line.
    if (!this.tty && !this.quiet) this.client.io.write([info(` ${label}  ${state}`)]);
  }

  private picture(): string {
    const width = this.client.session.columns ?? 100;
    const [label, state] = [Math.max(...this.rows.map((r) => r.label.length)), Math.max(...this.rows.map((r) => r.state.length))];
    const lines = this.rows.map((r) => {
      const mark = r.failed ? `${ANSI.red}✘` : r.done ? `${ANSI.green}✔` : `${ANSI.yellow}⠿`;
      const text = `${r.label.padEnd(label)}  ${r.state.padEnd(state)}`;
      const time = `${(((r.done ? r.ended : Date.now()) - r.started) / 1000).toFixed(1)}s`;
      return ` ${mark}${ANSI.reset} ${text.padEnd(Math.max(0, width - time.length - 5))} ${time}`;
    });
    return [`[+] ${this.verb} ${this.rows.filter((r) => r.done).length}/${this.rows.length}`, ...lines].join("\n");
  }

  private erase() {
    return this.drawn > 0 ? `\x1b[${this.drawn}A\x1b[J` : "";
  }

  /** Show it now, and go on over it. */
  draw() {
    if (!this.tty || this.quiet || this.rows.length === 0 || this.rows.length >= (this.client.session.size.rows ?? 24) - 1) return;
    const text = this.picture();
    this.client.io.err.write({ ...rawText(`${this.erase()}${text}\n`, "error"), info: true });
    this.drawn = text.split("\n").length;
  }

  /** Leave it as it is, and begin another. */
  finish() {
    if (this.tty && !this.quiet && this.rows.length > 0) this.client.io.write([info(this.erase() + this.picture())]);
    this.rows = [];
    this.drawn = 0;
  }
}
