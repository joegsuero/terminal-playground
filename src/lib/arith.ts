/** Shell arithmetic: what goes inside $(( )), (( )) and `let`. */
import { ShellError } from "./process";

export interface ArithScope {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
}

const TOKEN = /\s*(\*\*|<<=|>>=|\+\+|--|&&|\|\||<<|>>|[-+*/%&|^]=|[<>=!]=|\d+#[0-9a-zA-Z@_]+|0[xX][0-9a-fA-F]+|\d+|\$?[A-Za-z_]\w*(?:\[[^\]]+\])?|\$\d|[-+*/%<>=!~&|^?:(),])/y;

/** Binary operators from loosest to tightest. */
const LEVELS: string[][] = [["||"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", ">", "<=", ">="], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]];

const ASSIGN = new Set(["=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>="]);

/** Numbers have 64 bits, and go around at the ends. */
const wrap = (n: bigint) => BigInt.asIntN(64, n);

const digit = (c: string, base: number): number => {
  const all = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_";
  // Up to base 36 capitals are the same as small letters.
  return all.indexOf(base <= 36 ? c.toLowerCase() : c);
};

/** The value of an expression, for those who only want to compare or count. */
export const evaluate = (src: string, scope: ArithScope): number => Number(compute(src, scope));

/** Evaluate an expression. An empty one is 0, as in bash. */
export const compute = (src: string, scope: ArithScope, depth = 0): bigint => {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  const trimmed = src.trimEnd();
  while (TOKEN.lastIndex < trimmed.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(trimmed);
    if (!m) throw new ShellError(`${src.trim()}: syntax error: invalid arithmetic operator (error token is "${trimmed.slice(at).trim()}")`);
    tokens.push(m[1]);
  }
  if (tokens.length === 0) return 0n;

  let i = 0;
  /** In the part of an && or a ?: that is not used: it changes nothing. */
  let unused = 0;
  const fail = (): never => {
    const rest = tokens.slice(i).join(" ");
    throw new ShellError(`${src.trim()}: syntax error: ${rest ? "invalid expression" : "operand expected"} (error token is "${rest || tokens[tokens.length - 1]}")`);
  };
  const isName = (t: string | undefined) => t !== undefined && /^\$?[A-Za-z_]/.test(t);

  const read = (name: string): bigint => {
    const value = (scope.get(name) ?? "").trim();
    if (value === "") return 0n;
    if (/^-?(0|[1-9]\d*)$/.test(value)) return wrap(BigInt(value));
    // A variable may hold an expression, or the name of another variable.
    if (depth > 20) throw new ShellError(`${name}: expression recursion level exceeded`);
    return compute(value, scope, depth + 1);
  };
  const write = (name: string, n: bigint) => {
    if (unused === 0) scope.set(name, String(n));
    return n;
  };
  const truth = (test: boolean) => (test ? 1n : 0n);
  const apply = (op: string, a: bigint, b: bigint): bigint => {
    switch (op) {
      case "+": return wrap(a + b);
      case "-": return wrap(a - b);
      case "*": return wrap(a * b);
      case "/":
      case "%":
        if (b === 0n && unused > 0) return 0n;
        if (b === 0n) throw new ShellError(`${src.trim()}: division by 0 (error token is "${tokens[i - 1]}")`);
        return wrap(op === "/" ? a / b : a % b);
      case "==": return truth(a === b);
      case "!=": return truth(a !== b);
      case "<": return truth(a < b);
      case ">": return truth(a > b);
      case "<=": return truth(a <= b);
      case ">=": return truth(a >= b);
      case "&": return a & b;
      case "|": return a | b;
      case "^": return a ^ b;
      case "<<": return wrap(a << (b & 63n));
      default: return a >> (b & 63n);
    }
  };

  const primary = (): bigint => {
    const t = tokens[i++];
    if (t === undefined) return fail();
    if (t === "(") {
      const n = comma();
      if (tokens[i++] !== ")") fail();
      return n;
    }
    if (t === "-") return -primary();
    if (t === "+") return primary();
    if (t === "!") return truth(primary() === 0n);
    if (t === "~") return ~primary();
    if (t === "++" || t === "--") {
      const name = tokens[i++];
      if (!isName(name)) fail();
      return write(name, read(name) + (t === "++" ? 1n : -1n));
    }
    if (/^0[xX]/.test(t)) return wrap(BigInt(t));
    const based = t.match(/^(\d+)#(.+)$/);
    if (based) {
      const base = Number(based[1]);
      if (base < 2 || base > 64) throw new ShellError(`${t}: invalid arithmetic base (error token is "${t}")`);
      return wrap([...based[2]].reduce((n, c) => {
        const d = digit(c, base);
        if (d < 0 || d >= base) throw new ShellError(`${t}: value too great for base (error token is "${t}")`);
        return n * BigInt(base) + BigInt(d);
      }, 0n));
    }
    if (/^0\d/.test(t)) {
      if (/[89]/.test(t)) throw new ShellError(`${t}: value too great for base (error token is "${t}")`);
      return wrap(BigInt(`0o${t.slice(1)}`));
    }
    if (/^\d/.test(t)) return wrap(BigInt(t));
    if (isName(t) || t.startsWith("$")) {
      const name = t.replace("$", "");
      if (tokens[i] === "++" || tokens[i] === "--") {
        const old = read(name);
        write(name, old + (tokens[i++] === "++" ? 1n : -1n));
        return old;
      }
      return read(name);
    }
    i--;
    return fail();
  };
  const power = (): bigint => {
    const base = primary();
    if (tokens[i] !== "**") return base;
    i++;
    const exponent = power();
    if (exponent < 0n) throw new ShellError(`${src.trim()}: exponent less than 0 (error token is "${tokens[i - 1]}")`);
    return wrap(base ** (exponent > 4096n ? 4096n : exponent));
  };
  /** Read a part that only counts sometimes. */
  const maybe = (counts: boolean, part: () => bigint): bigint => {
    if (!counts) unused++;
    const n = part();
    if (!counts) unused--;
    return n;
  };
  const binary = (level: number): bigint => {
    if (level === LEVELS.length) return power();
    let left = binary(level + 1);
    while (LEVELS[level].includes(tokens[i])) {
      const op = tokens[i++];
      if (op === "&&" || op === "||") {
        const right = maybe((left !== 0n) === (op === "&&"), () => binary(level + 1));
        left = truth(op === "&&" ? left !== 0n && right !== 0n : left !== 0n || right !== 0n);
      } else left = apply(op, left, binary(level + 1));
    }
    return left;
  };
  const assignment = (): bigint => {
    if (isName(tokens[i]) && ASSIGN.has(tokens[i + 1])) {
      const name = tokens[i];
      const op = tokens[i + 1];
      i += 2;
      const value = assignment();
      return write(name, op === "=" ? value : apply(op.slice(0, -1), read(name), value));
    }
    const test = binary(0);
    if (tokens[i] !== "?") return test;
    i++;
    const yes = maybe(test !== 0n, assignment);
    if (tokens[i++] !== ":") fail();
    const no = maybe(test === 0n, assignment);
    return test !== 0n ? yes : no;
  };
  const comma = (): bigint => {
    let n = assignment();
    while (tokens[i] === ",") {
      i++;
      n = assignment();
    }
    return n;
  };

  const result = comma();
  if (i < tokens.length) fail();
  return result;
};
