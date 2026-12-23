/**
 * Decides whether a command line the learner ran counts as the one a lesson
 * step asked for. Pure and framework-agnostic.
 *
 * It compares what the shell would execute, not the raw characters: both lines
 * go through the real parser, so quoting style and spacing do not matter
 * (`grep "a b" f` == `grep 'a b'   f`), and a trailing slash on a path
 * argument is ignored (`cd Documents/` == `cd Documents`). SQL has rules of its
 * own: see `sqlMatches`.
 *
 * This is still a match against an expected command. Validating the resulting
 * state of the file system instead (docs/PRODUCT-PLAN.md §1.1) is the next step;
 * this keeps the lesson data model unchanged until then.
 */
import { parseCommandLine, ParsedPipeline } from "./shell";

const normalizeWord = (w: string): string =>
  w.length > 1 && w.endsWith("/") ? w.replace(/\/+$/, "") : w;

/** A canonical string for a command line, or null if it does not parse. */
export const canonicalCommand = (line: string): string | null => {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let pipelines: ParsedPipeline[];
  try {
    const parsed = parseCommandLine(trimmed);
    if (parsed.error) return null;
    pipelines = parsed.pipelines;
  } catch {
    return null;
  }

  return JSON.stringify(
    pipelines.map((p) => ({
      s: p.stages.map((st) => st.words.map((w) => normalizeWord(w.value))),
      r: p.redirects.map((r) => [r.type, r.file ? normalizeWord(r.file) : null]),
      c: p.connector,
    }))
  );
};

/** True when `typed` runs the same thing as `expected`. */
export const commandMatches = (typed: string, expected: string): boolean => {
  const a = canonicalCommand(typed);
  const b = canonicalCommand(expected);
  if (a === null || b === null) {
    return typed.trim().replace(/\s+/g, " ") === expected.trim().replace(/\s+/g, " ");
  }
  return a === b;
};

// ---- SQL ---------------------------------------------------------------------

/** Strings, dollar quotes, names in quotes, comments, commands, words, numbers, operators, and the rest one by one. */
const SQL_TOKEN = /[eE]?'(?:[^']|'')*'|\$(\w*)\$[^]*?\$\1\$|"(?:[^"]|"")*"|--[^\n]*|\/\*[^]*?\*\/|\\\S+|[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*|\d[\w.]*|[-+*/<>=~!@#%^&|?:]+|\S/g;

/** One word of a statement, as PostgreSQL would take it. Empty for a comment. */
const sqlWord = (token: string): string => {
  if (/^(--|\/\*)/.test(token)) return "";
  if (/^"[a-z_][a-z0-9_$]*"$/.test(token)) return token.slice(1, -1);
  if (/^['$"\\]|^[eE]'/.test(token)) return token;
  return token === "!=" ? "<>" : token.toLowerCase();
};

const sqlWords = (text: string): string[] => (text.match(SQL_TOKEN) ?? []).map(sqlWord).filter(Boolean);

/** The words of a line that starts with a backslash. */
const backslashWords = (line: string): string[] => {
  const words = line.split(/\s+/);
  // It has a statement of its own, and a file that may be in quotes or not.
  if (words[0] === "\\copy") return (line.match(/'[^']*'|[(),]|[^\s(),']+/g) ?? []).map((w) => (/^\w+$/.test(w) ? w.toLowerCase() : w.replace(/^'(.*[./].*)'$/, "$1")));
  // \d and its family take names, and do not mind a semicolon.
  if (/^\\d/.test(words[0])) return line.replace(/;+$/, "").toLowerCase().trim().split(/\s+/);
  return words;
};

/**
 * The same for what is typed in psql. Upper and lower case, spaces, line breaks
 * and comments do not matter; what is between quotes does, and so does the final
 * semicolon, without which psql goes on waiting. A line of the shell is compared
 * as one.
 */
export const sqlMatches = (typed: string, expected: string): boolean => {
  const [a, b] = [typed.trim(), expected.trim()];
  const words = b.startsWith("\\") ? backslashWords : /;$|\\\S*$/.test(b) ? sqlWords : null;
  if (!words) return commandMatches(a, b);
  return a.startsWith("\\") === b.startsWith("\\") && words(a).join("\n") === words(b).join("\n");
};

/** The comparison for the lessons of an environment. */
export const stepMatches = (env: string, typed: string, expected: string): boolean =>
  (env === "sql" ? sqlMatches : commandMatches)(typed, expected);
