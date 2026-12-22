/** Variables in a compose.yaml: ${NAME:-default} and .env files. */
import { isMap, Yaml } from "@/lib/yaml";
import { fail } from "./util";

export type Vars = Record<string, string | undefined>;

const NAME = /^[A-Za-z_]\w*/;

/** @param where the place in the file, for the messages: "services.web.image". */
const replaceIn = (text: string, vars: Vars, where: string, missing: (name: string) => void): string => {
  const bad = () => fail(`invalid interpolation format for ${where}: "${text}". You may need to escape any $ with another $`);
  const value = (name: string, op: string, word: string): string => {
    const found = vars[name];
    const empty = found === undefined || (op.startsWith(":") && found === "");
    if (op.endsWith("-")) return empty ? run(word) : found!;
    if (op.endsWith("+")) return empty ? "" : run(word);
    if (op.endsWith("?")) return empty ? fail(`error while interpolating ${where}: required variable ${name} is missing a value${word ? `: ${run(word)}` : ""}`) : found!;
    if (found === undefined) missing(name);
    return found ?? "";
  };
  const run = (part: string): string => {
    let done = "";
    for (let i = 0; i < part.length; ) {
      if (part[i] !== "$") {
        done += part[i++];
        continue;
      }
      const next = part[i + 1];
      if (next === "$") {
        done += "$";
        i += 2;
        continue;
      }
      if (next !== "{") {
        const name = part.slice(i + 1).match(NAME)?.[0] ?? bad();
        done += value(name, "", "");
        i += 1 + name.length;
        continue;
      }
      // Up to the brace that closes it: a default may have others inside.
      let end = i + 2;
      for (let depth = 1; depth > 0; end++) {
        if (end >= part.length) bad();
        if (part[end] === "{" && part[end - 1] === "$") depth++;
        else if (part[end] === "}") depth--;
      }
      const inside = part.slice(i + 2, end - 1);
      const name = inside.match(NAME)?.[0] ?? bad();
      const [, op = "", word = ""] = inside.slice(name.length).match(/^(:?[-?+])([\s\S]*)$/) ?? (inside === name ? [] : bad());
      done += value(name, op, word);
      i = end;
    }
    return done;
  };
  return run(text);
};

/** Replace the variables everywhere in the file. */
export const interpolate = (value: Yaml, vars: Vars, missing: (name: string) => void, where = ""): Yaml => {
  if (Array.isArray(value)) return value.map((v, i) => interpolate(v, vars, missing, `${where}.[${i}]`));
  if (isMap(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, vars, missing, where ? `${where}.${k}` : k)]));
  return typeof value === "string" && value.includes("$") ? replaceIn(value, vars, where, missing) : value;
};

/** The lines NAME=value of an .env file, with quotes, comments and variables. */
export const readEnvFile = (text: string, vars: Vars = {}): Record<string, string> => {
  const found: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([\w.-]+)\s*(?:=\s*(.*))?$/);
    if (!m || /^\s*#/.test(line)) continue;
    const [, name, raw] = m;
    if (raw === undefined) {
      if (vars[name] !== undefined) found[name] = vars[name];
      continue;
    }
    const quoted = raw.match(/^(["'])((?:\\.|(?!\1).)*)\1\s*(?:#.*)?$/);
    const plain = quoted ? quoted[2] : raw.replace(/(^|\s+)#.*$/, "").trim();
    if (quoted?.[1] === "'") found[name] = plain;
    else found[name] = replaceIn(quoted ? plain.replace(/\\n/g, "\n").replace(/\\(["\\])/g, "$1") : plain, { ...vars, ...found }, name, () => {});
  }
  return found;
};
