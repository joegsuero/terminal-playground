/** Taking a text apart or in another order: split, csplit, shuf, tsort, look. */
import { fromBytes, toBytes } from "@/lib/bytes";
import { unescape } from "@/lib/format";
import { posixRegex } from "@/lib/regex";
import type { Command, TerminalLine } from "@/types/types";
import { cannotOpen } from "./text";
import { err, filter, lines, linesOf, named, readSources, save } from "./util";

const hint = (cmd: string) => `Try '${cmd} --help' for more information.`;
/** The lines of a text, each with its line break. */
const wholeLines = (content: string): string[] => content.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** 100, 2K, 1MB: null when it is not a size. */
export const parseSize = (value: string): number | null => {
  const m = value.match(/^(\d+)(?:(b)|([kKMGTP])(iB|B)?)?$/);
  if (!m) return null;
  return Number(m[1]) * (m[2] ? 512 : m[3] ? (m[4] === "B" ? 1000 : 1024) ** ("KMGTP".indexOf(m[3].toUpperCase()) + 1) : 1);
};

// ---- split -----------------------------------------------------------------------------

const split = filter("split", "Cut a file into pieces", { bool: "dxe", value: "abClnt", long: ["verbose", "numeric-suffixes", "hex-suffixes", "elide-empty-files"], longValue: ["bytes", "lines", "number", "suffix-length", "additional-suffix", "line-bytes", "separator"] }, (f, fs, stdin) => {
  if (f.operands.length > 2) return [err(`split: extra operand ‘${f.operands[2]}’\n${hint("split")}`)];
  const [bytes, count, chunks, perLine] = [f.get("b", "bytes"), f.get("l", "lines"), f.get("n", "number"), f.get("C", "line-bytes")];
  if ([bytes, count, chunks, perLine].filter((x) => x !== undefined).length > 1) return [err(`split: cannot split in more than one way\n${hint("split")}`)];
  for (const [value, what] of [[bytes ?? perLine, "bytes"], [count, "lines"]] as const) {
    if (value !== undefined && !parseSize(value)) return [err(`split: invalid number of ${what}: ‘${value}’`)];
  }
  const byLines = chunks?.match(/^l\/([1-9]\d*)$/);
  if (chunks !== undefined && !byLines && !/^[1-9]\d*$/.test(chunks)) return [err(`split: invalid number of chunks: ‘${chunks}’`)];
  const { sources, problems } = readSources(fs, f.operands.slice(0, 1), stdin, cannotOpen("split"));
  if (problems.length > 0) return problems;
  const { content } = sources[0];

  const cut = (size: number, all = toBytes(content)) => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => fromBytes(all.slice(i * size, (i + 1) * size)));
  const rows = wholeLines(content);
  let pieces: string[] = [];
  if (bytes !== undefined) pieces = cut(parseSize(bytes)!);
  else if (perLine !== undefined) {
    const most = parseSize(perLine)!;
    for (const row of rows) {
      const last = pieces.length - 1;
      if (last >= 0 && toBytes(pieces[last] + row).length <= most) pieces[last] += row;
      else pieces.push(...cut(most, toBytes(row)));
    }
  } else if (chunks !== undefined) {
    const n = Number(byLines?.[1] ?? chunks);
    const all = toBytes(content);
    const size = Math.floor(all.length / n);
    const over = byLines ? 0 : all.length % n;
    const start = (i: number) => (i === n ? all.length : i * size + Math.min(i, over));
    if (!byLines) pieces = Array.from({ length: n }, (_, i) => fromBytes(all.slice(start(i), start(i + 1))));
    else {
      // A line goes to the piece its first byte falls in.
      pieces = Array.from({ length: n }, () => "");
      let at = 0;
      for (const row of rows) {
        pieces[Math.min(n - 1, size === 0 ? at : Math.floor(at / size))] += row;
        at += toBytes(row).length;
      }
    }
    if (f.has("e", "elide-empty-files")) pieces = pieces.filter(Boolean);
  } else {
    const n = parseSize(count ?? "1000")!;
    for (let i = 0; i < rows.length; i += n) pieces.push(rows.slice(i, i + n).join(""));
  }

  const digits = f.has("x", "hex-suffixes") ? "0123456789abcdef" : f.has("d", "numeric-suffixes") ? "0123456789" : "abcdefghijklmnopqrstuvwxyz";
  const base = digits.length;
  const from = f.given.map(([name, value]) => (name === "numeric-suffixes" || name === "hex-suffixes") && value !== true ? parseInt(value, digits.length) : 0).reduce((a, b) => a || b, 0);
  const fixed = Number(f.get("a", "suffix-length") ?? 0);
  const suffix = (n: number): string => {
    // Without -a the names get longer when they run out: xyz, then xzaaa.
    let width = fixed || 2;
    let lead = "";
    if (!fixed) for (; n >= base ** width - base ** (width - 1); width++) {
      n -= base ** width - base ** (width - 1);
      lead += digits[base - 1];
    }
    return lead + Array.from({ length: width }, (_, i) => digits[Math.floor(n / base ** (width - 1 - i)) % base]).join("");
  };
  const result: TerminalLine[] = [];
  for (const [i, piece] of pieces.entries()) {
    if (fixed && i + from >= base ** fixed) return [...result, err("split: output file suffixes exhausted")];
    const name = (f.operands[1] ?? "x") + suffix(i + from) + (f.get("additional-suffix") ?? "");
    if (f.has("verbose")) result.push(...lines([`creating file '${name}'`]));
    const problem = save(fs, name, piece);
    if (problem) return [...result, err(`split: ${name}: ${problem}`)];
  }
  return result;
});

// ---- csplit ------------------------------------------------------------------------------

const csplit = filter("csplit", "Cut a file at the lines that match", { bool: "skqz", value: "fnb", long: ["quiet", "silent", "keep-files", "elide-empty-files"], longValue: ["prefix", "digits", "suffix-format"] }, (f, fs, stdin) => {
  const [name, ...patterns] = f.operands;
  if (name === undefined || patterns.length === 0) return [err(`csplit: missing operand${name === undefined ? "" : ` after ‘${name}’`}\n${hint("csplit")}`)];
  const { sources, problems } = readSources(fs, [name], stdin, cannotOpen("csplit"));
  if (problems.length > 0) return problems;
  const rows = wholeLines(sources[0].content);
  const pieces: string[] = [];
  const written: string[] = [];
  const result: TerminalLine[] = [];
  let at = 0;
  const flush = (to: number, keep = true) => {
    if (keep && !(f.has("z", "elide-empty-files") && to <= at)) pieces.push(rows.slice(at, to).join(""));
    at = Math.max(at, to);
  };
  let failure = "";
  for (let i = 0; i < patterns.length && !failure; i++) {
    const m = patterns[i].match(/^(?:([/%])(.*)\1([-+]\d+)?|(\d+))$/s);
    if (!m) return [err(`csplit: ${/^[/%]/.test(patterns[i]) ? `${patterns[i]}: closing delimiter '${patterns[i][0]}' missing` : `‘${patterns[i]}’: invalid pattern`}`)];
    const again = patterns[i + 1]?.match(/^\{(\*|\d+)\}$/)?.[1];
    if (again !== undefined) i++;
    const times = again === undefined ? 1 : again === "*" ? Infinity : Number(again) + 1;
    for (let k = 0; k < times; k++) {
      if (m[4] !== undefined) {
        const line = Number(m[4]) * (k + 1);
        if (line > rows.length) {
          if (times !== Infinity) failure = `csplit: ‘${m[4]}’: line number out of range${k > 0 ? ` on repetition ${k}` : ""}`;
          break;
        }
        flush(line - 1);
        continue;
      }
      const regex = posixRegex(m[2]);
      // A match on the line it starts from is not a new piece.
      const found = rows.findIndex((l, n) => n >= at + (k > 0 || pieces.length > 0 ? 1 : 0) && regex.test(l.replace(/\n$/, "")));
      if (found < 0) {
        if (times !== Infinity) failure = `csplit: ‘${patterns[i - (again === undefined ? 0 : 1)]}’: match not found${k > 0 ? ` on repetition ${k}` : ""}`;
        break;
      }
      flush(found + Number(m[3] ?? 0), m[1] === "/");
    }
  }
  if (!failure || f.has("k", "keep-files") || at < rows.length) flush(rows.length);
  const digits = Number(f.get("n", "digits") ?? 2);
  const prefix = f.get("f", "prefix") ?? "xx";
  pieces.forEach((piece, i) => {
    const target = prefix + (f.get("b", "suffix-format")?.replace(/%0?(\d*)d/, (_, w) => String(i).padStart(Number(w), "0")) ?? String(i).padStart(digits, "0"));
    if (!f.has("s", "q", "quiet", "silent")) result.push(...lines([String(toBytes(piece).length)]));
    const problem = save(fs, target, piece);
    if (problem) result.push(err(`csplit: ${target}: ${problem}`));
    else written.push(target);
  });
  if (failure) {
    if (!f.has("k", "keep-files")) written.forEach((n) => fs.removeItem(n));
    result.push(err(failure));
  }
  return result;
}, { before: false });

// ---- shuf, tsort, look -------------------------------------------------------------------

const shuf = filter("shuf", "Put lines in a random order", { bool: "erz", value: "nio", long: ["echo", "repeat"], longValue: ["head-count", "input-range", "output"] }, (f, fs, stdin) => {
  const range = f.get("i", "input-range");
  const wanted = f.get("n", "head-count");
  if (wanted !== undefined && !/^\d+$/.test(wanted)) return [err(`shuf: invalid line count: ‘${wanted}’`)];
  let items: string[];
  if (range !== undefined) {
    const m = range.match(/^(\d+)-(\d+)$/);
    if (!m || Number(m[2]) < Number(m[1]) - 1) return [err(`shuf: invalid input range: ‘${range}’`)];
    if (f.operands.length > 0) return [err(`shuf: extra operand ‘${f.operands[0]}’\n${hint("shuf")}`)];
    items = Array.from({ length: Math.min(1_000_000, Number(m[2]) - Number(m[1]) + 1) }, (_, i) => String(Number(m[1]) + i));
  } else if (f.has("e", "echo")) items = [...f.operands];
  else {
    if (f.operands.length > 1) return [err(`shuf: extra operand ‘${f.operands[1]}’\n${hint("shuf")}`)];
    const { sources, problems } = readSources(fs, f.operands, stdin, named("shuf"));
    if (problems.length > 0) return problems;
    items = linesOf(sources[0].content);
  }
  const count = Number(wanted ?? (f.has("r", "repeat") ? 10_000 : items.length));
  let chosen: string[];
  if (f.has("r", "repeat")) {
    if (items.length === 0) return [err("shuf: no lines to repeat")];
    chosen = Array.from({ length: count }, () => items[Math.floor(Math.random() * items.length)]);
  } else {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    chosen = items.slice(0, count);
  }
  const target = f.get("o", "output");
  if (target === undefined) return lines(chosen);
  const problem = save(fs, target, chosen.map((l) => l + "\n").join(""));
  return problem ? [err(`shuf: ${target}: ${problem}`)] : [];
});

const tsort = filter("tsort", "Order things so that each comes before what depends on it", {}, (f, fs, stdin) => {
  const { sources, problems } = readSources(fs, f.operands, stdin, named("tsort"));
  if (problems.length > 0) return problems;
  const name = sources[0].name;
  const words = sources[0].content.split(/\s+/).filter(Boolean);
  if (words.length % 2 === 1) return [err(`tsort: ${name}: input contains an odd number of tokens`)];
  const after = new Map<string, string[]>();
  const waits = new Map<string, number>();
  for (let i = 0; i < words.length; i += 2) {
    const [a, b] = [words[i], words[i + 1]];
    for (const w of [a, b]) {
      if (after.has(w)) continue;
      after.set(w, []);
      waits.set(w, 0);
    }
    if (a === b) continue;
    after.get(a)!.unshift(b);
    waits.set(b, waits.get(b)! + 1);
  }
  const names = [...after.keys()].sort((a, b) => (a < b ? -1 : 1));
  const result: TerminalLine[] = [];
  const done = new Set<string>();
  const ready = names.filter((n) => waits.get(n) === 0);
  while (done.size < names.length) {
    for (let n = ready.shift(); n !== undefined; n = ready.shift()) {
      result.push(...lines([n]));
      done.add(n);
      for (const next of after.get(n)!) {
        waits.set(next, waits.get(next)! - 1);
        if (waits.get(next) === 0 && !done.has(next)) ready.push(next);
      }
    }
    if (done.size === names.length) break;
    // A loop: walk the names again and again, going back from one to what comes before it.
    const link = new Map<string, string>();
    let loop: string | undefined;
    let last: string | undefined;
    for (let i = 0; !last; i = (i + 1) % names.length) {
      const n = names[i];
      if (done.has(n)) continue;
      if (loop === undefined) loop = n;
      else if (after.get(n)!.includes(loop)) {
        if (link.has(n)) last = n;
        else {
          link.set(n, loop);
          loop = n;
        }
      }
    }
    const inside = [loop!];
    while (inside[inside.length - 1] !== last) inside.push(link.get(inside[inside.length - 1])!);
    result.push(err([`tsort: ${name}: input contains a loop:`, ...inside.map((n) => `tsort: ${n}`)].join("\n")));
    // Cut it there and go on.
    after.set(last!, after.get(last!)!.filter((x) => x !== loop));
    waits.set(loop!, waits.get(loop!)! - 1);
    if (waits.get(loop!) === 0) ready.push(loop!);
  }
  return result;
});

const look = filter("look", "Print the lines that start with a text", { bool: "adf", value: "t" }, (f, fs) => {
  const [start, file] = f.operands;
  if (start === undefined) return [err("Usage: look [options] <string> [<file>...]")];
  if (file === undefined) return [err("look: /usr/share/dict/words: No such file or directory")];
  const found = fs.readForRedirect(file);
  if ("error" in found) return [err(`look: ${file}: ${found.error}`)];
  const fold = (s: string) => (f.has("f") ? s.toLowerCase() : s);
  const rows = linesOf(found.content).filter((l) => fold(l).startsWith(fold(unescape(start))));
  fs.status = Number(rows.length === 0);
  return lines(rows);
}, { before: false });

export const pieces: Record<string, Command> = { split, csplit, shuf, tsort, look };
