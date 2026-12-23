/** Git's settings: the files they live in, read together and edited in place. */
import { Failed, Fatal } from "./errors";
import type { Files } from "./files";

export type Scope = "system" | "global" | "local" | "worktree" | "command";

export interface Setting {
  /** "section.Sub.name": only the middle part keeps its capitals. */
  key: string;
  /** null for a name on its own, which means true. */
  value: string | null;
  scope: Scope;
  file: string;
  /** Lines it takes in the file: first, and one past the last. */
  lines: [number, number];
}

const HEADER = /^\s*\[([\w.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\]\s*/;

/** What is after the "=": quotes and escapes undone, comments left out. */
const parseValue = (text: string): string => {
  let out = "";
  let kept = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      const next = text[++i];
      out += { n: "\n", t: "\t", b: "\b" }[next] ?? next ?? "";
      kept = out.length;
    } else if (c === '"') {
      quoted = !quoted;
      kept = out.length;
    } else if (!quoted && (c === "#" || c === ";")) break;
    else {
      out += c;
      if (quoted || !/\s/.test(c)) kept = out.length;
    }
  }
  return out.slice(0, kept);
};

const writeValue = (value: string): string => {
  const escaped = value.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n").replace(/\t/g, "\\t");
  return /^\s|\s$|[;#]/.test(value) ? `"${escaped}"` : escaped;
};

/** "Section.Sub.Name" as it is compared: the first and last parts in lower case. */
export const normalKey = (key: string): string => {
  const first = key.indexOf(".");
  const last = key.lastIndexOf(".");
  return key.slice(0, first).toLowerCase() + key.slice(first, last) + key.slice(last).toLowerCase();
};
export const sectionOf = (key: string) => key.slice(0, key.lastIndexOf("."));
const nameOf = (key: string) => key.slice(key.lastIndexOf(".") + 1);

export const parseConfig = (text: string, scope: Scope, file: string): Setting[] => {
  const found: Setting[] = [];
  const lines = text.split("\n");
  let section = "";
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const header = line.match(HEADER);
    if (header) {
      section = header[1].toLowerCase() + (header[2] === undefined ? "" : `.${header[2].replace(/\\(.)/g, "$1")}`);
      line = line.slice(header[0].length);
    }
    if (/^\s*([#;]|$)/.test(line)) continue;
    const from = i;
    while (/(^|[^\\])(\\\\)*\\$/.test(line) && i + 1 < lines.length) line = line.slice(0, -1) + lines[++i];
    const m = line.match(/^\s*([A-Za-z][\w-]*)\s*(?:=\s*([^]*))?$/);
    if (!m || !section) throw new Fatal(`bad config line ${from + 1} in file ${file}`);
    found.push({ key: `${section}.${m[1].toLowerCase()}`, value: m[2] === undefined ? null : parseValue(m[2]), scope, file, lines: [from, i + 1] });
  }
  return found;
};

const headerText = (section: string) => {
  const at = section.indexOf(".");
  return at === -1 ? `[${section}]` : `[${section.slice(0, at)} "${section.slice(at + 1).replace(/[\\"]/g, "\\$&")}"]`;
};
const sectionName = (line: string) => {
  const m = line.match(HEADER);
  return m && m[1].toLowerCase() + (m[2] === undefined ? "" : `.${m[2].replace(/\\(.)/g, "$1")}`);
};

/** The text of a file with a setting added after the last one of its section. */
export const withSetting = (text: string, key: string, value: string): string => {
  const line = `\t${nameOf(key)} = ${writeValue(value)}`;
  const lines = text.replace(/\n$/, "").split("\n");
  if (text === "") lines.length = 0;
  let at = -1;
  let current: string | null = null;
  lines.forEach((l, i) => {
    current = sectionName(l) ?? current;
    if (current === normalKey(`${sectionOf(key)}.x`).slice(0, -2) && l.trim() !== "") at = i + 1;
  });
  if (at === -1) lines.push(headerText(sectionOf(key)), line);
  else lines.splice(at, 0, line);
  return lines.join("\n") + "\n";
};

/** The text of a file without some settings, and without the sections that leaves empty. */
export const withoutSettings = (text: string, gone: Setting[]): string => {
  const lines = text.split("\n");
  for (const { lines: [from, to] } of [...gone].reverse()) lines.splice(from, to - from);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!HEADER.test(lines[i]) || lines[i].replace(HEADER, "").trim() !== "") continue;
    const next = lines[i + 1];
    const wasOurs = gone.some((g) => sectionOf(g.key) === sectionName(lines[i]));
    if (wasOurs && (next === undefined || next === "" || HEADER.test(next))) lines.splice(i, 1);
  }
  return lines.join("\n");
};

export class Config {
  settings: Setting[] = [];

  constructor(
    private files: Files,
    /** The file of each scope that has one. */
    readonly paths: Partial<Record<Scope, string>>,
    private given: [string, string | null][] = []
  ) {
    this.load();
  }

  load(): void {
    this.settings = (["system", "global", "local", "worktree"] as Scope[]).flatMap((scope) => (this.paths[scope] ? this.readFile(this.paths[scope]!, scope) : []));
    this.settings.push(...this.given.map(([key, value]): Setting => ({ key: normalKey(key), value, scope: "command", file: "command line:", lines: [0, 0] })));
  }

  /** The settings of a file, with those of the files it includes. */
  readFile(path: string, scope: Scope, depth = 0): Setting[] {
    const text = this.files.read(path);
    if (text === null || depth > 5) return [];
    return parseConfig(text, scope, path).flatMap((s) => {
      if (s.key !== "include.path" || !s.value) return [s];
      const base = path.slice(0, path.lastIndexOf("/"));
      return [s, ...this.readFile(this.files.session.resolvePath(s.value, base), scope, depth + 1)];
    });
  }

  all(key: string): string[] {
    const wanted = normalKey(key);
    return this.settings.filter((s) => s.key === wanted).map((s) => s.value ?? "true");
  }

  get(key: string): string | undefined {
    return this.all(key).pop();
  }

  bool(key: string, otherwise = false): boolean {
    const value = this.get(key);
    if (value === undefined) return otherwise;
    const known = boolOf(value);
    if (known === undefined) throw new Fatal(`bad boolean config value '${value}' for '${normalKey(key)}'`);
    return known;
  }

  /** Names of the subsections: every remote, every alias with dots... */
  sections(section: string): string[] {
    const start = `${section}.`;
    return [...new Set(this.settings.filter((s) => s.key.startsWith(start) && s.key.lastIndexOf(".") > start.length).map((s) => sectionOf(s.key).slice(start.length)))];
  }

  private save(path: string, text: string): void {
    try {
      this.files.write(path, text);
    } catch (e) {
      if (!(e instanceof Failed)) throw e;
      throw new Failed(`error: could not lock config file ${path.replace(`${this.files.session.cwd}/`, "")}: ${this.files.session.problem}\n`, 255);
    }
    this.load();
  }

  /** Give a setting its value in a file, in place of the one there. */
  set(key: string, value: string, path = this.paths.local!): void {
    const text = this.files.read(path) ?? "";
    const old = parseConfig(text, "local", path).filter((s) => s.key === normalKey(key));
    if (old.length === 0) return this.save(path, withSetting(text, key, value));
    const lines = text.split("\n");
    const { lines: [from, to] } = old[old.length - 1];
    const header = lines[from].match(HEADER)?.[0] ?? "";
    lines.splice(from, to - from, ...(header ? [header.trimEnd()] : []), `\t${nameOf(key)} = ${writeValue(value)}`);
    this.save(path, lines.join("\n"));
  }

  add(key: string, value: string, path = this.paths.local!): void {
    this.save(path, withSetting(this.files.read(path) ?? "", key, value));
  }

  /** Remove settings. Returns how many there were. */
  unset(key: string, path = this.paths.local!, matches: (value: string) => boolean = () => true): number {
    const text = this.files.read(path) ?? "";
    const gone = parseConfig(text, "local", path).filter((s) => s.key === normalKey(key) && matches(s.value ?? ""));
    if (gone.length > 0) this.save(path, withoutSettings(text, gone));
    return gone.length;
  }

  /** Remove a section, or give it another name. False when it is not there. */
  editSection(section: string, renamed: string | null, path = this.paths.local!): boolean {
    let inside = false;
    let found = false;
    const lines = (this.files.read(path) ?? "").split("\n").flatMap((l) => {
      const name = sectionName(l);
      if (name !== null) inside = name === section;
      if (!inside) return [l];
      found = true;
      return renamed === null ? [] : [name === null ? l : headerText(renamed)];
    });
    if (found) this.save(path, lines.join("\n").replace(/([^\n])$/, "$1\n"));
    return found;
  }
}

export const boolOf = (value: string): boolean | undefined => (/^(true|yes|on|1)$/i.test(value) ? true : /^(false|no|off|0|)$/i.test(value) ? false : /^-?\d+$/.test(value) ? true : undefined);
