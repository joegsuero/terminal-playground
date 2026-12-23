/**
 * The options of a git command, written as its -h prints them, and how they
 * are read: "-m, --[no-]message <message>" says everything about one.
 */
import { Failed } from "@/lib/git/errors";

/** Flags and meaning; a title on its own; or nothing, for an empty line. */
export type Row = [flags: string, meaning: string] | [title: string] | [];

interface Option {
  short?: string;
  long?: string;
  /** "--no-NAME" works too. */
  negatable: boolean;
  value: "none" | "required" | "optional";
}

const read = (flags: string): Option => {
  const short = flags.match(/^-([^-\s[,])/)?.[1];
  const long = flags.match(/--(\[no-\])?([\w-]+)/);
  const value = /\[=?[<(]/.test(flags) ? "optional" : /[<(]/.test(flags) ? "required" : "none";
  return { short, long: long?.[2], negatable: Boolean(long?.[1]), value };
};

const parsed = new WeakMap<Row[], Option[]>();
const optionsOf = (rows: Row[]): Option[] => {
  let options = parsed.get(rows);
  if (!options) parsed.set(rows, (options = rows.filter((r): r is [string, string] => r.length === 2).map(([flags]) => read(flags))));
  return options;
};

export type Value = string | boolean;

export class Args {
  /** What was given, in order. Options without a value are true, and false after --no-. */
  readonly given: [name: string, value: Value][] = [];
  /** Words that are not options. */
  rest: string[] = [];
  /** Options the command did not list, when it takes any (`loose`). */
  unknown: string[] = [];
  /** Those after "--"; null when there was none. */
  after: string[] | null = null;

  private last(name: string): Value | undefined {
    for (let i = this.given.length - 1; i >= 0; i--) if (this.given[i][0] === name) return this.given[i][1];
    return undefined;
  }
  /** Whether an option is on, by its long name or its letter. */
  has(...names: string[]): boolean {
    return names.some((n) => (this.last(n) ?? false) !== false);
  }
  /** Whether it was turned off with --no-. */
  no(name: string): boolean {
    return this.last(name) === false;
  }
  /** Its value: undefined when it was not given, or was given without one. */
  text(name: string): string | undefined {
    const value = this.last(name);
    return typeof value === "string" ? value : undefined;
  }
  all(name: string): string[] {
    return this.given.filter(([n, v]) => n === name && typeof v === "string").map(([, v]) => v as string);
  }
  number(name: string): number | undefined {
    const text = this.text(name);
    if (text === undefined) return undefined;
    if (!/^[-+]?\d+$/.test(text)) throw new Failed(`error: ${name.length > 1 ? "option" : "switch"} \`${name}' expects a numerical value\n`, 129);
    return Number(text);
  }
  /** Which of these came last. */
  latest(...names: string[]): string | undefined {
    for (let i = this.given.length - 1; i >= 0; i--) if (names.includes(this.given[i][0]) && this.given[i][1] !== false) return this.given[i][0];
    return undefined;
  }
  /** All the words, with those after "--". */
  get words(): string[] {
    return [...this.rest, ...(this.after ?? [])];
  }
}

const GAP = 26;
/** One row of a usage text, in git's columns. */
const usageRow = (row: Row): string => {
  if (row.length === 0) return "";
  if (row.length === 1) return row[0];
  const flags = `    ${row[0]}`;
  return flags.length <= GAP - 2 ? flags.padEnd(GAP) + row[1] : `${flags}\n${" ".repeat(GAP)}${row[1]}`;
};

export const usageText = (usage: string[], rows: Row[]): string => {
  const head = usage.map((u, i) => `${i === 0 ? "usage" : "   or"}: ${u}`).join("\n");
  return `${head}\n${rows.length > 0 ? `\n${rows.map(usageRow).join("\n")}\n` : ""}\n`;
};

export interface ParseRules {
  usage: string[];
  options: Row[];
  /** What to do with an option that is not in the list; without it, an error and the usage. */
  unknown?: (word: string) => void;
  /** The first word that is not an option ends them. */
  stop?: boolean;
  /** Options whose place among the words counts, as in `A --not B`: they are left there. */
  inPlace?: RegExp;
}

export const parseArgs = (words: string[], { usage, options: rows, unknown, stop, inPlace }: ParseRules): Args => {
  const options = optionsOf(rows);
  const args = new Args();
  const wrong = (message: string, withUsage = true) => new Failed(`error: ${message}\n${withUsage ? usageText(usage, rows) : ""}`, 129);
  const give = (o: Option, value: Value) => args.given.push([o.long ?? o.short!, value]);
  const number = rows.find((r) => r[0]?.startsWith("-<n"));

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === "--") {
      args.after = words.slice(i + 1);
      break;
    }
    if (!word.startsWith("-") || word === "-") {
      if (stop) {
        args.rest.push(...words.slice(i));
        break;
      }
      args.rest.push(word);
      continue;
    }
    if (/^-\d+$/.test(word) && number) {
      args.given.push(["<n>", word.slice(1)]);
      continue;
    }
    if (inPlace?.test(word)) args.rest.push(word);
    if (word.startsWith("--")) {
      const [, name, given] = word.slice(2).match(/^([^=]*)(?:=([^]*))?$/)!;
      const off = name.startsWith("no-") ? name.slice(3) : null;
      const exact = options.find((o) => o.long === name) ?? options.find((o) => o.long === off && o.negatable);
      // Part of a name is enough when it can be only one.
      const near = exact ? [exact] : options.filter((o) => o.long?.startsWith(name) || (off && o.negatable && o.long?.startsWith(off)));
      if (near.length > 1) {
        const written = (o: Option) => `--${o.long!.startsWith(name) ? "" : "no-"}${o.long}`;
        throw wrong(`ambiguous option: ${name} (could be ${near.slice(0, 2).map(written).join(" or ")})`);
      }
      const [option] = near;
      if (!option) {
        if (!unknown) throw wrong(`unknown option \`${word.slice(2)}'`);
        unknown(word);
        continue;
      }
      if (option.long !== name && !option.long!.startsWith(name)) {
        if (given !== undefined) throw wrong(`option \`${name}' takes no value`, false);
        give(option, false);
      } else if (option.value === "none") {
        if (given !== undefined) throw wrong(`option \`${option.long}' takes no value`, false);
        give(option, true);
      } else if (option.value === "optional" || given !== undefined) give(option, given ?? true);
      else if (i + 1 < words.length) give(option, words[++i]);
      else throw wrong(`option \`${option.long}' requires a value`, false);
      continue;
    }
    for (let k = 1; k < word.length; k++) {
      const option = options.find((o) => o.short === word[k]);
      if (!option) {
        if (!unknown) throw wrong(`unknown switch \`${word[k]}'`);
        unknown(`-${word.slice(k)}`);
        break;
      }
      if (option.value === "none") {
        give(option, true);
        continue;
      }
      const attached = word.slice(k + 1);
      if (attached || option.value === "optional") give(option, attached || true);
      else if (i + 1 < words.length) give(option, words[++i]);
      else throw wrong(`switch \`${option.short}' requires a value`, false);
      break;
    }
  }
  return args;
};

/** Every option as it is typed, for Tab. */
export const optionWords = (rows: Row[]): string[] =>
  optionsOf(rows).flatMap((o) => (o.long ? [`--${o.long}${o.value === "required" ? "=" : ""}`] : o.short ? [`-${o.short}`] : []));
