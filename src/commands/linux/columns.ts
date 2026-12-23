/** Text in columns and paragraphs: comm, join, column, fold, fmt, expand, unexpand. */
import { byteLength } from "@/lib/bytes";
import { byLine } from "@/lib/collate";
import { unescape } from "@/lib/format";
import type { Command, TerminalLine } from "@/types/types";
import { err, filter, lines, linesOf, named, readSources, text } from "./util";
import type { CommandFs } from "./util";

const hint = (cmd: string) => `Try '${cmd} --help' for more information.`;

/** Two inputs, or what to print instead of comparing them. */
const pair = (cmd: string, fs: CommandFs, operands: string[], stdin?: string): { rows: string[][] } | { problem: TerminalLine[] } => {
  if (operands.length < 2) return { problem: [err(`${cmd}: missing operand${operands.length === 1 ? ` after ‘${operands[0]}’` : ""}\n${hint(cmd)}`)] };
  if (operands.length > 2) return { problem: [err(`${cmd}: extra operand ‘${operands[2]}’\n${hint(cmd)}`)] };
  const { sources, problems } = readSources(fs, operands, stdin, named(cmd));
  return problems.length > 0 ? { problem: problems.slice(0, 1) } : { rows: sources.map((s) => linesOf(s.content)) };
};

// ---- comm ----------------------------------------------------------------------------

const comm = filter("comm", "Compare two sorted files line by line", { bool: "123z", long: ["check-order", "nocheck-order", "total", "zero-terminated"], longValue: ["output-delimiter"] }, (f, fs, stdin) => {
  const order = byLine(fs);
  const both = pair("comm", fs, f.operands, stdin);
  if ("problem" in both) return both.problem;
  const { rows } = both;
  const glue = unescape(f.get("output-delimiter") ?? "\t");
  const shown = ["1", "2", "3"].map((n) => !f.has(n));
  const indent = shown.map((_, i) => glue.repeat(shown.slice(0, i).filter(Boolean).length));
  const counts = [0, 0, 0];
  const result: TerminalLine[] = [];
  const print = (column: number, line: string) => {
    counts[column]++;
    if (shown[column]) result.push(...lines([indent[column] + line]));
  };
  let unsorted = false;
  const complained = [false, false];
  /** Say it once for each file, when a line comes before the one above it. */
  const check = (file: 0 | 1, i: number): boolean => {
    if (f.has("nocheck-order") || complained[file] || i === 0 || i >= rows[file].length || order(rows[file][i - 1], rows[file][i]) <= 0) return false;
    complained[file] = unsorted = true;
    result.push(err(`comm: file ${file + 1} is not in sorted order`));
    return f.has("check-order");
  };
  let [i, j] = [0, 0];
  let unpaired = false;
  while (i < rows[0].length || j < rows[1].length) {
    const d = i >= rows[0].length ? 1 : j >= rows[1].length ? -1 : order(rows[0][i], rows[1][j]);
    if (d !== 0) unpaired = true;
    print(d < 0 ? 0 : d > 0 ? 1 : 2, d > 0 ? rows[1][j] : rows[0][i]);
    if (d <= 0) i++;
    if (d >= 0) j++;
    if ((unpaired || f.has("check-order")) && ((d <= 0 && check(0, i)) || (d >= 0 && check(1, j)))) return result;
  }
  if (f.has("total")) result.push(...lines([[...counts, "total"].join(glue)]));
  if (unsorted) result.push(err("comm: input is not in sorted order"));
  return result;
}, { before: false });

// ---- join ----------------------------------------------------------------------------

const join = filter("join", "Join the lines of two files that have the same key", { bool: "iz", value: "12ajeotv", long: ["ignore-case", "header", "check-order", "nocheck-order"] }, (f, fs, stdin) => {
  const byKey = byLine(fs);
  const both = pair("join", fs, f.operands, stdin);
  if ("problem" in both) return both.problem;
  const separator = f.get("t") === undefined ? undefined : unescape(f.get("t")!);
  const glue = separator ?? " ";
  const split = (l: string) => (separator === undefined ? l.trim().split(/[ \t]+/) : l.split(separator));
  const fields: number[] = [];
  for (const n of ["1", "2"]) {
    const value = f.get(n, "j") ?? "1";
    if (!/^[1-9]\d*$/.test(value)) return [err(`join: invalid field number: ‘${value}’`)];
    fields.push(Number(value) - 1);
  }
  const bad = [...f.all("a"), ...f.all("v")].find((n) => n !== "1" && n !== "2");
  if (bad !== undefined) return [err(`join: invalid field number: ‘${bad}’`)];

  const tables = both.rows.map((rows, side) => rows.map((l) => ({ line: l, cells: split(l), key: split(l)[fields[side]] ?? "" })));
  type Row = (typeof tables)[0][0];
  const empty = f.get("e") ?? "";
  const order = f.get("o");
  const layout: { side: number; field: number }[] | null = order === undefined || order === "auto" ? null : order.split(/[ ,]+/).map((spec) => (spec === "0" ? { side: -1, field: 0 } : { side: Number(spec[0]) - 1, field: Number(spec.slice(2)) - 1 }));
  if (layout?.some((c) => !(c.side >= -1 && c.side < 2 && c.field >= 0))) return [err(`join: invalid file number in field spec: ‘${order!.split(/[ ,]+/).find((s) => !/^(0|[12]\.[1-9]\d*)$/.test(s))}’`)];
  // -o auto: every line has the columns of the first one of its file.
  const widths = order === "auto" ? tables.map((t) => t[0]?.cells.length ?? 1) : null;
  const result: TerminalLine[] = [];
  const print = (a?: Row, b?: Row) => {
    const key = (a ?? b)!.key;
    const rest = (r: Row | undefined, side: number) => {
      const cells = r ? r.cells.filter((_, i) => i !== fields[side]).map((c) => c || empty) : [];
      return widths ? Array.from({ length: widths[side] - 1 }, (_, i) => cells[i] ?? empty) : cells;
    };
    const cells = layout ? layout.map(({ side, field }) => (side === -1 ? key : [a, b][side]?.cells[field] || empty)) : [key, ...rest(a, 0), ...rest(b, 1)];
    result.push(...lines([cells.join(glue)]));
  };
  const alone = [...f.all("a"), ...f.all("v")];
  const pairs = f.get("v") === undefined;
  const compare = (a: string, b: string) => (f.has("i", "ignore-case") ? byKey(a.toLowerCase(), b.toLowerCase()) : byKey(a, b));
  let [i, j] = [0, 0];
  if (f.has("header") && tables[0].length + tables[1].length > 0) {
    print(tables[0][0], tables[1][0]);
    [i, j] = [1, 1];
  }
  const complained = [false, false];
  let unsorted = false;
  const check = (side: 0 | 1, at: number, first: number) => {
    const rows = tables[side];
    if (f.has("nocheck-order") || complained[side] || at <= first || at >= rows.length || compare(rows[at - 1].key, rows[at].key) <= 0) return;
    complained[side] = unsorted = true;
    result.push(err(`join: ${f.operands[side]}:${at + 1}: is not sorted: ${rows[at].line}`));
  };
  const first = i;
  while (i < tables[0].length || j < tables[1].length) {
    const [a, b] = [tables[0][i], tables[1][j]];
    const d = !a ? 1 : !b ? -1 : compare(a.key, b.key);
    if (d < 0) {
      if (alone.includes("1")) print(a);
      check(0, ++i, first);
    } else if (d > 0) {
      if (alone.includes("2")) print(undefined, b);
      check(1, ++j, first);
    } else {
      const same = (side: number, at: number) => {
        let n = at;
        while (n < tables[side].length && compare(tables[side][n].key, a.key) === 0) n++;
        return n;
      };
      const [endI, endJ] = [same(0, i), same(1, j)];
      if (pairs) for (const x of tables[0].slice(i, endI)) for (const y of tables[1].slice(j, endJ)) print(x, y);
      [i, j] = [endI, endJ];
    }
  }
  if (unsorted) result.push(err("join: input is not in sorted order"));
  return result;
}, { before: false });

// ---- column --------------------------------------------------------------------------

const column = filter("column", "Line text up in columns", { bool: "tnexJLm", value: "csoNRnTWHOl", long: ["table", "json", "fillrows", "keep-empty-lines"], longValue: ["separator", "output-separator", "table-columns", "table-right", "table-name", "output-width", "table-hide", "table-order"] }, (f, fs, stdin) => {
  const { sources, problems } = readSources(fs, f.operands, stdin, (n, why) => `column: cannot open ${n}: ${why}`);
  const rows = sources.flatMap((s) => linesOf(s.content)).filter((l) => l.trim() !== "" || f.has("L", "keep-empty-lines"));
  const width = Number(f.get("c", "output-width") ?? fs.columns ?? 80);
  const names = f.get("N", "table-columns")?.split(",");

  if (f.has("t", "table", "J", "json")) {
    const separators = f.get("s", "separator");
    const limit = Number(f.get("l") ?? Infinity);
    const table = rows.map((l) => {
      // Blanks by default, several together; with -s every separator counts.
      const cells = separators === undefined ? l.trim().split(/[ \t]+/) : l.split(new RegExp(`[${unescape(separators).replace(/[\]\\^-]/g, "\\$&")}]`));
      return cells.length > limit ? [...cells.slice(0, limit - 1), cells.slice(limit - 1).join(separators?.[0] ?? " ")] : cells;
    });
    if (f.has("J", "json")) {
      if (!names) return [err("column: option --table-columns required for --json")];
      const items = table.map((cells) => names.map((n, i) => `         "${n.toLowerCase()}": ${cells[i] === undefined ? "null" : JSON.stringify(cells[i])}`).join(",\n"));
      return [...problems, ...lines([`{\n   "${f.get("n", "table-name") ?? "table"}": [`, `      ${items.map((x) => `{\n${x}\n      }`).join(",")}`, "   ]\n}"])];
    }
    if (names) table.unshift(names);
    const count = Math.max(0, ...table.map((r) => r.length));
    const position = (which: string) => (/^-?\d+$/.test(which) ? (Number(which) < 0 ? count + Number(which) : Number(which) - 1) : (names ?? []).indexOf(which));
    const listed = (...flags: string[]) => new Set((f.get(...flags) ?? "").split(",").filter(Boolean).map(position));
    const [right, hidden] = [listed("R", "table-right"), listed("H", "table-hide")];
    const shownColumns = Array.from({ length: count }, (_, i) => i).filter((i) => !hidden.has(i));
    const sizes = shownColumns.map((i) => Math.max(...table.map((r) => [...(r[i] ?? "")].length)));
    const glue = f.get("o", "output-separator") ?? "  ";
    return [...problems, ...lines(table.map((r) => shownColumns.map((i, k) => (right.has(i) ? (r[i] ?? "").padStart(sizes[k]) : k === shownColumns.length - 1 ? r[i] ?? "" : (r[i] ?? "").padEnd(sizes[k]))).join(glue)))];
  }

  const widest = Math.max(0, ...rows.map((r) => r.length));
  const step = (widest + 8) & ~7;
  if (step >= width) return [...problems, ...lines(rows)];
  const across = Math.max(1, Math.floor(width / step));
  const down = Math.ceil(rows.length / across);
  const grid = Array.from({ length: down }, (_, r) => (f.has("x", "fillrows") ? rows.slice(r * across, (r + 1) * across) : rows.filter((_, i) => i % down === r)));
  // Columns start at tab stops, as many tabs apart as it takes.
  return [...problems, ...lines(grid.map((r) => r.map((cell, i) => (i === r.length - 1 ? cell : cell + "\t".repeat(Math.ceil((step - cell.length) / 8)))).join("")))];
});

// ---- expand, unexpand, fold ------------------------------------------------------------

/** "4" or "4,10,20": where the tab after a column goes, or null when the list is wrong. */
const tabStops = (spec: string): ((column: number) => number) | null => {
  const stops = spec.split(/[ ,]+/).map(Number);
  if (stops.some((n, i) => !Number.isInteger(n) || n <= 0 || (i > 0 && n <= stops[i - 1]))) return null;
  return (column) => (stops.length === 1 ? (Math.floor(column / stops[0]) + 1) * stops[0] : stops.find((s) => s > column) ?? column + 1);
};
const badStops = (cmd: string, spec: string) => err(`${cmd}: ${/[^\d ,]/.test(spec) ? `tab size contains invalid character(s): ‘${spec.replace(/^[\d ,]*/, "")}’` : /(^|[ ,])0/.test(spec) ? "tab size cannot be 0" : "tab sizes must be ascending"}`);

const numbered = (args: string[], flag: string) => args.map((a) => a.replace(/^-(\d[\d,]*)$/, `-${flag}$1`));
/** Old forms like -4 mean -t 4. */
const withNumbers = (command: Command, flag: string): Command => ({
  ...command,
  readsKeyboard: (args) => command.readsKeyboard!(numbered(args, flag)),
  execute: (args, ...rest) => command.execute(numbered(args, flag), ...rest),
});

const expand = filter("expand", "Turn tabs into spaces", { bool: "i", value: "t", long: ["initial"], longValue: ["tabs"] }, (f, fs, stdin) => {
  const spec = f.get("t", "tabs") ?? "8";
  const next = tabStops(spec);
  if (!next) return [badStops("expand", spec)];
  return readSources(fs, f.operands, stdin, named("expand")).inOrder(({ content }) => {
    let column = 0;
    let started = false;
    let result = "";
    for (const c of content) {
      if (c === "\t" && !(started && f.has("i", "initial"))) {
        const to = next(column);
        result += " ".repeat(to - column);
        column = to;
        continue;
      }
      result += c;
      column = c === "\n" ? 0 : c === "\b" ? Math.max(0, column - 1) : column + 1;
      started = c === "\n" ? false : started || (c !== " " && c !== "\t");
    }
    return text(result);
  });
});

const unexpand = filter("unexpand", "Turn spaces into tabs", { bool: "a", value: "t", long: ["all", "first-only"], longValue: ["tabs"] }, (f, fs, stdin) => {
  const spec = f.get("t", "tabs") ?? "8";
  const next = tabStops(spec);
  if (!next) return [badStops("unexpand", spec)];
  const everywhere = f.has("a", "all", "t", "tabs") && !f.has("first-only");
  const convert = (line: string) => {
    let result = "";
    let column = 0;
    let blanks = "";
    let from = 0;
    let started = false;
    const flush = () => {
      if (blanks !== "") {
        let at = from;
        // One space alone before a stop stays a space.
        if (blanks.length > 1 || blanks === "\t") for (let to = next(at); to <= column && (to - at > 1 || at !== from || blanks[0] === "\t"); to = next(at)) {
          result += "\t";
          at = to;
        }
        result += " ".repeat(column - at);
      }
      blanks = "";
    };
    for (const c of line) {
      if ((c === " " || c === "\t") && (!started || everywhere)) {
        if (blanks === "") from = column;
        blanks += c;
        column = c === "\t" ? next(column) : column + 1;
        continue;
      }
      flush();
      started = true;
      result += c;
      column++;
    }
    flush();
    return result;
  };
  return readSources(fs, f.operands, stdin, named("unexpand")).inOrder(({ content }) => text(content.split("\n").map(convert).join("\n")));
});

const fold = filter("fold", "Cut long lines so that they fit in a width", { bool: "bs", value: "w", long: ["bytes", "spaces"], longValue: ["width"] }, (f, fs, stdin) => {
  const wanted = f.get("w", "width") ?? "80";
  if (!/^[1-9]\d*$/.test(wanted)) return [err(`fold: invalid number of columns: ‘${wanted}’${wanted === "0" ? ": Numerical result out of range" : ""}`)];
  const width = Number(wanted);
  const advance = (column: number, c: string) => (f.has("b", "bytes") ? column + byteLength(c) : c === "\t" ? (Math.floor(column / 8) + 1) * 8 : c === "\b" ? Math.max(0, column - 1) : column + 1);
  const measure = (s: string) => [...s].reduce(advance, 0);
  return readSources(fs, f.operands, stdin, named("fold")).inOrder(({ content }) =>
    text(content.split("\n").map((line) => {
      const rows: string[] = [];
      let row = "";
      let column = 0;
      for (const c of line) {
        while (advance(column, c) > width && row !== "") {
          // With -s the cut goes after the last blank, if there is one.
          const at = f.has("s", "spaces") ? Math.max(row.lastIndexOf(" "), row.lastIndexOf("\t")) + 1 : 0;
          rows.push(at > 0 ? row.slice(0, at) : row);
          row = at > 0 ? row.slice(at) : "";
          column = measure(row);
        }
        row += c;
        column = advance(column, c);
      }
      return [...rows, row].join("\n");
    }).join("\n"))
  );
});

// ---- fmt -------------------------------------------------------------------------------

interface Word {
  text: string;
  space: number;
  /** It starts with a bracket, ends with punctuation, ends a sentence. */
  paren: boolean;
  punct: boolean;
  period: boolean;
  final: boolean;
}

const square = (n: number) => n * n;
/** Where fmt breaks a paragraph: the cheapest lines, by the costs GNU fmt gives to short and uneven ones. */
const breakLines = (words: Word[], indent: number, max: number, goal: number): string[] => {
  const end = words.length;
  // The last word ends a sentence, whatever it is: fmt avoids leaving it alone.
  Object.assign(words[end - 1], { period: true, final: true });
  const cost = new Array<number>(end + 1).fill(0);
  const length = new Array<number>(end + 1).fill(0);
  const next = new Array<number>(end + 1).fill(end);
  for (let start = end - 1; start >= 0; start--) {
    let best = Infinity;
    let size = indent + words[start].text.length;
    let w = start;
    do {
      w++;
      let price = cost[w];
      if (w !== end) {
        price += square((goal - size) * 10);
        if (next[w] !== end) price += square((size - length[w]) * 10) / 2;
      }
      if (price < best) [best, next[start], length[start]] = [price, w, size];
      if (w === end) break;
      size += words[w - 1].space + words[w].text.length;
    } while (size < max);
    let base = square(70);
    const [before, earlier] = [words[start - 1], words[start - 2]];
    if (before?.period) base += before.final ? -square(50) : square(600);
    else if (before?.punct) base -= square(40);
    else if (before && earlier?.final) base += Math.trunc(square(200) / (before.text.length + 2));
    if (words[start].paren) base -= square(40);
    else if (words[start].final) base += Math.trunc(square(150) / (words[start].text.length + 2));
    cost[start] = best + base;
  }
  const rows: string[] = [];
  for (let at = 0; at < end; at = next[at]) {
    const row = words.slice(at, next[at]);
    rows.push(" ".repeat(indent) + row.map((w, i) => w.text + (i < row.length - 1 ? " ".repeat(w.space) : "")).join(""));
  }
  return rows;
};

const fmt = withNumbers(filter("fmt", "Fill the lines of each paragraph evenly", { bool: "us", value: "wgp", long: ["uniform-spacing", "split-only"], longValue: ["width", "goal", "prefix"] }, (f, fs, stdin) => {
  const wanted = f.get("w", "width") ?? "75";
  if (!/^\d+$/.test(wanted) || Number(wanted) > 2500) return [err(`fmt: invalid width: ‘${wanted}’${Number(wanted) > 2500 ? ": Numerical result out of range" : ""}`)];
  const width = Number(wanted);
  const goal = f.get("g", "goal") === undefined ? Math.floor((width * 187) / 200) : Number(f.get("g", "goal"));
  const uniform = f.has("u", "uniform-spacing");
  const prefix = f.get("p", "prefix") ?? "";
  const wordsOf = (line: string): Word[] =>
    [...line.matchAll(/(\S+)(\s*)/g)].map(([, word, blanks], i, all) => {
      const period = /[.?!][)\]'"]*$/.test(word);
      const last = i === all.length - 1;
      const final = period && (last || blanks.length > 1);
      return { text: word, paren: /^[(['`"]/.test(word), punct: /[!-/:-@[-`{-~]$/.test(word), period, final, space: last || uniform ? (final ? 2 : 1) : blanks.length };
    });
  return readSources(fs, f.operands, stdin, (n, why) => (why === "Is a directory" ? `fmt: read error: ${why}` : `fmt: cannot open '${n}' for reading: ${why}`)).inOrder(({ content }) => {
    const rows: string[] = [];
    let open: { indent: number; words: Word[] } | null = null;
    const close = () => {
      if (open) rows.push(...breakLines(open.words, prefix.length + open.indent, width, goal).map((l) => prefix + l.slice(prefix.length)));
      open = null;
    };
    for (const whole of linesOf(content)) {
      const line = whole.slice(prefix.length);
      if (!whole.startsWith(prefix) || line.trim() === "") {
        close();
        rows.push(whole.startsWith(prefix) ? prefix.trimEnd() : whole);
        continue;
      }
      const indent = line.replace(/\t/g, "        ").search(/\S/);
      if (!open || open.indent !== indent || f.has("s", "split-only")) {
        close();
        open = { indent, words: [] };
      }
      open.words.push(...wordsOf(line.trimStart()));
    }
    close();
    return lines(rows);
  });
}), "w");

export const columns: Record<string, Command> = { comm, join, column, expand: withNumbers(expand, "t"), unexpand: withNumbers(unexpand, "t"), fold: withNumbers(fold, "w"), fmt };
