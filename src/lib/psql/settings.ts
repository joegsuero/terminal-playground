/** What psql can be told to do: its special variables, and the options of \pset. */
import { DEFAULTS, Format, FORMATS, OTHER_FORMATS, PrintOptions } from "./print";

/** The release of PostgreSQL whose psql this follows. */
export const PSQL_VERSION = "16.16";
/** 16.16 is 160016. */
export const versionNumber = (version: string) => {
  const [major, minor] = version.split(".");
  return String(Number(major) * 10000 + (Number(minor) || 0));
};

const BOOLEANS: [string, boolean][] = [["true", true], ["false", false], ["yes", true], ["no", false], ["on", true], ["off", false], ["1", true], ["0", false]];

/** on, off, true, fal... or undefined when it is none of them. */
export const parseBoolean = (text: string): boolean | undefined => {
  const value = text.toLowerCase();
  return value === "" || value === "o" ? undefined : BOOLEANS.find(([name]) => name.startsWith(value))?.[1];
};
const onOff = (value: boolean) => (value ? "on" : "off");

type Kind = "bool" | "number" | string[];
const ON_OR = (...others: string[]): Kind => [...others, "on", "off"];
const SPECIAL: Record<string, { kind: Kind; initial: string }> = {
  AUTOCOMMIT: { kind: "bool", initial: "on" },
  COMP_KEYWORD_CASE: { kind: ["lower", "upper", "preserve-lower", "preserve-upper"], initial: "preserve-upper" },
  ECHO: { kind: ["none", "errors", "queries", "all"], initial: "none" },
  ECHO_HIDDEN: { kind: ON_OR("noexec"), initial: "off" },
  FETCH_COUNT: { kind: "number", initial: "0" },
  HIDE_TABLEAM: { kind: "bool", initial: "off" },
  HIDE_TOAST_COMPRESSION: { kind: "bool", initial: "off" },
  HISTCONTROL: { kind: ["none", "ignorespace", "ignoredups", "ignoreboth"], initial: "none" },
  HISTSIZE: { kind: "number", initial: "500" },
  IGNOREEOF: { kind: "number", initial: "0" },
  ON_ERROR_ROLLBACK: { kind: ON_OR("interactive"), initial: "off" },
  ON_ERROR_STOP: { kind: "bool", initial: "off" },
  QUIET: { kind: "bool", initial: "off" },
  SHOW_ALL_RESULTS: { kind: "bool", initial: "on" },
  SHOW_CONTEXT: { kind: ["never", "errors", "always"], initial: "errors" },
  SINGLELINE: { kind: "bool", initial: "off" },
  SINGLESTEP: { kind: "bool", initial: "off" },
  VERBOSITY: { kind: ["default", "verbose", "terse", "sqlstate"], initial: "default" },
};
const LISTED: Record<string, string[]> = { ECHO_HIDDEN: ["on", "off", "noexec"], ON_ERROR_ROLLBACK: ["on", "off", "interactive"] };

export class Variables {
  private values = new Map<string, string>([
    ...Object.entries(SPECIAL).map(([name, { initial }]): [string, string] => [name, initial]),
    ["PROMPT1", "%/%R%x%# "],
    ["PROMPT2", "%/%R%x%# "],
    ["PROMPT3", ">> "],
    ["VERSION_NAME", PSQL_VERSION],
    ["VERSION_NUM", versionNumber(PSQL_VERSION)],
    ["LAST_ERROR_MESSAGE", ""],
    ["LAST_ERROR_SQLSTATE", "00000"],
  ]);

  get = (name: string): string | undefined => this.values.get(name);
  is(name: string): boolean {
    return this.values.get(name) === "on";
  }

  /** Returns what is wrong with the value, if anything. */
  set(name: string, value: string): string | null {
    if (!/^[\w\u0080-\uffff]+$/.test(name)) return `invalid variable name: "${name}"`;
    const special = SPECIAL[name];
    if (special) {
      const { kind } = special;
      if (kind === "number") {
        if (!/^-?\d+$/.test(value)) return `invalid value "${value}" for "${name}": integer expected`;
      } else {
        const known = kind === "bool" ? undefined : kind.find((k) => k === value.toLowerCase());
        const flag = kind === "bool" || kind.includes("on") ? parseBoolean(value || "on") : undefined;
        if (known === undefined && flag === undefined) return `unrecognized value "${value}" for "${name}"${kind === "bool" ? ": Boolean expected" : `\nAvailable values are: ${(LISTED[name] ?? kind).join(", ")}.`}`;
        value = known ?? onOff(flag!);
      }
    }
    this.values.set(name, value);
    return null;
  }

  unset(name: string): string | null {
    if (!/^[\w\u0080-\uffff]+$/.test(name)) return `invalid variable name: "${name}"`;
    if (SPECIAL[name]) this.values.set(name, SPECIAL[name].kind === "bool" ? "off" : SPECIAL[name].initial);
    else this.values.delete(name);
    return null;
  }

  names(): string[] {
    return [...this.values.keys()].sort((a, b) => (a < b ? -1 : 1));
  }
  list(): string {
    return this.names().map((n) => `${n} = '${this.values.get(n)}'\n`).join("");
  }
}

/** The options of \pset, those of the table and two of the pager. */
export interface PrintSettings extends PrintOptions {
  pager: "off" | "on" | "always";
  pagerMinLines: number;
  fieldsepZero: boolean;
  recordsepZero: boolean;
  numericlocale: boolean;
}

export const printSettings = (): PrintSettings => ({ ...DEFAULTS, pager: "on", pagerMinLines: 0, fieldsepZero: false, recordsepZero: false, numericlocale: false });

/** With the separators that are a zero byte in place. */
export const separators = (o: PrintSettings): PrintSettings => ({ ...o, fieldsep: o.fieldsepZero ? "\0" : o.fieldsep, recordsep: o.recordsepZero ? "\0" : o.recordsep });

interface Option {
  /** It says nothing when it was given a value: the real one forgets to. */
  silent?: boolean;
  /** Returns what is wrong, if anything. */
  set(o: PrintSettings, value: string | undefined): string | void;
  /** The line that says how it is now. */
  say(o: PrintSettings): string;
  /** How \pset alone lists it. */
  show(o: PrintSettings): string;
}

const quoted = (text: string) => `'${text.replace(/\n/g, "\\n").replace(/'/g, "\\'")}'`;

const flag = (key: "tuplesOnly" | "footer" | "numericlocale" | "fieldsepZero" | "recordsepZero", name: string, say: (on: boolean, o: PrintSettings) => string): Option => ({
  silent: !/Zero/.test(key),
  set: (o, value) => {
    const on = value === undefined ? (/Zero/.test(key) ? true : !o[key]) : parseBoolean(value);
    if (on === undefined) return `unrecognized value "${value}" for "${name}": Boolean expected`;
    o[key] = on;
  },
  say: (o) => say(o[key], o),
  show: (o) => onOff(o[key]),
});
const integer = (value: string | undefined) => parseInt(value ?? "0", 10) || 0;

const fieldsep = (o: PrintSettings) => (o.fieldsepZero ? "Field separator is zero byte." : `Field separator is "${o.fieldsep}".`);
const recordsep = (o: PrintSettings) => (o.recordsepZero ? "Record separator is zero byte." : o.recordsep === "\n" ? "Record separator is <newline>." : `Record separator is "${o.recordsep}".`);

const PSET: Record<string, Option> = {
  border: { set: (o, v) => void (v !== undefined && (o.border = Math.max(0, integer(v)))), say: (o) => `Border style is ${o.border}.`, show: (o) => String(o.border) },
  columns: { set: (o, v) => void (v !== undefined && (o.columns = integer(v))), say: (o) => (o.columns ? `Target width is ${o.columns}.` : "Target width is unset."), show: (o) => String(o.columns) },
  csv_fieldsep: {
    set: (o, v) => {
      if (v === undefined) return;
      if (v.length !== 1) return "\\pset: csv_fieldsep must be a single one-byte character";
      if (/["\n\r]/.test(v)) return "\\pset: csv_fieldsep cannot be a double quote, a newline, or a carriage return";
      o.csvFieldsep = v;
    },
    say: (o) => `Field separator for CSV is "${o.csvFieldsep}".`,
    show: (o) => quoted(o.csvFieldsep),
  },
  expanded: {
    set: (o, v) => {
      const on = v === undefined ? o.expanded === "off" : v.toLowerCase() === "auto" ? "auto" : parseBoolean(v);
      if (on === undefined) return `unrecognized value "${v}" for "expanded"\nAvailable values are: on, off, auto.`;
      o.expanded = on === "auto" ? on : onOff(on);
    },
    say: (o) => (o.expanded === "auto" ? "Expanded display is used automatically." : `Expanded display is ${o.expanded}.`),
    show: (o) => o.expanded,
  },
  fieldsep: { set: (o, v) => void (v !== undefined && Object.assign(o, { fieldsep: v, fieldsepZero: false })), say: fieldsep, show: (o) => quoted(o.fieldsep) },
  fieldsep_zero: { ...flag("fieldsepZero", "fieldsep_zero", (_, o) => fieldsep(o)) },
  footer: flag("footer", "footer", (on) => `Default footer is ${onOff(on)}.`),
  format: {
    set: (o, v) => {
      if (v === undefined) return;
      const all = [...FORMATS, ...OTHER_FORMATS].sort();
      const like = all.filter((f) => f.startsWith(v.toLowerCase()) || (f === "aligned" && v === "a"));
      const found = all.find((f) => f === v.toLowerCase()) ?? (v === "a" ? "aligned" : like[0]);
      if (!found) return `\\pset: allowed formats are ${all.join(", ")}`;
      if (!FORMATS.includes(found as Format)) return `\\pset: the format ${found} is not in this playground: use ${FORMATS.join(", ")}`;
      o.format = found as Format;
    },
    say: (o) => `Output format is ${o.format}.`,
    show: (o) => o.format,
  },
  linestyle: {
    set: (o, v) => {
      if (v === undefined) return;
      const found = (["ascii", "old-ascii", "unicode"] as const).find((s) => s.startsWith(v.toLowerCase()));
      if (!found) return "\\pset: allowed line styles are ascii, old-ascii, unicode";
      o.linestyle = found;
    },
    say: (o) => `Line style is ${o.linestyle}.`,
    show: (o) => o.linestyle,
  },
  null: { set: (o, v) => void (v !== undefined && (o.null = v)), say: (o) => `Null display is "${o.null}".`, show: (o) => quoted(o.null) },
  numericlocale: flag("numericlocale", "numericlocale", (on) => `Locale-adjusted numeric output is ${onOff(on)}.`),
  pager: {
    set: (o, v) => {
      const on = v === undefined ? o.pager === "off" : v.toLowerCase() === "always" ? "always" : parseBoolean(v);
      if (on === undefined) return `unrecognized value "${v}" for "\\pset pager"\nAvailable values are: on, off, always.`;
      o.pager = on === "always" ? on : onOff(on);
    },
    say: (o) => (o.pager === "on" ? "Pager is used for long output." : o.pager === "off" ? "Pager usage is off." : "Pager is always used."),
    show: (o) => String(["off", "on", "always"].indexOf(o.pager)),
  },
  pager_min_lines: { set: (o, v) => void (v !== undefined && (o.pagerMinLines = integer(v))), say: (o) => `Pager won't be used for less than ${o.pagerMinLines} line${o.pagerMinLines === 1 ? "" : "s"}.`, show: (o) => String(o.pagerMinLines) },
  recordsep: { set: (o, v) => void (v !== undefined && Object.assign(o, { recordsep: v, recordsepZero: false })), say: recordsep, show: (o) => quoted(o.recordsep) },
  recordsep_zero: { ...flag("recordsepZero", "recordsep_zero", (_, o) => recordsep(o)) },
  tableattr: { set: (o, v) => void (o.tableattr = v), say: (o) => (o.tableattr ? `Table attributes are "${o.tableattr}".` : "Table attributes unset."), show: (o) => (o.tableattr ? quoted(o.tableattr) : "") },
  title: { set: (o, v) => void (o.title = v), say: (o) => (o.title ? `Title is "${o.title}".` : "Title is unset."), show: (o) => (o.title ? quoted(o.title) : "") },
  tuples_only: flag("tuplesOnly", "tuples_only", (on) => `Tuples only is ${onOff(on)}.`),
};
const SHORT: Record<string, string> = { x: "expanded", vertical: "expanded", t: "tuples_only", T: "tableattr", C: "title" };

/** Listed as in the real one, and always so. */
const FIXED = [["unicode_border_linestyle", "single"], ["unicode_column_linestyle", "single"], ["unicode_header_linestyle", "single"], ["xheader_width", "full"]];

/** \pset NAME VALUE. The answer is what to say, or what is wrong. */
export const pset = (o: PrintSettings, name: string, value: string | undefined): { say: string } | { problem: string } => {
  const option = PSET[SHORT[name] ?? name];
  if (FIXED.some(([n]) => n === name)) return { problem: `\\pset: ${name} cannot be changed in this playground` };
  if (!option) return { problem: `\\pset: unknown option: ${name}` };
  const problem = option.set(o, value);
  return problem ? { problem } : { say: option.silent && value !== undefined ? "" : option.say(o) };
};
export const PSET_NAMES = Object.keys(PSET);
export const listPset = (o: PrintSettings) => [...PSET_NAMES.map((n) => [n, PSET[n].show(o)]), ...FIXED].map(([n, value]) => `${n.padEnd(24)} ${value}\n`).join("");
