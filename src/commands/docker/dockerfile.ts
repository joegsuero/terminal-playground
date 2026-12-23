/** Reading a Dockerfile: its instructions, one by one, and the stages they form. */
import { DockerError } from "./util";

export interface Instruction {
  /** In capitals: RUN, COPY... */
  name: string;
  args: string;
  /** Options before the arguments: --from=build. */
  flags: Record<string, string>;
  /** Line it starts at, from 1. */
  line: number;
  /** As written, on one line. */
  source: string;
}

const KNOWN = new Set("FROM RUN CMD LABEL MAINTAINER EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL".split(" "));

export const parseDockerfile = (text: string, file: string): Instruction[] => {
  const lines = text.split("\n");
  const list: Instruction[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(#|$)/.test(lines[i])) continue;
    const line = i + 1;
    let source = "";
    // A line that ends in "\" goes on; comments in between do not count.
    for (; i < lines.length; i++) {
      if (/^\s*#/.test(lines[i])) continue;
      const open = /\\\s*$/.test(lines[i]);
      source += lines[i].replace(/\\\s*$/, "").replace(/^\s+/, source ? "" : "");
      if (!open) break;
    }
    source = source.trim().replace(/\s+/g, (s, at: number) => (inQuotes(source.trim(), at) ? s : " "));
    const [, word, rest = ""] = source.match(/^(\S+)(?:\s+([\s\S]*))?$/)!;
    const name = word.toUpperCase();
    if (!KNOWN.has(name)) throw new DockerError(`${excerpt(text, file, line)}\nERROR: failed to solve: dockerfile parse error on line ${line}: unknown instruction: ${word}`);
    if (rest === "" ) throw new DockerError(`${excerpt(text, file, line)}\nERROR: failed to solve: dockerfile parse error on line ${line}: ${name} requires at least one argument`);
    const flags: Record<string, string> = {};
    const args = rest.replace(/^(?:--([\w-]+)(?:=(\S+))?\s+)+/, (all) => {
      for (const m of all.matchAll(/--([\w-]+)(?:=(\S+))?/g)) flags[m[1]] = m[2] ?? "true";
      return "";
    });
    list.push({ name, args, flags, line, source });
  }
  const first = list.find((x) => x.name !== "ARG");
  if (!first) throw new DockerError("ERROR: failed to solve: the Dockerfile cannot be empty");
  if (first.name !== "FROM") throw new DockerError(`${excerpt(text, file, first.line)}\nERROR: failed to solve: dockerfile parse error on line ${first.line}: no build stage in current context`);
  return list;
};

const inQuotes = (text: string, at: number): boolean => {
  let quote = "";
  for (let i = 0; i < at; i++) {
    if (quote) {
      if (text[i] === "\\") i++;
      else if (text[i] === quote) quote = "";
    } else if (`"'`.includes(text[i])) quote = text[i];
  }
  return quote !== "";
};

/** The lines around the one that failed, as Docker shows them. */
export const excerpt = (text: string, file: string, line: number): string => {
  const lines = text.replace(/\n$/, "").split("\n");
  let end = line;
  while (/\\\s*$/.test(lines[end - 1] ?? "")) end++;
  const from = Math.max(1, line - 2);
  const to = Math.min(lines.length, end + 2);
  const shown = lines.slice(from - 1, to).map((l, i) => {
    const n = from + i;
    return `${String(n).padStart(4)} | ${n >= line && n <= end ? ">>>" : "   "} ${l}`.trimEnd();
  });
  return [`${file}:${line}`, "--------------------", ...shown, "--------------------"].join("\n");
};

/** $NAME, ${NAME}, ${NAME:-default} and ${NAME:+other}. */
export const expandVars = (text: string, vars: Record<string, string>): string =>
  text.replace(/\\\$|\$(\w+)|\$\{(\w+)(?:(:[-+])([^}]*))?\}/g, (whole, a?: string, b?: string, op?: string, word?: string) => {
    if (whole === "\\$") return "$";
    const value = vars[a ?? b!] ?? "";
    if (op === ":-") return value || word!;
    if (op === ":+") return value ? word! : "";
    return value;
  });

/** Words, honouring quotes. */
export const words = (text: string): string[] =>
  (text.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\])+/g) ?? []).map((w) => w.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)/g, (_, d?: string, s?: string, e?: string) => (d !== undefined ? d.replace(/\\(["\\$])/g, "$1") : s ?? e ?? "")));

/** ["node", "app.js"], or a line for the shell. */
export const commandForm = (args: string): string[] => {
  if (args.startsWith("[")) {
    try {
      const list = JSON.parse(args);
      if (Array.isArray(list) && list.every((w) => typeof w === "string")) return list;
    } catch {
      /* not JSON: Docker gives it to the shell as it is */
    }
  }
  return ["/bin/sh", "-c", args];
};

/** NAME=value NAME2="two words", or the old NAME value. */
export const assignments = (args: string): [string, string][] => {
  if (!/^[\w.-]+=/.test(args)) {
    const [name, ...rest] = args.split(" ");
    return [[name, rest.join(" ")]];
  }
  return words(args).map((w) => [w.slice(0, w.indexOf("=")), w.slice(w.indexOf("=") + 1)]);
};
