/** Working with numbers and expressions: factor, expr, numfmt, yes. */
import { byLine } from "@/lib/collate";
import { Capture, FOREVER } from "@/lib/process";
import type { ProcessIO, Running } from "@/lib/process";
import { posixRegex } from "@/lib/regex";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command, TerminalLine } from "@/types/types";
import { err, filter, lines, linesOf, text } from "./util";

// ---- factor ------------------------------------------------------------------------------

const factors = (n: bigint): bigint[] => {
  const found: bigint[] = [];
  for (let d = 2n; d * d <= n; d += d === 2n ? 1n : 2n) while (n % d === 0n) {
    found.push(d);
    n /= d;
  }
  return n > 1n ? [...found, n] : found;
};
/** Above this, trying divisors one by one would hang the page. */
const MOST = 10n ** 13n;

const factor = filter("factor", "Split numbers into prime factors", {}, (f, _fs, stdin) =>
  (f.operands.length > 0 ? f.operands : (stdin ?? "").split(/\s+/).filter(Boolean)).flatMap((word) => {
    if (!/^\+?\d+$/.test(word)) return [err(`factor: ‘${word}’ is not a valid positive integer`)];
    const n = BigInt(word);
    if (n > MOST) return [err(`factor: ‘${word}’ is too large for the playground (up to ${MOST})`)];
    return lines([[`${n}:`, ...(n < 2n ? [] : factors(n))].join(" ")]);
  })
);

// ---- expr --------------------------------------------------------------------------------

class ExprError extends Error {}

const LEVELS = [["|"], ["&"], ["<", "<=", "=", "==", "!=", ">=", ">"], ["+", "-"], ["*", "/", "%"], [":"]];
const whole = (s: string) => /^-?\d+$/.test(s);
const nothing = (s: string) => s === "" || /^-?0+$/.test(s);

const matchStart = (value: string, pattern: string): string => {
  const m = value.match(new RegExp(`^(?:${posixRegex(pattern).source.replace(/^\^/, "")})`));
  const grouped = /\\\(/.test(pattern);
  return m ? (grouped ? m[1] ?? "" : String([...m[0]].length)) : grouped ? "" : "0";
};

const evaluate = (args: string[], order: (a: string, b: string) => number): string => {
  let i = 0;
  const next = () => {
    if (i >= args.length) throw new ExprError(`syntax error: missing argument after ‘${args[i - 1]}’`);
    return args[i++];
  };
  const operate = (op: string, a: string, b: string): string => {
    if (op === "|") return !nothing(a) ? a : nothing(b) ? (b === "" ? "0" : b) : b;
    if (op === "&") return nothing(a) || nothing(b) ? "0" : a;
    if (op === ":") return matchStart(a, b);
    if (LEVELS[2].includes(op)) {
      const d = whole(a) && whole(b) ? (BigInt(a) < BigInt(b) ? -1 : Number(BigInt(a) > BigInt(b))) : order(a, b);
      return String(Number({ "<": d < 0, "<=": d <= 0, "=": d === 0, "==": d === 0, "!=": d !== 0, ">=": d >= 0, ">": d > 0 }[op]));
    }
    if (!whole(a) || !whole(b)) throw new ExprError("non-integer argument");
    const [x, y] = [BigInt(a), BigInt(b)];
    if ((op === "/" || op === "%") && y === 0n) throw new ExprError("division by zero");
    return String(op === "+" ? x + y : op === "-" ? x - y : op === "*" ? x * y : op === "/" ? x / y : x % y);
  };
  const single = (): string => {
    const word = next();
    if (word === "(") {
      const value = level(0);
      if (args[i++] !== ")") throw new ExprError(`syntax error: expecting ')' ${i > args.length ? `after ‘${args[args.length - 1]}’` : `instead of ‘${args[i - 1]}’`}`);
      return value;
    }
    if (word === ")") throw new ExprError("syntax error: unexpected ')'");
    if (word === "+") return next();
    if (i >= args.length) return word;
    if (word === "length") return String([...single()].length);
    if (word === "match") return matchStart(single(), single());
    if (word === "index") {
      const [value, set] = [[...single()], single()];
      return String(value.findIndex((c) => set.includes(c)) + 1);
    }
    if (word === "substr") {
      const [value, from, size] = [single(), Number(single()), Number(single())];
      return from > 0 && size > 0 ? [...value].slice(from - 1, from - 1 + size).join("") : "";
    }
    return word;
  };
  const level = (n: number): string => {
    if (n === LEVELS.length) return single();
    let value = level(n + 1);
    while (LEVELS[n].includes(args[i])) value = operate(args[i++], value, level(n + 1));
    return value;
  };
  const value = level(0);
  if (i < args.length) throw new ExprError(`syntax error: unexpected argument ‘${args[i]}’`);
  return value;
};

const expr: Command = {
  name: "expr",
  description: "Work out an expression: numbers, comparisons, parts of a text",
  execute: (args, fs: ShellSession) => {
    fs.status = 2;
    if (args.length === 0) return [err("expr: missing operand\nTry 'expr --help' for more information.")];
    try {
      const value = evaluate(args[0] === "--" ? args.slice(1) : args, byLine(fs));
      fs.status = Number(nothing(value));
      return lines([value]);
    } catch (e) {
      if (e instanceof ExprError) return [err(`expr: ${e.message}`)];
      throw e;
    }
  },
};

// ---- numfmt ------------------------------------------------------------------------------

const UNITS = ["", "K", "M", "G", "T", "P", "E"];
const numfmt = filter("numfmt", "Write numbers like 1.5K or 2G, or read them", { bool: "z", value: "d", long: ["grouping"], longValue: ["to", "from", "field", "delimiter", "suffix", "padding", "round", "format", "header", "invalid"] }, (f, fs, stdin) => {
  const step = (kind: string | undefined) => (kind === "si" ? 1000 : kind === "iec" || kind === "iec-i" || kind === "auto" ? 1024 : 0);
  const [to, from] = [f.get("to"), f.get("from")];
  for (const [flag, kind] of [["to", to], ["from", from]]) if (kind !== undefined && kind !== "none" && !step(kind)) return [err(`numfmt: invalid argument ‘${kind}’ for ‘--${flag}’\nValid arguments are:\n${flag === "from" ? "  - ‘none’\n  - ‘auto’\n" : "  - ‘none’\n"}  - ‘si’\n  - ‘iec’\n  - ‘iec-i’\nTry 'numfmt --help' for more information.`)];
  const fields = f.get("field")?.split(",").map(Number) ?? [1];
  const delimiter = f.get("d", "delimiter");
  const problems: TerminalLine[] = [];
  const round = { up: (n: number) => (n < 0 ? -Math.ceil(-n) : Math.ceil(n)), down: Math.floor, "from-zero": (n: number) => (n < 0 ? -Math.ceil(-n) : Math.ceil(n)), "towards-zero": Math.trunc, nearest: Math.round }[f.get("round") ?? "from-zero"] ?? Math.ceil;
  const show = (word: string): string => {
    const m = word.match(/^(-?\d+(?:\.\d+)?)([KMGTPE]?)(i?)(.*)$/);
    if (!m || m[4] !== (word.endsWith(f.get("suffix") ?? "\0") ? f.get("suffix") : "")) {
      problems.push(err(m ? `numfmt: invalid suffix in input: ‘${word}’` : `numfmt: invalid number: ‘${word}’`));
      return word;
    }
    if (m[2] && !step(from)) {
      problems.push(err(`numfmt: rejecting suffix in input: ‘${word}’ (consider using --from)`));
      return word;
    }
    const value = Number(m[1]) * (from === "auto" && !m[3] ? 1000 : step(from) || 1) ** UNITS.indexOf(m[2]);
    const suffix = f.get("suffix") ?? "";
    if (!step(to)) return `${Number.isInteger(value) ? value : round(value)}${suffix}`;
    let [n, unit] = [value, 0];
    while (Math.abs(n) >= step(to) && unit < UNITS.length - 1) {
      n /= step(to);
      unit++;
    }
    // One decimal under 10, as in ls -h.
    const shown = unit > 0 && Math.abs(n) < 10 ? (round(n * 10) / 10).toFixed(1) : String(round(n));
    return shown + UNITS[unit] + (to === "iec-i" && unit > 0 ? "i" : "") + suffix;
  };
  const padding = Number(f.get("padding") ?? 0);
  const skip = f.given.some(([n]) => n === "header") ? Number(f.get("header") ?? 1) : 0;
  const rows = (f.operands.length > 0 ? f.operands : linesOf(stdin ?? "")).map((row, i) => {
    if (i < skip) return row;
    let k = 0;
    const change = (blanks: string, word: string) => {
      if (!fields.includes(++k)) return blanks + word;
      const value = show(word);
      const width = padding || (blanks.length > (k > 1 ? 1 : 0) ? blanks.length + word.length - (k > 1 ? 1 : 0) : 0);
      return (k > 1 && delimiter === undefined ? " " : "") + (width < 0 ? value.padEnd(-width) : value.padStart(width));
    };
    return delimiter === undefined ? row.replace(/(\s*)(\S+)/g, (_, blanks, word) => change(blanks, word)) : row.split(delimiter).map((word) => change("", word)).join(delimiter);
  });
  if (problems.length > 0) {
    fs.status = 2;
    return problems.slice(0, 1);
  }
  return lines(rows);
});

// ---- yes ---------------------------------------------------------------------------------

/** How many lines `yes` puts in a pipe: whoever reads it stops long before. */
const PIPED = 20_000;

const yes: Command = {
  name: "yes",
  description: "Repeat a word forever, to answer questions",
  execute: (args) => text(`${args.join(" ") || "y"}\n`.repeat(PIPED)),
  *run(args: string[], _session: ShellSession, io: ProcessIO): Running<number | void> {
    const word = args.join(" ") || "y";
    if (io.out instanceof Capture) {
      io.write(text(`${word}\n`.repeat(PIPED)));
      return;
    }
    for (let at = 0; at < FOREVER; at++) {
      io.write(text(`${word}\n`.repeat(20)));
      yield { wait: 50 };
    }
  },
};

export const numbers: Record<string, Command> = { factor, expr, numfmt, yes };
