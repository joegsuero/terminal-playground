/** Shell things as text: quoting, fields, menus and functions printed back. */
import type { ShellSession } from "./ShellSession";
import type { List, Node, Pipeline } from "./syntax";
import { Value } from "./variables";

/** Quoted so that the shell reads the same text again: ${name@Q}. */
export const quoteText = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  /[\x00-\x1f\x7f]/.test(s)
    ? `$'${s.replace(/[\\']/g, "\\$&").replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/\r/g, "\\r").replace(/[\x00-\x1f\x7f]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, "0")}`)}'` // eslint-disable-line no-control-regex
    : `'${s.replace(/'/g, "'\\''")}'`;

/** A word the way `set -x` shows it: quoted only if the shell would read something else. */
export const traced = (word: string): string => (word === "" || /[\s'"\\|&;()<>{}*?[\]!$`^]|^[#~]/.test(word) ? `'${word.replace(/'/g, "'\\''")}'` : word);

/** The letters `declare -p` shows for a variable, in its order. */
export const letterFlags = (sh: ShellSession, name: string, value: Value | undefined = sh.shellVars[name]): string => {
  const own = sh.attributes[name] ?? "";
  const has = (c: string) => own.includes(c);
  return [value instanceof Map ? "A" : Array.isArray(value) ? "a" : "", has("i") && "i", has("n") && "n", sh.readonly.has(name) && "r", Object.hasOwn(sh.envVars, name) && "x", has("l") && "l", has("u") && "u"].filter(Boolean).join("");
};

/**
 * Where a value falls apart, with the separators of IFS. null marks a place where
 * a word ends and none begins: spaces at the start or the end, or a last comma.
 */
export const splitFields = (value: string, ifs: string): (string | null)[] => {
  if (ifs === "") return [value];
  const set = (chars: string) => `[${chars.replace(/[\\\]^-]/g, "\\$&")}]`;
  const blank = [...ifs].filter((c) => /[ \t\n]/.test(c)).join("");
  const visible = [...ifs].filter((c) => !/[ \t\n]/.test(c)).join("");
  const space = blank ? `${set(blank)}*` : "";
  const separator = new RegExp(visible ? `${space}${set(visible)}${space}${blank ? `|${set(blank)}+` : ""}` : `${set(blank)}+`, "g");
  const list: (string | null)[] = [];
  let at = 0;
  for (const m of value.matchAll(separator)) {
    const text = value.slice(at, m.index);
    const soft = ![...m[0]].some((c) => visible.includes(c));
    list.push(text === "" && at === 0 && soft ? null : text);
    at = m.index! + m[0].length;
  }
  list.push(at === value.length && at > 0 ? null : value.slice(at));
  return list;
};

/** The parts of a path between slashes. Those inside a (a/b|c) are not. */
export const splitPath = (pattern: string): string[] => {
  const list: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === "\\") i++;
    else if (pattern[i] === "(") depth++;
    else if (pattern[i] === ")") depth--;
    else if (pattern[i] === "/" && depth <= 0) {
      list.push(pattern.slice(from, i));
      from = i + 1;
    }
  }
  return [...list, pattern.slice(from)];
};

/** The menu of `select`: one choice a line, or in columns when they are many. */
export const menu = (items: string[], columns: number): string => {
  const digits = String(items.length).length;
  const width = Math.max(...items.map((i) => i.length)) + digits + 4;
  let across = Math.max(1, Math.floor(columns / width));
  let rows = Math.ceil(items.length / across);
  across = Math.ceil(items.length / rows);
  if (rows === 1) [rows, across] = [across, 1];
  const first = String(rows).length;
  let text = "";
  for (let row = 0; row < rows; row++) {
    for (let at = row, column = 0; at < items.length; at += rows, column++) {
      const cell = `${String(at + 1).padStart(column === 0 ? first : digits)}) ${items[at]}`;
      text += cell;
      if (at + rows >= items.length) continue;
      // It goes to the next column with tabs, where they fit.
      let from = column * width + cell.length;
      const to = (column + 1) * width;
      while (from < to) {
        const tab = Math.floor(to / 8) > Math.floor(from / 8);
        text += tab ? "\t" : " ";
        from = tab ? (Math.floor(from / 8) + 1) * 8 : from + 1;
      }
    }
    text += "\n";
  }
  return text;
};

// ---- Functions, as `declare -f` prints them ----------------------------------------

const pad = (level: number) => "    ".repeat(level);

const pipelineText = (p: Pipeline, level: number): string => `${p.timed ? "time " : ""}${p.negate ? "! " : ""}${p.nodes.map((n) => nodeText(n, level)).join(" | ")}`;

/** Commands one under another, each with its ";". `end` goes after the last one. */
const listText = (list: List, level: number, end = ""): string => {
  let text = pad(level);
  list.forEach((item, i) => {
    text += pipelineText(item.pipeline, level);
    const last = i === list.length - 1;
    if (item.then === "&&" || item.then === "||") text += ` ${item.then} `;
    else if (last) text += item.then === "&" ? " &" : end;
    else text += `${item.then === "&" ? " &" : ";"}\n${pad(level)}`;
  });
  return text;
};
const lineText = (list: List, level: number) => listText(list, 0).replace(/;\n/g, "; ").replace(/\n/g, `\n${pad(level)}`);

const nodeText = (n: Node, level: number): string => {
  const body = compoundText(n, level);
  if (n.kind === "simple") {
    const docs = n.redirections.filter((r) => r.op === "heredoc");
    return body + docs.map((r) => `\n${r.target.raw.replace(/^"|"$/g, "")}${r.end ?? "EOF"}\n`).join("");
  }
  return body + n.redirections.map((r) => ` ${r.op === "dup" ? `${r.fd}>&` : `${r.fd === "both" ? "&" : r.fd === 1 && r.op.startsWith(">") ? "" : r.fd === 0 && r.op.startsWith("<") ? "" : r.fd}${r.op} `}${r.target.raw}`).join("");
};

const compoundText = (n: Node, level: number): string => {
  const inside = (list: List, end = ";") => listText(list, level + 1, end);
  const close = `\n${pad(level)}`;
  switch (n.kind) {
    case "simple":
      return n.src;
    case "group":
      return `{ \n${inside(n.body, "")}${close}}`;
    case "subshell":
      return `( ${lineText(n.body, level)} )`;
    case "if":
      return `${n.branches.map((b, i) => `${i > 0 ? `${close}elif` : "if"} ${lineText(b.test, level)}; then\n${inside(b.body)}`).join("")}${n.otherwise ? `${close}else\n${inside(n.otherwise)}` : ""}${close}fi`;
    case "while":
      return `${n.until ? "until" : "while"} ${lineText(n.test, level)}; do\n${inside(n.body)}${close}done`;
    case "for":
    case "select":
      return `${n.kind} ${n.name} in ${n.items ? n.items.map((w) => w.raw).join(" ") : '"$@"'};${close}do\n${inside(n.body)}${close}done`;
    case "cfor":
      return `for ((${n.init.trim()}; ${n.test.trim()}; ${n.step.trim()}))${close}do\n${inside(n.body)}${close}done`;
    case "case":
      return `case ${n.subject.raw} in ${n.clauses.map((c) => `\n${pad(level + 1)}${c.patterns.map((w) => w.raw).join(" | ")})\n${listText(c.body, level + 2, "")}\n${pad(level + 1)}${c.end}`).join("")}${close}esac`;
    case "function":
      return functionText(n.name, n.body, level);
    case "test":
      return `[[ ${n.words.map((w) => w.raw).join(" ")} ]]`;
    case "arith":
      return `(( ${n.src.trim()} ))`;
  }
};

export const functionText = (name: string, body: Node, level = 0): string => {
  const block = body.kind === "group" ? nodeText(body, level) : `{ \n${pad(level + 1)}${nodeText(body, level + 1)}\n${pad(level)}}`;
  return `${level > 0 ? "function " : ""}${name} () \n${pad(level)}${block}`;
};
