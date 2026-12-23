/** How a git command gives up, and how git writes file names in its messages. */
import { utf8 } from "./sha1";

/** Ends the command with "fatal: ..." and status 128, as git's die() does. */
export class Fatal extends Error {
  /** Said after it by the simulator, not by git. */
  aside?: string;
  constructor(
    message: string,
    readonly code = 128
  ) {
    super(message);
  }
  get text() {
    return `fatal: ${this.message}\n`;
  }
}

/** Ends the command with the text as it is: "error: ..." and its hints. */
export class Failed extends Error {
  constructor(
    readonly text: string,
    readonly code = 1
  ) {
    super(text);
  }
}

const ESCAPES: Record<string, string> = { "\x07": "\\a", "\b": "\\b", "\t": "\\t", "\n": "\\n", "\v": "\\v", "\f": "\\f", "\r": "\\r", '"': '\\"', "\\": "\\\\" };

/** core.quotePath: letters beyond ASCII are written as codes. */
let quoteLetters = true;
export const setQuotePath = (on: boolean) => {
  quoteLetters = on;
};

/** A path as git shows it: in quotes, with escapes, when it has unusual characters. */
export const quotePath = (path: string, before = ""): string => {
  // eslint-disable-next-line no-control-regex
  if (!(quoteLetters ? /[\x00-\x1f"\\\x7f-\uffff]/ : /[\x00-\x1f"\\\x7f]/).test(path)) return before + path;
  const quoted = Array.from(path, (c) => {
    if (ESCAPES[c]) return ESCAPES[c];
    if ((c >= " " && c < "\x7f") || (!quoteLetters && c > "\x7f")) return c;
    return Array.from(utf8(c), (b) => `\\${b.toString(8).padStart(3, "0")}`).join("");
  });
  return `"${before}${quoted.join("")}"`;
};

/** In status and short formats, a space is reason enough for quotes. */
export const quoteSpaces = (path: string): string => {
  const quoted = quotePath(path);
  return quoted === path && path.includes(" ") ? `"${path}"` : quoted;
};

export const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);
