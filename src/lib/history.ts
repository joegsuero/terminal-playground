/** History: `!!`, `!git`, `^old^new`... turned into the commands they stand for, and what is remembered. */
import { ShellError } from "./process";
import { globRegex } from "./glob";

const missing = (text: string) => new ShellError(`${text}: event not found`);

/** The words of a command, as `!$` and `!:2` count them. */
const wordsOf = (command: string): string[] => command.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\;|&<>]|\$\([^)]*\))+|[;|&<>]+/g) ?? [];

/** Pick words: "$", "^", "*", "2", "1-3", "2*", "-2". */
const pick = (command: string, which: string, whole: string): string => {
  const words = wordsOf(command);
  const last = words.length - 1;
  const at = (t: string) => (t === "$" ? last : t === "^" ? 1 : Number(t));
  const range = which === "*" ? [1, last] : /^\d+\*$/.test(which) ? [parseInt(which, 10), last] : /^\d*-(\d+|\$)?$/.test(which) ? [Number(which.split("-")[0] || 0), which.endsWith("-") ? last - 1 : at(which.split("-")[1])] : [at(which), at(which)];
  if (which === "*" && last < 1) return "";
  if (range[0] > last || range[1] > last) throw new ShellError(`${whole}: bad word specifier`);
  return words.slice(range[0], range[1] + 1).join(" ");
};

export interface Expansion {
  line: string;
  /** Only show it, and remember it: `!cmd:p`. */
  printOnly: boolean;
}

/**
 * Replace what refers to the history in a line. Single quotes, a backslash and a comment protect the "!".
 * @param open the quote the line starts inside of, from a line before.
 */
export const expandHistory = (line: string, history: string[], open?: "'" | '"'): Expansion => {
  let printOnly = false;
  const last = () => {
    if (history.length === 0) throw missing(line);
    return history[history.length - 1];
  };
  const quick = line.match(/^\^([^^]+)\^([^^]*)(?:\^(.*))?$/);
  if (quick) {
    const before = last();
    if (!before.includes(quick[1])) throw new ShellError(`:s${line}: substitution failed`);
    return { line: before.replace(quick[1], () => quick[2]) + (quick[3] ?? ""), printOnly };
  }
  if (!line.includes("!")) return { line, printOnly };

  let out = "";
  let quoted = open === '"';
  let i = 0;
  if (open === "'") {
    const end = line.indexOf("'");
    i = end === -1 ? line.length : end + 1;
    out = line.slice(0, i);
  }
  while (i < line.length) {
    const c = line[i];
    if (c === "\\") {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c === "#" && !quoted && /^[\s;&|()<>]?$/.test(line[i - 1] ?? "")) return { line: out + line.slice(i), printOnly };
    if (c === '"') quoted = !quoted;
    if (c === "'" && !quoted) {
      const end = line.indexOf("'", i + 1);
      const stop = end === -1 ? line.length : end + 1;
      out += line.slice(i, stop);
      i = stop;
      continue;
    }
    // $! is the last job, and [!a] a pattern.
    if (c !== "!" || (i > 0 && /[$[{]/.test(line[i - 1])) || !/[^\s=(;&|"]/.test(line[i + 1] ?? " ")) {
      out += c;
      i++;
      continue;
    }
    const rest = line.slice(i);
    const m = rest.match(/^!(?:(!)|(-?\d+)|\?([^?]+)\??|(#)|([$^*])|(?=:)|([^\s:$^*;&|<>()"']+))/);
    if (!m) {
      out += c;
      i++;
      continue;
    }
    let found: string | undefined;
    if (m[1] || m[5] || m[0] === "!") found = last();
    else if (m[2]) found = history[Number(m[2]) < 0 ? history.length + Number(m[2]) : Number(m[2]) - 1];
    else if (m[3]) found = [...history].reverse().find((h) => h.includes(m[3]));
    else if (m[4]) found = out;
    else found = [...history].reverse().find((h) => h.startsWith(m[6]));
    if (found === undefined) throw missing(m[0]);
    i += m[0].length;
    if (m[5]) found = pick(found, m[5], m[0]);
    else {
      const words = line.slice(i).match(/^(?::(\d+\*|\d*-(?:\d+|\$)?|\d+|[$^*])|([$^*]))/);
      if (words) {
        found = pick(found, words[1] ?? words[2], m[0] + words[0]);
        i += words[0].length;
      }
    }
    for (;;) {
      const change = line.slice(i).match(/^:(?:(g?)s(.)((?:(?!\2).)*)\2((?:(?!\2).)*)(?:\2|$)|([htrepq]))/);
      if (!change) break;
      i += change[0].length;
      const [, all, , from, to, letter] = change;
      if (from !== undefined) {
        if (!found.includes(from)) throw new ShellError(`${change[0]}: substitution failed`);
        found = all ? found.split(from).join(to) : found.replace(from, () => to);
      } else if (letter === "p") printOnly = true;
      else if (letter === "h") found = found.replace(/\/[^/]*$/, "");
      else if (letter === "t") found = found.replace(/^.*\//, "");
      else if (letter === "r") found = found.replace(/\.[^./]*$/, "");
      else if (letter === "e") found = found.match(/\.[^./]*$/)?.[0] ?? "";
      else if (letter === "q") found = `'${found}'`;
    }
    out += found;
  }
  return { line: out, printOnly };
};

export interface HistoryRules {
  control: string;
  ignore: string;
}

/** The history with one more line, or as it was if HISTCONTROL or HISTIGNORE leave the line out. */
export const remembered = (history: string[], line: string, { control, ignore }: HistoryRules): string[] => {
  const rules = control.split(":");
  const has = (rule: string) => rules.includes(rule) || (rule !== "erasedups" && rules.includes("ignoreboth"));
  if (has("ignorespace") && line.startsWith(" ")) return history;
  if (has("ignoredups") && line === history[history.length - 1]) return history;
  if (ignore.split(":").some((p) => p && (p === "&" ? line === history[history.length - 1] : globRegex(p).test(line)))) return history;
  return [...(has("erasedups") ? history.filter((h) => h !== line) : history), line];
};
