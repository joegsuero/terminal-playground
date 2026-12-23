/**
 * What a running command is made of: where it reads and writes, and how it
 * waits. Commands run as generators so that anything that takes time or asks a
 * question (sleep, ping, tail -f, read) can pause; the prompt resumes them.
 */
import type { TerminalLine } from "@/types/types";
import { join } from "./bytes";
import type { Interpreter } from "./interpreter";
import type { Frame } from "./screen/frame";
import type { Attachable } from "./repl";
import { generateId } from "./terminalUtils";

/** Why a command stopped for a moment. */
export type Pause =
  /** Continue after this many milliseconds. */
  | { wait: number }
  /** Continue with a line the user types; null when they press Ctrl+D, nothing when `wait` has passed. */
  | { ask: { prompt: string; secret?: boolean; chars?: number }; wait?: number }
  /** Draw the whole pane; continue with the next key, or with nothing after `wait`. */
  | { frame: Frame; wait?: number }
  /** Continue when the user leaves this other program that reads lines: the shell of a container, psql. */
  | { attach: Attachable }
  /** Continue when this promise settles, or a little earlier: `settled` waits for the end. */
  | { until: Promise<unknown> };

/** The longest a timer can wait: for servers, which only end when they are stopped. */
export const FOREVER = 2 ** 31 - 1;

export type Running<T = number> = Generator<Pause, T, string | null | undefined>;

/** How often someone who cannot wait for a promise looks whether it settled. */
const LOOK_AGAIN = 20;

/** How long until it goes on by itself; undefined when it waits for the user. */
export const waitOf = (pause: Pause): number | undefined => ("wait" in pause ? pause.wait : "until" in pause ? LOOK_AGAIN : undefined);
/** Whether it only waits for time to pass. */
export const isNap = (pause: Pause): boolean => !("ask" in pause) && !("frame" in pause) && !("attach" in pause);

/** Wait for a promise inside a command: its value, or its error thrown here. */
export function* settled<T>(promise: Promise<T>): Running<T> {
  let end: { value: T } | { error: unknown } | undefined;
  const until = promise.then(
    (value) => (end = { value }),
    (error) => (end = { error })
  );
  while (!end) yield { until };
  const result = end as { value: T } | { error: unknown };
  if ("error" in result) throw result.error;
  return result.value;
}

/** Ctrl+C, or another signal that ends things, thrown into whatever is running. */
export class Interrupt {
  constructor(readonly signal = "INT") {}
}

/** The numbers of the signals: a command one of them ended has 128 more as its status. */
export const SIGNALS: Record<string, number> = { HUP: 1, INT: 2, QUIT: 3, ILL: 4, TRAP: 5, ABRT: 6, BUS: 7, FPE: 8, KILL: 9, USR1: 10, SEGV: 11, USR2: 12, PIPE: 13, ALRM: 14, TERM: 15, STKFLT: 16, CHLD: 17, CONT: 18, STOP: 19, TSTP: 20 };
/** `exit`, or `set -e` giving up. */
export class Exit {
  constructor(
    readonly code: number,
    /** The signal that ended it, if one did. */
    readonly signal?: string
  ) {}
}
export class Return {
  constructor(readonly code: number) {}
}
export class LoopControl {
  constructor(
    readonly kind: "break" | "continue",
    public levels: number
  ) {}
}
/** An error that ends the current command line with a message. */
export class ShellError extends Error {
  constructor(
    message: string,
    readonly code = 1
  ) {
    super(message);
  }
}

// ---- Output -------------------------------------------------------------------

export interface Sink {
  write(line: TerminalLine): void;
}

/** The exact characters a line stands for. */
export const textOf = (line: TerminalLine) => (line.raw ? line.content : line.content + "\n");

/** Simulator asides are for the person watching: they never enter a pipe or a file. */
export const isNote = (line: TerminalLine) => line.segments?.[0]?.color === "note";

export const noteLine = (text: string): TerminalLine => ({
  id: generateId(),
  type: "output",
  content: text,
  segments: [{ text, color: "note" }],
  timestamp: new Date(),
});

export const nowhere: Sink = { write: () => {} };

/** Collects text, for pipes and $(...). */
export class Capture implements Sink {
  text = "";
  constructor(private screen: Sink) {}
  write(line: TerminalLine) {
    if (isNote(line)) this.screen.write(line);
    else this.text = join(this.text, textOf(line));
  }
}

/** A pipe whose reader takes the lines as they come: `tail -f log | grep x`. */
export class Flow extends Capture {
  /** The whole lines there are, which leave the pipe. */
  take(): string {
    const end = this.text.lastIndexOf("\n") + 1;
    const lines = this.text.slice(0, end);
    this.text = this.text.slice(end);
    return lines;
  }
}

/** The pane. Keeps the lines as they come until `flush`. */
export class Screen implements Sink {
  private lines: TerminalLine[] = [];
  /** Standard error. What is sent there on purpose (echo >&2) is not a failure. */
  readonly stderr: Sink = {
    write: (line) => this.write(line.type === "error" || isNote(line) ? line : { ...line, type: "error", info: true }),
  };
  write(line: TerminalLine) {
    this.lines.push(line);
  }
  /**
   * What was written since the last call, one entry per write, without the
   * final line break. Text that did not end its line (echo -n) is joined to
   * what follows; if nothing does, the entry is marked `partial`.
   */
  flush(): TerminalLine[] {
    const done: TerminalLine[] = [];
    let open: TerminalLine | null = null;
    for (const line of this.lines) {
      if (line.raw && line.content === "") continue;
      const ended = !line.raw || line.content.endsWith("\n");
      const content = line.raw && ended ? line.content.slice(0, -1) : line.content;
      const next: TerminalLine = { ...line, content, raw: undefined };
      // The coloured pieces lose the same line break.
      if (content !== line.content) next.segments = line.segments?.map((s, i, all) => (i === all.length - 1 ? { ...s, text: s.text.replace(/\n$/, "") } : s)).filter((s) => s.text !== "");
      if (open) {
        const before = open.segments ?? [{ text: open.content }];
        const after = next.segments ?? [{ text: next.content }];
        const plain = !open.segments && !next.segments;
        open = { ...open, content: open.content + next.content, segments: plain ? undefined : [...before, ...after] };
      } else open = next;
      if (ended) {
        done.push(open);
        open = null;
      }
    }
    if (open) done.push({ ...open, partial: true });
    this.lines = [];
    return done;
  }
}

/** Text exactly as given, with no line break added. */
export const rawText = (content: string, type: TerminalLine["type"] = "output"): TerminalLine => ({
  id: generateId(),
  type,
  content,
  raw: true,
  timestamp: new Date(),
});

// ---- Input ----------------------------------------------------------------------

/** Text on its way into a command. `read` takes a line; everything else, the rest. */
export class Input {
  private at = 0;
  constructor(private text: string) {}
  get ended(): boolean {
    return this.at >= this.text.length;
  }
  /** Up to some character, which is left out, or up to a number of them. `whole` is false when the text ended first. */
  upTo(end: string, count = Infinity): { text: string; whole: boolean } | null {
    if (this.ended) return null;
    const stop = this.text.indexOf(end, this.at);
    const at = stop === -1 ? this.text.length : stop;
    if (at - this.at > count) return { text: this.text.slice(this.at, (this.at += count)), whole: true };
    const text = this.text.slice(this.at, at);
    this.at = stop === -1 ? at : at + 1;
    return { text, whole: stop !== -1 || text.length === count };
  }
  rest(): string {
    return this.text.slice(this.at);
  }
  /** The next line without its break, or null at the end. */
  line(): string | null {
    if (this.at >= this.text.length) return null;
    const end = this.text.indexOf("\n", this.at);
    const line = this.text.slice(this.at, end === -1 ? undefined : end);
    this.at = end === -1 ? this.text.length : end + 1;
    return line;
  }
}

/** Standard input, output and error of one command. `in` is null at the keyboard. */
export interface IO {
  in: Input | null;
  out: Sink;
  err: Sink;
  /** Descriptors 3 and up. */
  fds?: Record<number, Sink | Input | null>;
}

/** What a command with `run` gets. */
export interface ProcessIO extends IO {
  /** Send lines where they belong: errors to stderr, the rest to stdout. */
  write(lines: TerminalLine[]): void;
  /** To run other commands: `yield* io.interpreter.call(argv, io)`. */
  interpreter: Interpreter;
}
