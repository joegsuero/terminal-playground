/** Bytes as text: base64, base32, xxd, od, hexdump, strings; and cmp, which compares them. */
import { BASES, decodeBase, encodeBase, fromBytes, fromHex, toBytes, toHex } from "@/lib/bytes";
import type { Command } from "@/types/types";
import { err, filter, linesOf, lines, named, out, readSources, save, text } from "./util";

const chunks = <T extends Uint8Array | string>(whole: T, size: number): T[] =>
  Array.from({ length: Math.ceil(whole.length / size) }, (_, i) => whole.slice(i * size, (i + 1) * size) as T);

// ---- base64, base32 ---------------------------------------------------------------

const base = (name: "base64" | "base32"): Command =>
  filter(name, `Encode or decode ${name}`, { bool: "di", value: "w", long: ["decode", "ignore-garbage"], longValue: ["wrap"] }, (f, fs, stdin) => {
    if (f.operands.length > 1) return [err(`${name}: extra operand ‘${f.operands[1]}’\nTry '${name} --help' for more information.`)];
    const wrap = f.get("w", "wrap") ?? "76";
    if (!/^\d+$/.test(wrap)) return [err(`${name}: invalid wrap size: ‘${wrap}’`)];
    const { sources, problems } = readSources(fs, f.operands, stdin, (n, why) => (why === "Is a directory" ? `${name}: read error: ${why}` : named(name)(n, why)));
    if (problems.length > 0) return problems;
    const [{ content }] = sources;
    if (f.has("d", "decode")) {
      const clean = f.has("i", "ignore-garbage") ? [...content].filter((c) => c === "=" || BASES[name].alphabet.includes(c)).join("") : content;
      const { bytes, valid } = decodeBase(BASES[name], clean);
      return [...text(fromBytes(bytes)), ...(valid ? [] : [err(`${name}: invalid input`)])];
    }
    const encoded = encodeBase(BASES[name], toBytes(content));
    return Number(wrap) === 0 ? text(encoded) : lines(chunks(encoded, Number(wrap)));
  });

// ---- xxd ----------------------------------------------------------------------------

const printable = (bytes: Uint8Array) => Array.from(bytes, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
const number = (value: string | undefined) => (value === undefined ? undefined : Number(/^[-+]?0[0-7]+$/.test(value) ? parseInt(value, 8) : value));

const undump = (content: string, plain: boolean): Uint8Array => {
  if (plain) return fromHex(content.replace(/\s/g, "").match(/^[0-9a-fA-F]*/)![0]);
  const all: number[] = [];
  for (const line of linesOf(content)) {
    const m = line.match(/^([0-9a-fA-F]+):\s?(.*)$/);
    if (!m) continue;
    // Two spaces end the bytes: what follows is only how they look.
    const at = parseInt(m[1], 16);
    fromHex((m[2].split(/ {2}/)[0].match(/^(?:[0-9a-fA-F]{2} ?)*/) ?? [""])[0].replace(/ /g, "")).forEach((b, i) => (all[at + i] = b));
  }
  return Uint8Array.from(all, (b) => b ?? 0);
};

const xxd = filter("xxd", "Show a file in hexadecimal, or turn hexadecimal into a file", { bool: "rpubi", value: "clsg", longValue: ["cols", "len", "seek", "groupsize"], long: ["revert", "plain", "postscript", "include", "bits"] }, (f, fs, stdin) => {
  const { sources, problems } = readSources(fs, f.operands.slice(0, 1), stdin, named("xxd"));
  if (problems.length > 0) {
    fs.status = 2;
    return problems;
  }
  const plain = f.has("p", "plain", "postscript");
  const write = (content: string) => {
    if (f.operands[1] === undefined) return text(content);
    const problem = save(fs, f.operands[1], content);
    return problem ? [err(`xxd: ${f.operands[1]}: ${problem}`)] : [];
  };
  if (f.has("r", "revert")) return write(fromBytes(undump(sources[0].content, plain)));

  const binary = f.has("b", "bits");
  const include = f.has("i", "include");
  const wanted = number(f.get("c", "cols"));
  const columns = wanted || (plain ? 30 : include ? 12 : binary ? 6 : 16);
  const group = number(f.get("g", "groupsize")) ?? (binary ? 1 : 2);
  const from = number(f.get("s", "seek")) ?? 0;
  const all = toBytes(sources[0].content);
  const start = from < 0 ? Math.max(0, all.length + from) : from;
  const bytes = all.slice(start, start + (number(f.get("l", "len")) ?? Infinity));
  const upper = (s: string) => (f.has("u") ? s.toUpperCase() : s);
  const rows = chunks(bytes, columns);
  if (plain) return write(rows.map((r) => upper(toHex(r)) + "\n").join(""));
  if (include) {
    const body = rows.map((r) => "  " + Array.from(r, (b) => `0x${upper(toHex([b]))}`).join(", ")).join(",\n") + "\n";
    if (f.operands.length === 0 || f.operands[0] === "-") return write(body);
    const id = f.operands[0].replace(/^(?=\d)/, "__").replace(/\W/g, "_");
    return write(`unsigned char ${id}[] = {\n${body}};\nunsigned int ${id}_len = ${bytes.length};\n`);
  }
  const cell = (b: number) => (binary ? b.toString(2).padStart(8, "0") : upper(toHex([b])));
  const line = (r: Uint8Array) => (group > 0 ? chunks(r, group) : [r]).map((g) => Array.from(g, cell).join("")).join(" ");
  const width = line(new Uint8Array(columns)).length;
  return write(rows.map((r, i) => `${(start + i * columns).toString(16).padStart(8, "0")}: ${line(r).padEnd(width)}  ${printable(r)}\n`).join(""));
});

// ---- od, hexdump --------------------------------------------------------------------

/** Rows of a dump: a row equal to the one before is only marked with "*". */
const dumped = (bytes: Uint8Array, columns: number, all: boolean, row: (r: Uint8Array, at: number) => string[]): string[] => {
  let previous = "";
  let repeated = false;
  return chunks(bytes, columns).flatMap((r, i) => {
    const key = r.join();
    const same = !all && i > 0 && r.length === columns && key === previous;
    previous = key;
    const mark = same && !repeated;
    repeated = same;
    return same ? (mark ? ["*"] : []) : row(r, i * columns);
  });
};

const NAMES = "nul soh stx etx eot enq ack bel bs ht nl vt ff cr so si dle dc1 dc2 dc3 dc4 nak syn etb can em sub esc fs gs rs us sp".split(" ");
const ESCAPED: Record<number, string> = { 0: "\\0", 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r" };

interface Shape {
  size: number;
  width: number;
  show: (value: number | bigint, byte: number) => string;
  /** z after the type: the text at the end of the row. */
  text?: boolean;
}
const WIDTHS: Record<string, Record<number, number>> = { x: { 1: 2, 2: 4, 4: 8, 8: 16 }, o: { 1: 3, 2: 6, 4: 11, 8: 22 }, d: { 1: 4, 2: 6, 4: 11, 8: 20 }, u: { 1: 3, 2: 5, 4: 10, 8: 20 } };

/** "x1z", "c", "d4"... Several may come together. null: not a type. */
const shapes = (spec: string): Shape[] | null => {
  const parts = spec.match(/^(?:[ac]z?|[doux](?:[1248CSIL])?z?)+$/) ? [...spec.matchAll(/([acdoux])([1248CSIL])?(z)?/g)] : null;
  return parts && parts.map(([, kind, sizeText, z]) => {
    if (kind === "a") return { size: 1, width: 3, text: !!z, show: (_, b) => (b & 0x7f) === 0x7f ? "del" : NAMES[b & 0x7f] ?? String.fromCharCode(b & 0x7f) };
    if (kind === "c") return { size: 1, width: 3, text: !!z, show: (_, b) => ESCAPED[b] ?? (b >= 32 && b < 127 ? String.fromCharCode(b) : b.toString(8).padStart(3, "0")) };
    const size = Number({ C: 1, S: 2, I: 4, L: 8 }[sizeText as "C"] ?? sizeText ?? 4);
    const width = WIDTHS[kind][size];
    return { size, width, text: !!z, show: (v) => (kind === "x" || kind === "o" ? v.toString(kind === "x" ? 16 : 8).padStart(width, "0") : (kind === "d" ? BigInt.asIntN(size * 8, BigInt(v)) : v).toString()) };
  });
};
const SHORT: Record<string, string> = { a: "a", b: "o1", c: "c", d: "u2", o: "o2", x: "x2", i: "dI", l: "dL", s: "d2" };

/** 100, 0x10, 2k: how od counts. */
const count = (value: string): number => {
  const m = value.match(/^(0x[0-9a-fA-F]+|\d+)([bkKmM]?)$/);
  return m ? number(m[1])! * { "": 1, b: 512, k: 1024, K: 1024, m: 1024 ** 2, M: 1024 ** 2 }[m[2] as "k"] : NaN;
};

const od = filter("od", "Show the bytes of a file in octal, hexadecimal or as characters", { bool: "abcdoxilsv", value: "ANjtw", long: ["output-duplicates"], longValue: ["address-radix", "read-bytes", "skip-bytes", "format", "width"] }, (f, fs, stdin) => {
  const radix = (f.get("A", "address-radix") ?? "o")[0];
  if (!"doxn".includes(radix)) return [err(`od: invalid output address radix '${radix}'; it must be one character from [doxn]`)];
  const list: Shape[] = [];
  for (const spec of f.given.flatMap(([name, value]) => (name === "t" || name === "format" ? [String(value)] : SHORT[name] ?? []))) {
    const found = shapes(spec);
    if (!found) return [err(`od: invalid character '${spec.replace(/^[acdouxz1248CSIL]*/, "")[0] ?? spec}' in type string ‘${spec}’`)];
    list.push(...found);
  }
  if (list.length === 0) list.push(...shapes("o2")!);
  const { sources, problems } = readSources(fs, f.operands, stdin, named("od"));
  const skip = count(f.get("j", "skip-bytes") ?? "0");
  const limit = f.get("N", "read-bytes");
  const columns = Number(f.get("w", "width") ?? 16);
  if (Number.isNaN(skip)) return [err(`od: invalid -j argument '${f.get("j", "skip-bytes")}'`)];
  if (limit !== undefined && Number.isNaN(count(limit))) return [err(`od: invalid -N argument '${limit}'`)];
  if (sources.length === 0) return problems;
  const whole = toBytes(sources.map((s) => s.content).join(""));
  if (skip > whole.length) return [...problems, err("od: cannot skip past end of combined input")];
  const bytes = whole.slice(skip, skip + (limit === undefined ? Infinity : count(limit)));

  const address = (n: number) => (radix === "n" ? "" : (n + skip).toString({ o: 8, d: 10, x: 16 }[radix as "o"]).padStart(radix === "x" ? 6 : 7, "0"));
  // Every type takes as much room as the widest, so that the columns line up.
  const block = Math.max(...list.map((s) => (s.width + 1) * (columns / s.size)));
  const rows = dumped(bytes, columns, f.has("v", "output-duplicates"), (r, at) =>
    list.map((s, k) => {
      const fields = columns / s.size;
      let room = block - s.width * fields;
      const full = new Uint8Array(columns);
      full.set(r);
      const view = new DataView(full.buffer);
      let row = "";
      for (let i = 0; i < fields; i++) {
        const after = Math.floor((block - s.width * fields) * (fields - 1 - i) / fields);
        const width = room - after + s.width;
        room = after;
        if (i * s.size >= r.length) row += s.text ? " ".repeat(width) : "";
        else {
          const value = s.size === 1 ? r[i] : s.size === 2 ? view.getUint16(i * 2, true) : s.size === 4 ? view.getUint32(i * 4, true) : view.getBigUint64(i * 8, true);
          row += s.show(value, r[i]).padStart(width);
        }
      }
      return (k === 0 ? address(at) : " ".repeat(address(at).length)) + row + (s.text ? `  >${printable(r)}<` : "");
    })
  );
  return [...problems, ...lines([...rows, ...(radix === "n" ? [] : [address(bytes.length)])])];
});

const hexdump = filter("hexdump", "Show the bytes of a file in hexadecimal", { bool: "Cvbcdox", value: "ns", long: ["canonical", "no-squeezing"], longValue: ["length", "skip"] }, (f, fs, stdin) => {
  const { sources, problems } = readSources(fs, f.operands, stdin, named("hexdump"));
  if (sources.length === 0) return [...problems, err("hexdump: all input file arguments failed")];
  const skip = count(f.get("s", "skip") ?? "0");
  const length = count(f.get("n", "length") ?? String(Number.MAX_SAFE_INTEGER));
  if (Number.isNaN(skip) || Number.isNaN(length)) return [err(`hexdump: failed to parse ${Number.isNaN(skip) ? "offset" : "length"}`)];
  const bytes = toBytes(sources.map((s) => s.content).join("")).slice(skip, skip + length);
  if (bytes.length === 0) return problems;
  const every = f.has("v", "no-squeezing");
  if (f.has("C", "canonical")) {
    const hex = (r: Uint8Array) => chunks(r, 8).map((h) => Array.from(h, (b) => toHex([b])).join(" ")).join("  ");
    const at = (n: number) => (n + skip).toString(16).padStart(8, "0");
    return [...problems, ...lines([...dumped(bytes, 16, every, (r, n) => [`${at(n)}  ${hex(r).padEnd(48)}  |${printable(r)}|`]), at(bytes.length)])];
  }
  const spec = f.has("b") ? { type: "o1", cell: 4 } : f.has("c") ? { type: "c", cell: 4 } : f.has("d") ? { type: "u2", cell: 8, zero: 5 } : f.has("o") ? { type: "o2", cell: 8 } : { type: "x2", cell: f.has("x") ? 8 : 5 };
  const shape = shapes(spec.type)![0];
  const at = (n: number) => (n + skip).toString(16).padStart(7, "0");
  const rows = dumped(bytes, 16, every, (r, n) => {
    const full = new Uint8Array(16);
    full.set(r);
    const view = new DataView(full.buffer);
    const cells = Array.from({ length: Math.ceil(r.length / shape.size) }, (_, i) => shape.show(shape.size === 1 ? r[i] : view.getUint16(i * 2, true), r[i]).padStart(spec.zero ?? 0, "0").padStart(spec.cell));
    return [(at(n) + cells.join("")).padEnd(7 + spec.cell * (16 / shape.size))];
  });
  return [...problems, ...lines([...rows, at(bytes.length)])];
});

// ---- strings ------------------------------------------------------------------------

const strings: Command = {
  ...filter("strings", "Print the readable text inside a file", { bool: "af", value: "nt", longValue: ["bytes", "radix"], long: ["all", "print-file-name"] }, (f, fs, stdin) => {
    const least = Number(f.get("n", "bytes") ?? 4);
    if (!(least >= 1)) return [err(`strings: invalid minimum string length ${f.get("n", "bytes")}`)];
    const radix = f.get("t", "radix");
    const { inOrder } = readSources(fs, f.operands, stdin, (n, why) => (why === "Is a directory" ? `strings: Warning: '${n}' is a directory` : `strings: '${n}': No such file`));
    return inOrder(({ name, content }) => {
      // One character per byte, so that positions are those of the file.
      const plain = Array.from(toBytes(content), (b) => String.fromCharCode(b)).join("");
      return lines([...plain.matchAll(new RegExp(`[\\t -~]{${least},}`, "g"))].map((m) => (f.has("f", "print-file-name") ? `${name}: ` : "") + (radix ? `${m.index!.toString({ o: 8, d: 10, x: 16 }[radix as "o"] ?? 10).padStart(7)} ` : "") + m[0]));
    });
  }),
};
const stringsShort: Command = { ...strings, execute: (args, ...rest) => strings.execute(args.map((a) => a.replace(/^-(\d+)$/, "-n$1")), ...rest) };

// ---- cmp ----------------------------------------------------------------------------

const cmp = filter("cmp", "Say where two files stop being the same", { bool: "bls", value: "ni", long: ["print-bytes", "verbose", "quiet", "silent"], longValue: ["bytes", "ignore-initial"] }, (f, fs, stdin) => {
  const [a, b = "-", ...skips] = f.operands;
  const trouble = (message: string) => {
    fs.status = 2;
    return [err(message)];
  };
  if (a === undefined) return trouble("cmp: missing operand after 'cmp'\ncmp: Try 'cmp --help' for more information.");
  const { sources, problems } = readSources(fs, [a, b], stdin, named("cmp"));
  if (problems.length > 0) {
    fs.status = 2;
    return problems.slice(0, 1);
  }
  const [skip1, skip2 = skip1] = (f.get("i", "ignore-initial") ?? skips.join(":") ?? "0").split(":").map((n) => count(n || "0"));
  const limit = f.get("n", "bytes") === undefined ? Infinity : count(f.get("n", "bytes")!);
  const [x, y] = [toBytes(sources[0].content).slice(skip1), toBytes(sources[1].content).slice(skip2)].map((s) => s.slice(0, limit));
  const quiet = f.has("s", "quiet", "silent");
  const every = f.has("l", "verbose");
  const shown = (n: number) => `${n.toString(8).padStart(3)}${f.has("b", "print-bytes") ? ` ${n < 32 ? `^${String.fromCharCode(n + 64)}` : n < 127 ? String.fromCharCode(n) : n === 127 ? "^?" : `M-${String.fromCharCode(n - 128)}`}` : ""}`;
  const common = Math.min(x.length, y.length);
  const width = String(Math.max(x.length, y.length)).length;
  const result = [];
  let line = 1;
  for (let i = 0; i < common; i++) {
    if (x[i] !== y[i]) {
      fs.status = 1;
      if (quiet) return [];
      if (!every) return [out(`${a} ${b} differ: byte ${i + 1}, line ${line}${f.has("b", "print-bytes") ? ` is ${shown(x[i])} ${shown(y[i])}` : ""}`)];
      result.push(`${String(i + 1).padStart(width)} ${shown(x[i]).padEnd(f.has("b", "print-bytes") ? 8 : 3)} ${shown(y[i])}`);
    }
    if (x[i] === 10) line++;
  }
  if (x.length === y.length) return lines(result);
  fs.status = 1;
  if (quiet) return [];
  const short = x.length < y.length ? a : b;
  const ended = x[common - 1] === 10 || common === 0 ? line - 1 : line;
  return [...lines(result), err(common === 0 ? `cmp: EOF on ${short} which is empty` : `cmp: EOF on ${short} after byte ${common}${every ? "" : `, ${x[common - 1] === 10 ? "" : "in "}line ${ended}`}`)];
}, { before: 1 });

// ---- dos2unix, unix2dos -------------------------------------------------------------

const ending = (name: string, to: "Unix" | "DOS", convert: (content: string) => string): Command =>
  filter(name, `Change line endings to those of ${to === "Unix" ? "Linux" : "Windows"}`, { bool: "kqof", value: "", long: ["keepdate", "quiet"] }, (f, fs, stdin) => {
    if (f.operands.length === 0) return text(convert(stdin ?? ""));
    const say = (message: string) => (f.has("q", "quiet") ? [] : [{ ...err(message), info: true }]);
    return readSources(fs, f.operands, stdin, named(name)).inOrder((s) => {
      const problem = save(fs, s.name, convert(s.content));
      return problem ? [err(`${name}: ${s.name}: ${problem}`)] : say(`${name}: converting file ${s.name} to ${to} format...`);
    });
  });

export const encoders: Record<string, Command> = {
  base64: base("base64"),
  base32: base("base32"),
  xxd,
  od,
  hexdump,
  hd: { ...hexdump, name: "hd", execute: (args, ...rest) => hexdump.execute(["-C", ...args], ...rest) },
  strings: stringsShort,
  cmp,
  dos2unix: ending("dos2unix", "Unix", (c) => c.replace(/\r\n/g, "\n")),
  unix2dos: ending("unix2dos", "DOS", (c) => c.replace(/\r?\n/g, "\r\n")),
};
