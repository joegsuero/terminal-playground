/** Filters: they read files or standard input and write text. */
import { Command, TerminalLine } from "@/types/types";
import { contentSize } from "@/lib/archive";
import { fromBytes, join, sliceBytes, toBytes } from "@/lib/bytes";
import { byLine } from "@/lib/collate";
import { isEndless, readDevice } from "@/lib/devices";
import { unescape } from "@/lib/format";
import { posixRegex } from "@/lib/regex";
import { parseSize } from "./pieces";
import { badFlag, CommandFs, err, flagProblem, lines, linesOf, named, parseFlags, readSources, save, text } from "./util";

/** True when no operand names a file, so the text comes from the keyboard. */
const fromKeyboard = (value: string) => (args: string[]) => parseFlags(args, { value }).operands.every((f) => f === "-");

// ---- cat, tac, nl, rev -----------------------------------------------------------

/** How -v shows a byte that is not text: ^M, ^[, M-C. */
const visible = (line: string) =>
  // eslint-disable-next-line no-control-regex
  line.replace(/[\x00-\x08\x0b-\x1f\x7f]|[^\x00-\x7f]+/g, (c) =>
    Array.from(toBytes(c), (b) => {
      const low = b & 0x7f;
      return (b > 127 ? "M-" : "") + (low < 32 ? `^${String.fromCharCode(low + 64)}` : low === 127 ? "^?" : String.fromCharCode(low));
    }).join("")
  );

export const cat: Command = {
  name: "cat",
  description: "Print files, one after another",
  readsKeyboard: fromKeyboard(""),
  byLine: (args) => args.length === 0,
  execute: (args, fs: CommandFs, _history, stdin) => {
    const f = parseFlags(args, { bool: "nbsEATvetu", long: ["number", "number-nonblank", "squeeze-blank", "show-ends", "show-tabs", "show-all", "show-nonprinting"] });
    if (f.unknown) return [badFlag("cat", f.unknown)];
    const { sources, problems } = readSources(fs, f.operands, stdin, named("cat"));
    let content = sources.map((s) => s.content).reduce(join, "");
    if (args.some((a) => a.startsWith("-") && a !== "-")) {
      const ends = f.has("E", "A", "e", "show-ends", "show-all");
      const nonBlank = f.has("b", "number-nonblank");
      const number = f.has("n", "number") || nonBlank;
      const complete = content.endsWith("\n");
      let rows = linesOf(content);
      if (f.has("s", "squeeze-blank")) rows = rows.filter((l, i) => l !== "" || rows[i - 1] !== "");
      let n = 0;
      rows = rows.map((l, i) => {
        const seen = f.has("v", "A", "e", "t", "show-nonprinting", "show-all") ? visible(l) : l;
        const shown = f.has("T", "A", "t", "show-tabs", "show-all") ? seen.replace(/\t/g, "^I") : seen;
        const end = ends && (i < rows.length - 1 || complete) ? "$" : "";
        return (number && !(nonBlank && l === "") ? `${String(++n).padStart(6)}\t` : "") + shown + end;
      });
      content = rows.join("\n") + (complete ? "\n" : "");
    }
    return [...problems, ...text(content)];
  },
};

/** cat /dev/urandom: it goes on until someone stops it. */
cat.follow = (args, fs: CommandFs) => {
  const devices = args.map((a) => fs.getFile(a)?.device);
  if (!devices.some((d) => d && isEndless(d)) || args.some((a, i) => a.startsWith("-") || !devices[i])) return null;
  const device = devices.find((d) => d && isEndless(d))!;
  return { lines: [], stream: { delay: 0, tick: () => ({ lines: text(readDevice(device, 1024)), next: 50 }), interrupt: () => [] } };
};

export const tac: Command = {
  name: "tac",
  description: "Print files with the last line first",
  readsKeyboard: fromKeyboard(""),
  execute: (args, fs: CommandFs, _history, stdin) => {
    const { sources, problems } = readSources(fs, args, stdin, (n, why) => (why === "Is a directory" ? `tac: ${n}: read error: ${why}` : `tac: failed to open '${n}' for reading: ${why}`));
    return [...problems, ...sources.flatMap((s) => lines(linesOf(s.content).reverse()))];
  },
};

export const nl: Command = {
  name: "nl",
  description: "Number the lines of a file",
  readsKeyboard: fromKeyboard("bwsvinhfd"),
  execute: (args, fs: CommandFs, _history, stdin) => {
    const f = parseFlags(args, { bool: "p", value: "bwsvinhfdl", longValue: ["body-numbering", "number-width", "number-separator", "starting-line-number", "line-increment", "number-format"], long: ["no-renumber"] });
    const problem = flagProblem("nl", f);
    if (problem) return [problem];
    const { sources, problems } = readSources(fs, f.operands, stdin, named("nl"));
    const width = Number(f.get("w", "number-width") ?? 6);
    const separator = f.get("s", "number-separator") ?? "\t";
    const style = f.get("b", "body-numbering") ?? "t";
    if (!/^[atn]$|^p/.test(style)) return [err(`nl: invalid body numbering style: ‘${style}’\nTry 'nl --help' for more information.`)];
    const shape = f.get("n", "number-format") ?? "rn";
    if (!["ln", "rn", "rz"].includes(shape)) return [err(`nl: invalid line numbering format: ‘${shape}’\nTry 'nl --help' for more information.`)];
    const pattern = style.startsWith("p") ? posixRegex(style.slice(1)) : null;
    const step = Number(f.get("i", "line-increment") ?? 1);
    let n = Number(f.get("v", "starting-line-number") ?? 1) - step;
    const number = (value: string) => (shape === "ln" ? value.padEnd(width) : value.padStart(width, shape === "rz" ? "0" : " "));
    const counts = (l: string) => (pattern ? pattern.test(l) : style === "a" || (style === "t" && l !== ""));
    const rows = linesOf(sources.map((s) => s.content).join(""));
    return [...problems, ...lines(rows.map((l) => (counts(l) ? number(String((n += step))) + separator + l : " ".repeat(width + separator.length) + l)))];
  },
};

export const rev: Command = {
  name: "rev",
  description: "Reverse the characters of every line",
  readsKeyboard: fromKeyboard(""),
  byLine: () => true,
  execute: (args, fs: CommandFs, _history, stdin) => {
    const { sources, problems } = readSources(fs, args, stdin, (n, why) => `rev: cannot open ${n}: ${why}`);
    return [...problems, ...lines(sources.flatMap((s) => linesOf(s.content).map((l) => [...l].reverse().join(""))))];
  },
};

// ---- head ------------------------------------------------------------------------

/** -5 means -n 5, in head and in tail. */
export const countFlag = (args: string[]) => args.map((a, i) => (/^-\d+$/.test(a) && !/^-[nc]$/.test(args[i - 1] ?? "") ? `-n${a.slice(1)}` : a));

/** ==> name <== before each file, when there are several. */
export const titled = (parts: { name: string; content: string }[], show: boolean): TerminalLine[] =>
  parts.flatMap((p, i) => text((show ? `${i > 0 ? "\n" : ""}==> ${p.name === "-" ? "standard input" : p.name} <==\n` : "") + p.content));

export const cannotOpen = (cmd: string) => (name: string, reason: string) =>
  reason === "Is a directory" ? `${cmd}: error reading '${name}': Is a directory` : `${cmd}: cannot open '${name}' for reading: ${reason}`;

export const head: Command = {
  name: "head",
  description: "Print the first lines of a file",
  readsKeyboard: (args) => fromKeyboard("nc")(countFlag(args)),
  execute: (args, fs: CommandFs, _history, stdin) => {
    const f = parseFlags(countFlag(args), { bool: "qv", value: "nc", long: ["quiet", "verbose"], longValue: ["lines", "bytes"] });
    if (f.unknown) return [badFlag("head", f.unknown)];
    const bytes = f.get("c", "bytes");
    const wanted = bytes ?? f.get("n", "lines") ?? "10";
    const amount = parseSize(wanted.replace(/^-/, ""));
    if (amount === null) return [err(`head: invalid number of ${bytes ? "bytes" : "lines"}: ‘${wanted}’`)];
    const n = wanted.startsWith("-") ? -amount : amount;
    const { sources, problems } = readSources(fs, f.operands, stdin, cannotOpen("head"), bytes && n > 0 ? n : undefined);
    // A negative count leaves out that many at the end.
    const cut = (content: string) => {
      if (bytes) return sliceBytes(content, 0, wanted.startsWith("-") ? Math.max(0, contentSize(content) + n) : n);
      return (content.match(/[^\n]*\n|[^\n]+$/g) ?? []).slice(0, wanted.startsWith("-") ? (n === 0 ? undefined : n) : n).join("");
    };
    const show = !f.has("q", "quiet") && (f.operands.length > 1 || f.has("v", "verbose"));
    return [...problems, ...titled(sources.map((s) => ({ name: s.name, content: cut(s.content) })), show)];
  },
};

// ---- wc --------------------------------------------------------------------------

export const wc: Command = {
  name: "wc",
  description: "Count lines, words and bytes",
  readsKeyboard: fromKeyboard(""),
  execute: (args, fs: CommandFs, _history, stdin) => {
    const f = parseFlags(args, { bool: "lwcmL", long: ["lines", "words", "bytes", "chars", "max-line-length"], longValue: ["total"] });
    if (f.unknown) return [badFlag("wc", f.unknown)];
    const all = !f.given.some(([n]) => n !== "total");
    // Between the others, and with zeros for a directory.
    const { sources, problems, inOrder } = readSources(fs, f.operands, stdin, named("wc"));
    const rows = [...sources, ...f.operands.filter((name) => name !== "-" && fs.isDirectory(name)).map((name) => ({ name, content: "" }))].sort((a, b) => f.operands.indexOf(a.name) - f.operands.indexOf(b.name)).map((s) => ({
      name: f.operands.length === 0 ? "" : s.name,
      counts: [
        ...(all || f.has("l", "lines") ? [s.content.split("\n").length - 1] : []),
        ...(all || f.has("w", "words") ? [(s.content.match(/\S+/g) ?? []).length] : []),
        ...(f.has("m", "chars") ? [[...s.content].length] : []),
        ...(all || f.has("c", "bytes") ? [contentSize(s.content)] : []),
        ...(f.has("L", "max-line-length") ? [Math.max(0, ...linesOf(s.content).map((l) => l.length))] : []),
      ],
    }));
    // The longest line of all, and the sum of everything else.
    const longest = (i: number) => f.has("L", "max-line-length") && i === rows[0].counts.length - 1;
    const total = rows.length > 0 ? rows[0].counts.map((_, i) => rows.reduce((n, r) => (longest(i) ? Math.max(n, r.counts[i]) : n + r.counts[i]), 0)) : [];
    const when = f.get("total") ?? "auto";
    if (when === "only") return [...problems, ...lines([total.join(" ")])];
    const sumRow = when === "always" || (when === "auto" && f.operands.length > 1) ? [{ name: "total", counts: total }] : [];

    // Columns are as wide as the largest size; text from a pipe gets a width of 7.
    const sizes = sources.reduce((n, s) => n + contentSize(s.content), 0);
    const single = rows.length + problems.length === 1 && rows[0]?.counts.length === 1;
    const width = single ? 1 : f.operands.length === 0 || f.operands.some((name) => name === "-" || fs.isDirectory(name)) ? 7 : String(sizes).length;
    const show = (r: { name: string; counts: number[] }) => r.counts.map((n) => String(n).padStart(width)).join(" ") + (r.name ? ` ${r.name}` : "");
    const files = inOrder((s) => lines([show(rows.find((r) => r.name === (f.operands.length === 0 ? "" : s.name))!)]));
    const directories = files.flatMap((l) => {
      const name = l.type === "error" ? l.content.match(/^wc: (.*): Is a directory$/)?.[1] : undefined;
      return name === undefined ? [l] : [l, ...lines([show(rows.find((r) => r.name === name)!)])];
    });
    return [...directories, ...lines(sumRow.map(show))];
  },
};

// ---- sort, uniq -------------------------------------------------------------------

interface SortKey {
  from: [field: number, char: number];
  to?: [field: number, char: number];
  flags: string;
}

const SIZES = ["", "K", "M", "G", "T", "P"];
const sizeOf = (s: string) => {
  const m = s.trim().match(/^(-?[\d.]+)([KMGTP]?)/i);
  return m ? Number(m[1]) * 1024 ** SIZES.indexOf(m[2].toUpperCase()) : 0;
};
const MONTHS = "JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC";

const comparator = (flags: string, order: (a: string, b: string) => number) => (a: string, b: string): number => {
  if (/[bnhgM]/.test(flags)) [a, b] = [a.trimStart(), b.trimStart()];
  let d: number;
  if (/[ng]/.test(flags)) d = (parseFloat(a) || 0) - (parseFloat(b) || 0);
  else if (flags.includes("h")) d = sizeOf(a) - sizeOf(b);
  else if (flags.includes("M")) d = MONTHS.indexOf(a.slice(0, 3).toUpperCase()) - MONTHS.indexOf(b.slice(0, 3).toUpperCase());
  else if (flags.includes("V")) d = a.localeCompare(b, "en", { numeric: true });
  else d = flags.includes("f") ? order(a.toUpperCase(), b.toUpperCase()) : order(a, b);
  return flags.includes("r") ? -d : d;
};

export const sort: Command = {
  name: "sort",
  description: "Sort lines",
  readsKeyboard: fromKeyboard("kto"),
  execute: (args, fs: CommandFs, _history, stdin) => {
    const f = parseFlags(args, {
      bool: "bcCdfghiMmnrRsuVz",
      value: "ktoST",
      long: ["reverse", "numeric-sort", "human-numeric-sort", "general-numeric-sort", "month-sort", "random-sort", "dictionary-order", "ignore-leading-blanks", "unique", "ignore-case", "check", "stable", "version-sort", "merge", "zero-terminated"],
      longValue: ["key", "field-separator", "output", "parallel", "buffer-size", "temporary-directory"],
    });
    const problem = flagProblem("sort", f);
    if (problem) {
      fs.status = 2;
      return [problem];
    }
    const { sources, problems } = readSources(fs, f.operands, stdin, (n, why) => (why === "Is a directory" ? `sort: read failed: ${n}: ${why}` : `sort: cannot read: ${n}: ${why}`));
    if (problems.length > 0) {
      fs.status = 2;
      return problems.slice(0, 1);
    }

    const global = [
      ...[..."bdfghMnrRV"].filter((c) => f.has(c)),
      ...(f.has("reverse") ? ["r"] : []), ...(f.has("numeric-sort") ? ["n"] : []), ...(f.has("human-numeric-sort") ? ["h"] : []),
      ...(f.has("ignore-case") ? ["f"] : []), ...(f.has("version-sort") ? ["V"] : []),
      ...(f.has("general-numeric-sort") ? ["g"] : []), ...(f.has("month-sort") ? ["M"] : []), ...(f.has("random-sort") ? ["R"] : []), ...(f.has("ignore-leading-blanks") ? ["b"] : []),
    ].join("");
    const keys: SortKey[] = [];
    for (const k of f.all("k", "key")) {
      const m = k.match(/^(\d+)(?:\.(\d+))?([a-zA-Z]*)(?:,(\d+)(?:\.(\d+))?([a-zA-Z]*))?$/);
      if (!m || m[1] === "0") {
        fs.status = 2;
        return [err(m ? `sort: -: invalid field specification ‘${k}’` : `sort: invalid number at field start: invalid count at start of ‘${k}’`)];
      }
      const flags = m[3] + (m[6] ?? "");
      keys.push({ from: [Number(m[1]), Number(m[2] ?? 1)], to: m[4] ? [Number(m[4]), Number(m[5] ?? 0)] : undefined, flags: flags || global });
    }

    const separator = f.get("t", "field-separator");
    const tab = separator === undefined ? undefined : unescape(separator);
    // Without -t a field keeps the blanks before it, as in sort.
    const split = (l: string) => (tab === undefined ? l.match(/\s*\S+/g) ?? [""] : l.split(tab));
    const pick = (l: string, key: SortKey) => {
      const fields = split(l);
      const glue = tab ?? "";
      const [f1, c1] = key.from;
      const last = key.to?.[0] ?? fields.length;
      const part = fields.slice(f1 - 1, last);
      if (part.length === 0) return "";
      if (key.to?.[1]) part[part.length - 1] = part[part.length - 1].slice(0, key.to[1]);
      part[0] = part[0].slice(c1 - 1);
      return part.join(glue);
    };

    const order = byLine(fs);
    const compareKeys = (a: string, b: string) => {
      if (keys.length === 0) return comparator(global, order)(a, b);
      for (const k of keys) {
        const d = comparator(k.flags, order)(pick(a, k), pick(b, k));
        if (d !== 0) return d;
      }
      return 0;
    };
    const unique = f.has("u", "unique");
    const lastResort = (a: string, b: string) => (unique || f.has("s", "stable") ? 0 : order(a, b) * (global.includes("r") ? -1 : 1));

    const nul = f.has("z", "zero-terminated");
    let rows = sources.flatMap((s) => (nul ? s.content.replace(/\0$/, "").split("\0") : linesOf(s.content)));
    if (f.has("c", "check", "C")) {
      const wrong = rows.findIndex((l, i) => i > 0 && (compareKeys(rows[i - 1], l) || lastResort(rows[i - 1], l)) > 0);
      fs.status = wrong === -1 ? 0 : 1;
      return wrong === -1 || f.has("C") ? [] : [err(`sort: ${sources[0].name}:${wrong + 1}: disorder: ${rows[wrong]}`)];
    }
    if (global.includes("R")) rows = rows.map((l) => [Math.random(), l] as const).sort((a, b) => a[0] - b[0]).map(([, l]) => l);
    else rows.sort((a, b) => compareKeys(a, b) || lastResort(a, b));
    if (unique) rows = rows.filter((l, i) => i === 0 || compareKeys(rows[i - 1], l) !== 0);

    const target = f.get("o", "output");
    if (target === undefined) return nul ? text(rows.map((r) => `${r}\0`).join("")) : lines(rows);
    const refused = fs.openForWrite(target, false);
    if (refused) return [err(`sort: open failed: ${target}: ${refused}`)];
    fs.createFile(target, rows.map((l) => l + "\n").join(""));
    return [];
  },
};

export const uniq: Command = {
  name: "uniq",
  description: "Merge equal lines that are next to each other",
  readsKeyboard: fromKeyboard("fsw"),
  execute: (args, fs: CommandFs, _history, stdin) => {
    const f = parseFlags(args, { bool: "cdDuiz", value: "fsw", long: ["count", "repeated", "unique", "ignore-case", "all-repeated"], longValue: ["skip-fields", "skip-chars", "check-chars"] });
    const problem = flagProblem("uniq", f);
    if (problem) return [problem];
    if (f.operands.length > 2) return [err(`uniq: extra operand ‘${f.operands[2]}’\nTry 'uniq --help' for more information.`)];
    const { sources, problems } = readSources(fs, f.operands.slice(0, 1), stdin, named("uniq"));
    if (problems.length > 0) return problems;
    const skip = Number(f.get("f", "skip-fields") ?? 0);
    const from = Number(f.get("s", "skip-chars") ?? 0);
    const most = Number(f.get("w", "check-chars") ?? Infinity);
    const key = (l: string) => {
      const rest = (skip > 0 ? l.replace(new RegExp(`^(?:\\s*\\S+){0,${skip}}`), "") : l).slice(from).slice(0, most);
      return f.has("i", "ignore-case") ? rest.toLowerCase() : rest;
    };
    const groups: { line: string; n: number; all: string[] }[] = [];
    for (const l of linesOf(sources[0].content)) {
      const last = groups[groups.length - 1];
      if (last && key(last.line) === key(l)) {
        last.n++;
        last.all.push(l);
      } else groups.push({ line: l, n: 1, all: [l] });
    }
    const wanted = groups.filter((g) => (!f.has("d", "repeated") || g.n > 1) && (!f.has("u", "unique") || g.n === 1));
    const rows = f.has("D", "all-repeated") ? groups.filter((g) => g.n > 1).flatMap((g) => g.all) : wanted.map((g) => (f.has("c", "count") ? `${String(g.n).padStart(7)} ${g.line}` : g.line));
    if (f.operands[1] === undefined) return lines(rows);
    const refused = save(fs, f.operands[1], rows.map((r) => `${r}\n`).join(""));
    return refused ? [err(`uniq: ${f.operands[1]}: ${refused}`)] : [];
  },
};

// ---- cut, tr, paste, tee -------------------------------------------------------------

/** "1,3-5,7-" as a test on positions. */
const ranges = (list: string): ((n: number) => boolean) | null => {
  const parts = list.split(",").map((p) => p.match(/^(\d*)(-?)(\d*)$/));
  if (parts.some((m) => !m || (m[1] === "" && m[3] === "") || m[1] === "0")) return null;
  return (n) => parts.some((m) => n >= Number(m![1] || 1) && n <= (m![2] ? Number(m![3] || Infinity) : Number(m![1])));
};

export const cut: Command = {
  name: "cut",
  description: "Keep some columns of every line",
  readsKeyboard: fromKeyboard("dfcb"),
  execute: (args, fs: CommandFs, _history, stdin) => {
    const f = parseFlags(args, { bool: "snz", value: "dfcb", long: ["complement", "only-delimited", "zero-terminated"], longValue: ["delimiter", "fields", "characters", "bytes", "output-delimiter"] });
    if (f.unknown) return [badFlag("cut", f.unknown)];
    const fields = f.get("f", "fields");
    const list = fields ?? f.get("c", "b", "characters", "bytes");
    if (list === undefined) return [err("cut: you must specify a list of bytes, characters, or fields\nTry 'cut --help' for more information.")];
    const delimiter = f.get("d", "delimiter") ?? "\t";
    if ([...delimiter].length !== 1) return [err("cut: the delimiter must be a single character\nTry 'cut --help' for more information.")];
    const inside = ranges(list);
    const odd = list.split(",").find((p) => /[^\d-]/.test(p));
    const down = list.split(",").some((p) => /^\d+-\d+$/.test(p) && Number(p.split("-")[0]) > Number(p.split("-")[1]));
    if (odd !== undefined || down) return [err(`cut: ${down ? "invalid decreasing range" : `invalid ${fields !== undefined ? "field" : "byte/character"} value ‘${odd}’`}\nTry 'cut --help' for more information.`)];
    if (!inside) return [err(`cut: ${fields !== undefined ? "fields are numbered from 1" : "byte/character positions are numbered from 1"}\nTry 'cut --help' for more information.`)];
    const keep = (_: string, i: number) => inside(i + 1) !== f.has("complement");

    const { sources, problems } = readSources(fs, f.operands, stdin, named("cut"));
    const nul = f.has("z", "zero-terminated");
    const rows = sources.flatMap((s) => (nul ? s.content.replace(/\0$/, "").split("\0") : linesOf(s.content)));
    const result = rows.flatMap((l) => {
      // -c counts bytes too, as in the real one: ñ takes two.
      if (fields === undefined) return [fromBytes(toBytes(l).filter((_, i) => keep("", i)))];
      if (!l.includes(delimiter)) return f.has("s", "only-delimited") ? [] : [l];
      return [l.split(delimiter).filter(keep).join(f.get("output-delimiter") ?? delimiter)];
    });
    return [...problems, ...(nul ? text(result.map((r) => `${r}\0`).join("")) : lines(result))];
  },
};

const between = (from: string, to: string) => {
  const start = from.codePointAt(0)!;
  return Array.from({ length: to.codePointAt(0)! - start + 1 }, (_, i) => String.fromCodePoint(start + i));
};
const TR_CLASSES: Record<string, string[]> = {
  lower: between("a", "z"), upper: between("A", "Z"), digit: between("0", "9"),
  alpha: [...between("A", "Z"), ...between("a", "z")],
  alnum: [...between("0", "9"), ...between("A", "Z"), ...between("a", "z")],
  space: ["\t", "\n", "\v", "\f", "\r", " "], blank: ["\t", " "],
  xdigit: [...between("0", "9"), ...between("A", "F"), ...between("a", "f")], print: between(" ", "~"), graph: between("!", "~"), cntrl: [...between("\0", "\x1f"), "\x7f"],
  punct: [...between("!", "/"), ...between(":", "@"), ...between("[", "`"), ...between("{", "~")],
};

/** The characters a tr set stands for: ranges, classes and escapes. */
const trSet = (set: string): string[] => {
  const chars = [...unescape(set.replace(/\[:(\w+):\]/g, (whole, name) => (TR_CLASSES[name] ? `\u0001${name}\u0002` : whole)))];
  const result: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === "\u0001") {
      const end = chars.indexOf("\u0002", i);
      result.push(...TR_CLASSES[chars.slice(i + 1, end).join("")]);
      i = end;
    } else if (chars[i + 1] === "-" && chars[i + 2] !== undefined && chars[i + 2] >= chars[i]) {
      result.push(...between(chars[i], chars[i + 2]));
      i += 2;
    } else result.push(chars[i]);
  }
  return result;
};

export const tr: Command = {
  name: "tr",
  description: "Replace or delete characters",
  readsKeyboard: () => true,
  byLine: () => true,
  execute: (args, _fs, _history, stdin) => {
    const f = parseFlags(args, { bool: "cCdst", long: ["complement", "delete", "squeeze-repeats", "truncate-set1"] });
    if (f.unknown) return [badFlag("tr", f.unknown)];
    const [from, to, extra] = f.operands;
    const remove = f.has("d", "delete");
    const squeeze = f.has("s", "squeeze-repeats");
    if (from === undefined) return [err("tr: missing operand\nTry 'tr --help' for more information.")];
    if (to === undefined && !remove && !squeeze) return [err(`tr: missing operand after ‘${from}’\nTwo strings must be given when translating.\nTry 'tr --help' for more information.`)];
    if (extra !== undefined || (remove && !squeeze && to !== undefined)) return [err(`tr: extra operand ‘${extra ?? to}’\n${remove && extra === undefined ? "Only one string may be given when deleting without squeezing repeats.\n" : ""}Try 'tr --help' for more information.`)];
    for (const set of [from, to ?? ""]) {
      const unknown = [...set.matchAll(/\[:(\w*):\]/g)].find((m) => !Object.hasOwn(TR_CLASSES, m[1]));
      if (unknown) return [err(`tr: invalid character class ‘${unknown[1]}’`)];
      const back = [...set.matchAll(/(\\?.)-([^\]])/g)].find((m) => m[1].length === 1 && m[1] > m[2]);
      if (back) return [err(`tr: range-endpoints of '${back[0]}' are in reverse collating sequence order`)];
    }

    const set2 = to === undefined ? [] : trSet(to);
    const set1 = f.has("t", "truncate-set1") && to !== undefined ? trSet(from).slice(0, set2.length) : trSet(from);
    const first = new Set(set1);
    const complement = f.has("c", "C", "complement");
    const inFirst = (c: string) => first.has(c) !== complement;
    // The last character of set 2 stands for whatever set 1 has left.
    const map = new Map(set1.map((c, i) => [c, set2[i] ?? set2[set2.length - 1]]));

    let result = "";
    let previous = "";
    const squeezed = squeeze ? (set2.length > 0 ? new Set(set2) : null) : undefined;
    for (const c of stdin ?? "") {
      if (remove && inFirst(c)) continue;
      const next = !remove && to !== undefined && inFirst(c) ? (complement ? set2[set2.length - 1] : map.get(c)!) : c;
      const once = squeezed === undefined ? false : squeezed === null ? inFirst(next) : squeezed.has(next);
      if (!(once && next === previous)) result += next;
      previous = next;
    }
    return text(result);
  },
};

export const paste: Command = {
  name: "paste",
  description: "Join the lines of several files side by side",
  readsKeyboard: fromKeyboard("d"),
  execute: (args, fs: CommandFs, _history, stdin) => {
    const f = parseFlags(args, { bool: "s", value: "d", longValue: ["delimiters"], long: ["serial"] });
    const wrong = flagProblem("paste", f);
    if (wrong) return [wrong];
    const { sources, problems } = readSources(fs, f.operands, stdin, named("paste"));
    if (problems.length > 0) return problems;
    const glue = unescape(f.get("d", "delimiters") ?? "\t") || "";
    const join = (cells: string[]) => cells.reduce((row, cell, i) => row + (i > 0 ? glue[(i - 1) % glue.length] ?? "" : "") + cell, "");
    // Several "-" take turns to read the lines of the input.
    const dashes = sources.filter((s) => s.name === "-").length;
    let turn = 0;
    const columns = sources.map((s) => {
      if (s.name !== "-" || f.has("s", "serial")) return linesOf(s.content);
      const mine = turn++;
      return linesOf(s.content).filter((_, i) => i % dashes === mine);
    });
    if (f.has("s", "serial")) return lines(columns.map(join));
    const height = Math.max(...columns.map((c) => c.length));
    return lines(Array.from({ length: height }, (_, i) => join(columns.map((c) => c[i] ?? ""))));
  },
};

export const tee: Command = {
  name: "tee",
  description: "Write the input to files and to the screen",
  readsKeyboard: () => true,
  execute: (args, fs: CommandFs, _history, stdin) => {
    const f = parseFlags(args, { bool: "aip", long: ["append"] });
    if (f.unknown) return [badFlag("tee", f.unknown)];
    const problems: TerminalLine[] = [];
    for (const name of f.operands) {
      const append = f.has("a", "append");
      const problem = fs.openForWrite(name, append);
      if (problem) problems.push(err(`tee: ${name}: ${problem}`));
      else fs.createFile(name, (append ? fs.getFile(name)?.content ?? "" : "") + (stdin ?? ""));
    }
    return [...problems, ...text(stdin ?? "")];
  },
};
