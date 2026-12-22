/** Reading a Dockerfile: its instructions, one by one, with their options and here-documents. */
import { DockerError } from "./util";

export interface HereDoc {
  name: string;
  content: string;
  /** Its variables are replaced: the name was not in quotes. */
  expand: boolean;
}

export interface Instruction {
  /** In capitals: RUN, COPY... */
  name: string;
  /** As it was typed: "run", "Copy". */
  word: string;
  args: string;
  /** Options before the arguments: --from=build. */
  flags: Record<string, string>;
  /** RUN --mount, as many as there are. */
  mounts: string[];
  /** The texts of its <<EOF. */
  docs: HereDoc[];
  /** Lines it starts and ends at, from 1. */
  line: number;
  end: number;
  /** As written, on one line. */
  source: string;
}

const KNOWN = new Set("FROM RUN CMD LABEL MAINTAINER EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL".split(" "));
/** The options each one takes. */
const FLAGS: Record<string, string[]> = {
  FROM: ["platform"],
  RUN: ["mount", "network", "security"],
  COPY: ["from", "chown", "chmod", "link", "parents", "exclude"],
  ADD: ["chown", "chmod", "link", "checksum", "keep-git-dir", "exclude"],
  HEALTHCHECK: ["interval", "timeout", "start-period", "start-interval", "retries"],
};

/** "COPY --from=build /a /b" -> its parts. Throws an Error that says what is wrong. */
export const parseLine = (text: string): Omit<Instruction, "line" | "end" | "docs"> => {
  const source = text.trim().replace(/\s+/g, (s, at: number, all: string) => (inQuotes(all, at) ? s : " "));
  const [, word, rest = ""] = source.match(/^(\S+)(?:\s+([\s\S]*))?$/)!;
  const name = word.toUpperCase();
  if (!KNOWN.has(name)) throw new DockerError(`unknown instruction: ${word}`);
  if (rest === "") throw new DockerError(`${name} requires ${["RUN", "LABEL", "ENV", "ARG", "EXPOSE", "VOLUME"].includes(name) ? "at least one" : "exactly one"} argument`);
  const flags: Record<string, string> = {};
  const mounts: string[] = [];
  const args = rest.replace(/^(?:--([\w-]+)(?:=((?:"[^"]*"|\S)*))?(?:\s+|$))+/, (all) => {
    for (const [, flag, value = "true"] of all.matchAll(/--([\w-]+)(?:=((?:"[^"]*"|\S)*))?/g)) {
      if (!FLAGS[name]?.includes(flag)) throw new DockerError(`unknown flag: --${flag}`);
      const plain = value.replace(/"/g, "");
      if (flag === "mount") mounts.push(plain);
      else flags[flag] = plain;
    }
    return "";
  });
  return { name, word, args, flags, mounts, source };
};

const HEREDOC = /<<(-?)(["']?)([A-Za-z_][\w.-]*)\2/g;

export const parseDockerfile = (text: string, file: string): Instruction[] => {
  const lines = text.split("\n");
  const list: Instruction[] = [];
  const stop = (line: number, why: string, end = line) => new DockerError(`${excerpt(text, file, line, end)}\nERROR: failed to solve: dockerfile parse error on line ${line}: ${why}`);
  const escape = /^\s*#\s*escape\s*=\s*`/im.test(lines.slice(0, 5).filter((l) => /^\s*#/.test(l)).join("\n")) ? /`\s*$/ : /\\\s*$/;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(#|$)/.test(lines[i])) continue;
    const line = i + 1;
    let source = "";
    // A line that ends in "\" goes on; comments and empty lines in between do not count.
    for (; i < lines.length; i++) {
      if (source !== "" && /^\s*(#|$)/.test(lines[i])) continue;
      const open = escape.test(lines[i]);
      source += lines[i].replace(escape, "");
      if (!open) break;
    }
    const docs: HereDoc[] = [];
    if (/^\s*(RUN|COPY|ADD)\b/i.test(source)) {
      for (const [, dash, quote, name] of source.matchAll(HEREDOC)) {
        const body: string[] = [];
        for (;;) {
          if (++i >= lines.length) throw stop(line, "unterminated heredoc");
          const l = dash ? lines[i].replace(/^\t+/, "") : lines[i];
          if (l === name) break;
          body.push(l);
        }
        docs.push({ name, content: body.map((l) => `${l}\n`).join(""), expand: quote === "" });
      }
    }
    try {
      list.push({ ...parseLine(source), docs, line, end: Math.min(i + 1, lines.length) });
    } catch (e) {
      throw e instanceof DockerError ? stop(line, e.message, Math.min(i + 1, lines.length)) : e;
    }
  }
  const first = list.find((x) => x.name !== "ARG");
  if (!first) throw new DockerError("ERROR: failed to solve: the Dockerfile cannot be empty");
  if (first.name !== "FROM") throw stop(first.line, "no build stage in current context", first.end);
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

/** The lines around the ones that failed, as Docker shows them. */
export const excerpt = (text: string, file: string, line: number, end = line): string => {
  const lines = text.replace(/\n$/, "").split("\n");
  const from = Math.max(1, line - 2);
  const to = Math.min(lines.length, end + 2);
  const shown = lines.slice(from - 1, to).map((l, i) => {
    const n = from + i;
    return `${String(n).padStart(4)} | ${n >= line && n <= end ? ">>>" : "   "} ${l}`.trimEnd();
  });
  return [`${file}:${line}`, "--------------------", ...shown, "--------------------"].join("\n");
};

/**
 * $NAME, ${NAME}, ${NAME:-default}, ${NAME:+other} and ${NAME:?message}. What is in single quotes stays as it is.
 * @param missing told about the variables that have no value and no other word to take its place.
 */
export const expandVars = (text: string, vars: Record<string, string>, missing: (name: string) => void = () => {}): string => {
  let double = false;
  return text.replace(/\\[\s\S]|"|'[^']*'|\$(\w+)|\$\{(\w+)(?:(:?[-+?])([^}]*))?\}/g, (whole, bare?: string, braced?: string, op?: string, word = "") => {
    if (whole === '"') double = !double;
    if (whole[0] === "'") return double ? `'${expandVars(whole.slice(1, -1), vars, missing)}'` : whole;
    if (whole[0] === "\\") return whole === "\\$" ? "$" : whole;
    const name = bare ?? braced;
    if (name === undefined) return whole;
    const value = Object.hasOwn(vars, name) ? vars[name] : undefined;
    const empty = value === undefined || (op?.startsWith(":") && value === "");
    if (op?.endsWith("-")) return empty ? expandVars(word, vars, missing) : value!;
    if (op?.endsWith("+")) return empty ? "" : word;
    if (op?.endsWith("?") && empty) throw new DockerError(`${name}: ${word || "parameter is not allowed to be unset"}`);
    if (value === undefined) missing(name);
    return value ?? "";
  });
};

/** Words, honouring quotes. */
export const words = (text: string): string[] =>
  (text.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\])+/g) ?? []).map((w) => w.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)/g, (_, d?: string, s?: string, e?: string) => (d !== undefined ? d.replace(/\\(["\\$])/g, "$1") : s ?? e ?? "")));

/** ["node", "app.js"] when it is written like that, or undefined. */
export const jsonForm = (args: string): string[] | undefined => {
  if (!args.startsWith("[")) return undefined;
  try {
    const list = JSON.parse(args);
    return Array.isArray(list) && list.every((w) => typeof w === "string") ? list : undefined;
  } catch {
    return undefined; // Not JSON: Docker gives it to the shell as it is.
  }
};

/** ["node", "app.js"], or a line for the shell. */
export const commandForm = (args: string, shell: string[] = ["/bin/sh", "-c"]): string[] => jsonForm(args) ?? [...shell, args];

/** NAME=value NAME2="two words", or the old NAME value. */
export const assignments = (args: string): [string, string][] => {
  if (!/^("[^"]*"|'[^']*'|[^\s="'])+=/.test(args)) {
    const [name, ...rest] = args.split(" ");
    return [[name, rest.join(" ")]];
  }
  return words(args).map((w) => {
    const at = w.indexOf("=");
    if (at < 0) throw new DockerError(`Syntax error - can't find = in "${w}". Must be of the form: name=value`);
    return [w.slice(0, at), w.slice(at + 1)];
  });
};
