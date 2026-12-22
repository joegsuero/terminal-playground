/** Full-screen programs (vim, less, top): what they draw, and how they read keys. */
import type { ProcessIO, Running } from "../process";
import type { ShellSession } from "../ShellSession";

export interface Frame {
  /** One entry per row of the pane, with ANSI colours. */
  lines: string[];
  /** Row and column, from 0. Hidden when there is none. */
  cursor?: [row: number, col: number];
  /** It wants Ctrl+C for itself instead of being stopped by it. */
  raw?: boolean;
}

export const STYLE = {
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  reverse: "\x1b[7m",
  reset: "\x1b[0m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  grey: "\x1b[90m",
} as const;

export const KEY = {
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  home: "\x1b[H",
  end: "\x1b[F",
  insert: "\x1b[2~",
  delete: "\x1b[3~",
  pageUp: "\x1b[5~",
  pageDown: "\x1b[6~",
  enter: "\r",
  escape: "\x1b",
  backspace: "\x7f",
} as const;

const ALIASES: Record<string, string> = { "\x1bOA": KEY.up, "\x1bOB": KEY.down, "\x1bOC": KEY.right, "\x1bOD": KEY.left, "\x1bOH": KEY.home, "\x1bOF": KEY.end, "\x1b[1~": KEY.home, "\x1b[4~": KEY.end, "\b": KEY.backspace, "\n": KEY.enter };

const PASTED = /^\x1b\[200~([^]*?)(?:\x1b\[201~|$)/; // eslint-disable-line no-control-regex
/** What the terminal sent, one key at a time. A paste counts as one. */
export const splitKeys = (data: string): string[] => {
  const keys: string[] = [];
  while (data) {
    // eslint-disable-next-line no-control-regex
    const key = (data.match(PASTED) ?? data.match(/^(?:\x1b\[[0-9;?]*[A-Za-z~]|\x1bO[A-Z]|\x1b[^[O\x1b]|[^])/u) ?? [data[0]])[0];
    keys.push(ALIASES[key] ?? key);
    data = data.slice(key.length);
  }
  return keys;
};
/** The text of a paste, or null for any other key. */
export const pasted = (key: string): string | null => key.match(PASTED)?.[1].replace(/\r\n?/g, "\n") ?? null;
/** Whether the key types something. */
export const isText = (key: string): boolean => [...key].length === 1 && key >= " " && key !== "\x7f";

export const sizeOf = (session: ShellSession) => ({ rows: Math.max(4, session.rows ?? 24), columns: Math.max(20, session.columns ?? 80) });

/** Whether a program may take the whole pane: someone is there, and the output is the pane. */
export const hasScreen = (io: ProcessIO) => io.interpreter.isLive(io);

/**
 * Show a frame until a key comes. Without one after `wait` milliseconds, or
 * when the pane changes size, the answer is null.
 */
export function* show(frame: Frame, wait?: number): Running<string | null> {
  return (yield wait === undefined ? { frame } : { frame, wait }) ?? null;
}

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{1faff}]/u;
/** Columns a character takes: two for CJK and most emoji. */
export const widthOf = (char: string): number => (char.codePointAt(0)! >= 0x1100 && WIDE.test(char) ? 2 : 1);

// eslint-disable-next-line no-control-regex
const COLOUR = /\x1b\[[0-9;]*m/y;

/** Cut a line with colours to a number of columns, starting at one of them. */
export const cut = (line: string, columns: number, from = 0): string => {
  let out = "";
  let col = 0;
  for (let i = 0; i < line.length; ) {
    COLOUR.lastIndex = i;
    const colour = COLOUR.exec(line)?.[0];
    if (colour) {
      out += colour;
      i += colour.length;
      continue;
    }
    const char = String.fromCodePoint(line.codePointAt(i)!);
    i += char.length;
    const width = widthOf(char);
    if (col >= from && col + width <= from + columns) out += char;
    col += width;
  }
  return out;
};

/** Columns a line with colours takes. */
export const lengthOf = (line: string): number => {
  let n = 0;
  // eslint-disable-next-line no-control-regex
  for (const c of line.replace(/\x1b\[[0-9;]*m/g, "")) n += widthOf(c);
  return n;
};

/** Fill a line with spaces up to a number of columns, or cut it. */
export const fill = (line: string, columns: number): string => cut(line, columns) + " ".repeat(Math.max(0, columns - lengthOf(line)));
export const expandTabs = (line: string, size = 8): string => {
  if (!line.includes("\t")) return line;
  let col = 0;
  return line.replace(/\x1b\[[0-9;]*m|\t|[^]/gu, (c) => { // eslint-disable-line no-control-regex
    if (c.length > 1 && c[0] === "\x1b") return c;
    const width = c === "\t" ? size - (col % size) : widthOf(c);
    col += width;
    return c === "\t" ? " ".repeat(width) : c;
  });
};
