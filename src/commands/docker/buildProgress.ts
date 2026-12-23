/** What `docker build` prints while it works: the steps in place on a terminal, or one line after another. */
import { rawText } from "@/lib/process";
import type { ProcessIO } from "@/lib/process";
import { info } from "@/commands/linux/util";

export interface BuildStep {
  title: string;
  /** Smaller things it did: "transferring context: 2B". */
  details: string[];
  /** What its command printed. */
  output: string;
  /** The same, each line behind the second it came at. */
  timed: string[];
  state: "running" | "done" | "cached" | "error";
  started: number;
  ended: number;
}

export type ProgressMode = "tty" | "plain" | "quiet";

/** Lines of the output of a command shown while it runs. */
const TAIL = 6;
const time = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export class Progress {
  readonly steps: BuildStep[] = [];
  private readonly started = Date.now();
  private finished = false;
  /** Rows of the last picture, to draw the next one over it. */
  private drawn = 0;

  constructor(
    private readonly io: ProcessIO,
    private readonly mode: ProgressMode,
    private readonly width: number
  ) {
    if (mode === "plain") this.say('#0 building with "default" instance using docker driver\n');
  }

  private say(text: string) {
    this.io.write([info(text)]);
  }

  private number(step: BuildStep) {
    return `#${this.steps.indexOf(step) + 1}`;
  }

  start(title: string): BuildStep {
    const step: BuildStep = { title, details: [], output: "", timed: [], state: "running", started: Date.now(), ended: 0 };
    this.steps.push(step);
    if (this.mode === "plain") this.say(`${this.number(step)} ${title}`);
    return step;
  }

  /** What the command of a step prints. */
  write(step: BuildStep, text: string) {
    step.output += text;
    const at = ((Date.now() - step.started) / 1000).toFixed(3);
    const lines = text.replace(/\n$/, "").split("\n").map((l) => `${at} ${l}`.trimEnd());
    step.timed.push(...lines);
    if (this.mode === "plain") for (const l of lines) this.say(`${this.number(step)} ${l}`);
  }

  end(step: BuildStep, state: BuildStep["state"] = "done", why = "") {
    step.state = state;
    step.ended = Date.now();
    if (this.mode !== "plain") return;
    const n = this.number(step);
    for (const d of step.details) this.say(`${n} ${d} done`);
    this.say(`${n} ${state === "cached" ? "CACHED" : state === "error" ? `ERROR: ${why}` : `DONE ${time(step.ended - step.started)}`}\n`);
  }

  /** A step that takes no time. */
  did(title: string, ...details: string[]) {
    const step = this.start(title);
    step.details = details;
    this.end(step);
  }

  private row(text: string, right: string) {
    const room = this.width - right.length - 1;
    return `${text.length > room ? `${text.slice(0, room - 3)}...` : text.padEnd(room)} ${right}`;
  }

  private picture(finished: boolean): string[] {
    const over = this.steps.filter((s) => s.state !== "running");
    const rows = this.steps.flatMap((s) => {
      const spent = time((s.ended || Date.now()) - s.started);
      const mark = s.state === "cached" ? "CACHED " : s.state === "error" ? "ERROR " : "";
      const tail = s.state === "running" ? s.output.trimEnd().split("\n").filter(Boolean).slice(-TAIL).map((l) => `# ${l}`) : [];
      return [this.row(` => ${mark}${s.title}`, spent), ...[...s.details, ...tail].map((d) => this.row(` => => ${d}`, spent))];
    });
    return [this.row(`[+] Building ${time(Date.now() - this.started)} (${over.length}/${this.steps.length})${finished ? " FINISHED" : ""}`, "docker:default"), ...rows];
  }

  /** Draw how it goes, over the last picture. */
  draw(rows: number) {
    if (this.mode !== "tty") return;
    // Taller than the pane: the top is out of reach.
    const lines = this.picture(false).slice(0, Math.max(3, rows - 1));
    this.io.err.write({ ...rawText(`${this.erase()}${lines.join("\n")}\n`, "error"), info: true });
    this.drawn = lines.length;
  }

  private erase() {
    return this.drawn > 0 ? `\x1b[${this.drawn}A\x1b[J` : "";
  }

  finish() {
    if (this.mode === "tty" && this.steps.length > 0 && !this.finished) this.say(`${this.erase()}${this.picture(true).join("\n")}`);
    this.finished = true;
  }
}
