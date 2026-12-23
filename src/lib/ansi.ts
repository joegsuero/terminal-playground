/** ANSI rendering helpers for the xterm-based terminal. */
import { TerminalLine, TerminalSegment } from "@/types/types";
import { HOME } from "./vfs";

export const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  brightRed: "\x1b[91m",
  brightGreen: "\x1b[92m",
  brightBlue: "\x1b[94m",
  brightCyan: "\x1b[96m",
};

const segmentColor = (color: TerminalSegment["color"]): string => {
  switch (color) {
    case "dir":
      return ANSI.bold + ANSI.brightBlue;
    case "device":
      return ANSI.bold + ANSI.yellow;
    case "exec":
      return ANSI.bold + ANSI.brightGreen;
    case "link":
      return ANSI.bold + ANSI.brightCyan;
    case "broken":
      return ANSI.bold + ANSI.red;
    case "compressed":
      return ANSI.red;
    case "note":
      return ANSI.dim;
    // The colors grep uses.
    case "match":
      return ANSI.bold + ANSI.red;
    case "file":
      return ANSI.magenta;
    case "number":
      return ANSI.green;
    case "separator":
      return ANSI.cyan;
    default:
      return "";
  }
};

/** Render one command-output line to an ANSI string (no trailing newline). */
export const lineToAnsi = (line: TerminalLine): string => {
  if (line.segments && line.segments.length > 0) {
    return line.segments
      .map((seg) => {
        const c = segmentColor(seg.color);
        return c ? c + seg.text + ANSI.reset : seg.text;
      })
      .join("");
  }
  if (line.type === "error" && !line.info) {
    return ANSI.red + line.content + ANSI.reset;
  }
  return line.content;
};

/**
 * Break ANSI text between words, so that no line is wider than the terminal,
 * which would cut a word in two. A word too long for a line is left to it.
 */
export const wrapWords = (text: string, cols: number): string =>
  text
    .split("\r\n")
    .map((line) => {
      let col = 0;
      let out = "";
      // The escape codes stick to the word they come with and take no room.
      for (const [piece, space, word] of line.matchAll(/( *)([^ ]*)/g)) {
        if (!piece) continue;
        // eslint-disable-next-line no-control-regex
        const width = word.replace(/\x1b\[[0-9;]*m/g, "").length;
        if (col > 0 && col + space.length + width > cols) {
          out += "\r\n" + word;
          col = width;
        } else {
          out += piece;
          col += space.length + width;
        }
      }
      return out;
    })
    .join("\r\n");

/** Collapse $HOME to ~ for display in the prompt. */
export const prettyCwd = (cwd: string, home = HOME): string => {
  if (cwd === home) return "~";
  if (cwd.startsWith(home + "/")) return "~" + cwd.slice(home.length);
  return cwd;
};
