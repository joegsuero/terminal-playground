/** Shell arithmetic: what goes inside $(( )), (( )) and `let`. */
import { ShellError } from "./process";

export interface ArithScope {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
}

const TOKEN = /\s*(\*\*|<<=|>>=|\+\+|--|&&|\|\||<<|>>|[-+*/%&|^]=|[<>=!]=|0[xX][0-9a-fA-F]+|\d+|\$?[A-Za-z_]\w*(?:\[[^\]]+\])?|\$\d|[-+*/%<>=!~&|^?:(),])/y;

/** Binary operators from loosest to tightest. */
const LEVELS: string[][] = [["||"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", ">", "<=", ">="], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]];

const ASSIGN = new Set(["=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>="]);

/** Evaluate an expression. An empty one is 0, as in bash. */
export const evaluate = (src: string, scope: ArithScope, depth = 0): number => {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  const trimmed = src.trimEnd();
  while (TOKEN.lastIndex < trimmed.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(trimmed);
    if (!m) throw new ShellError(`${src.trim()}: syntax error: invalid arithmetic operator (error token is "${trimmed.slice(at).trim()}")`);
    tokens.push(m[1]);
  }
  if (tokens.length === 0) return 0;

  let i = 0;
  const fail = (): never => {
    const rest = tokens.slice(i).join(" ");
    throw new ShellError(`${src.trim()}: syntax error: ${rest ? "invalid expression" : "operand expected"} (error token is "${rest || tokens[tokens.length - 1]}")`);
  };
  const isName = (t: string | undefined) => t !== undefined && /^\$?[A-Za-z_]/.test(t);

  const read = (name: string): number => {
    const value = (scope.get(name) ?? "").trim();
    if (value === "") return 0;
    if (/^-?\d+$/.test(value)) return parseInt(value, 10);
    // A variable may hold an expression, or the name of another variable.
    if (depth > 20) throw new ShellError(`${name}: expression recursion level exceeded`);
    return evaluate(value, scope, depth + 1);
  };
  const write = (name: string, n: number) => {
    scope.set(name, String(n));
    return n;
  };
  const apply = (op: string, a: number, b: number): number => {
    switch (op) {
      case "+": return a + b;
      case "-": return a - b;
      case "*": return a * b;
      case "/":
      case "%":
        if (b === 0) throw new ShellError(`${src.trim()}: division by 0 (error token is "${tokens[i - 1]}")`);
        return op === "/" ? Math.trunc(a / b) : a % b;
      case "==": return Number(a === b);
      case "!=": return Number(a !== b);
      case "<": return Number(a < b);
      case ">": return Number(a > b);
      case "<=": return Number(a <= b);
      case ">=": return Number(a >= b);
      case "&": return a & b;
      case "|": return a | b;
      case "^": return a ^ b;
      case "<<": return a << b;
      case ">>": return a >> b;
      case "&&": return Number(a !== 0 && b !== 0);
      default: return Number(a !== 0 || b !== 0);
    }
  };

  const primary = (): number => {
    const t = tokens[i++];
    if (t === undefined) return fail();
    if (t === "(") {
      const n = comma();
      if (tokens[i++] !== ")") fail();
      return n;
    }
    if (t === "-") return -primary();
    if (t === "+") return primary();
    if (t === "!") return Number(primary() === 0);
    if (t === "~") return ~primary();
    if (t === "++" || t === "--") {
      const name = tokens[i++];
      if (!isName(name)) fail();
      return write(name, read(name) + (t === "++" ? 1 : -1));
    }
    if (/^0[xX]/.test(t)) return parseInt(t, 16);
    if (/^0\d/.test(t)) {
      if (/[89]/.test(t)) throw new ShellError(`${t}: value too great for base (error token is "${t}")`);
      return parseInt(t, 8);
    }
    if (/^\d/.test(t)) return parseInt(t, 10);
    if (isName(t) || t.startsWith("$")) {
      const name = t.replace("$", "");
      if (tokens[i] === "++" || tokens[i] === "--") {
        const old = read(name);
        write(name, old + (tokens[i++] === "++" ? 1 : -1));
        return old;
      }
      return read(name);
    }
    i--;
    return fail();
  };
  const power = (): number => {
    const base = primary();
    if (tokens[i] !== "**") return base;
    i++;
    return base ** power();
  };
  const binary = (level: number): number => {
    if (level === LEVELS.length) return power();
    let left = binary(level + 1);
    while (LEVELS[level].includes(tokens[i])) {
      const op = tokens[i++];
      left = apply(op, left, binary(level + 1));
    }
    return left;
  };
  const assignment = (): number => {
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
    const yes = assignment();
    if (tokens[i++] !== ":") fail();
    const no = assignment();
    return test ? yes : no;
  };
  const comma = (): number => {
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
