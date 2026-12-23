/** The conditions of `test`, `[ ]` and `[[ ]]`. */
import { evaluate } from "./arith";
import { escapeGlob, globRegex } from "./glob";
import { ShellError } from "./process";
import { posixRegex } from "./regex";
import type { FileSystemItem } from "./vfs";

export interface Operand {
  text: string;
  /** The same text as a pattern: quoted characters escaped. Only [[ ]] uses it. */
  pattern?: string;
  /** The right side of =~, where quoted characters are only themselves. */
  regex?: string;
  /** A word the parser read as an operator, such as && inside [[ ]]. */
  operator?: boolean;
}

export interface ConditionScope {
  file(path: string): FileSystemItem | null;
  isLink(path: string): boolean;
  /** Whether both are names of one file. */
  same(a: string, b: string): boolean;
  /** Whether the user can read, write or run the file. */
  can(path: string, what: "r" | "w" | "x"): boolean;
  /** Whether the file is the user's, or their group's. */
  owns(file: FileSystemItem, group?: boolean): boolean;
  /** Whether a `set -o` option is on. */
  option(name: string): boolean;
  /** shopt -s nocasematch */
  ignoreCase?: boolean;
  get(name: string): string | undefined;
  set(name: string, value: string): void;
}

const UNARY = new Set(["-e", "-a", "-f", "-d", "-r", "-w", "-x", "-s", "-z", "-n", "-L", "-h", "-v", "-t", "-b", "-c", "-p", "-S", "-u", "-g", "-k", "-O", "-G", "-o"]);
const BINARY = new Set(["=", "==", "!=", "<", ">", "=~", "-eq", "-ne", "-lt", "-le", "-gt", "-ge", "-nt", "-ot", "-ef"]);

/**
 * Evaluate a condition. `double` is [[ ]]: patterns after ==, =~ and && || work
 * there and nowhere else.
 * @param traced is told each comparison that is made, for `set -x`.
 */
export const check = (operands: Operand[], scope: ConditionScope, double: boolean, traced?: (term: string) => void): boolean => {
  let i = 0;
  /** What comes after a false && or a true || is read, but not worked out. */
  let skipping = false;
  const term = (words: string[], value: () => boolean) => {
    if (skipping) return false;
    traced?.(words.map((w) => w || "''").join(" "));
    return value();
  };
  const peek = (n = 0) => operands[i + n]?.text;
  const isOp = (text: string) => peek() === text && (!double || !!operands[i].operator);

  const integer = (text: string): number => {
    if (double) return evaluate(text, scope);
    if (!/^\s*[-+]?\d+\s*$/.test(text)) throw new ShellError(`${text}: integer expression expected`, 2);
    return parseInt(text, 10);
  };

  const unary = (op: string, arg: string): boolean => {
    const f = scope.file(arg);
    switch (op) {
      case "-z": return arg === "";
      case "-n": return arg !== "";
      case "-v": return scope.get(arg) !== undefined;
      case "-t": return true;
      case "-o": return scope.option(arg);
      case "-e":
      case "-a": return f !== null;
      case "-f": return f?.type === "file" && !f.device;
      case "-b":
      case "-c":
      case "-p":
      case "-S": return f !== null && f.permissions[0] === (op === "-S" ? "s" : op[1]) && f.device !== undefined;
      case "-d": return f?.type === "directory";
      case "-s": return f !== null && f.size > 0;
      case "-u": return f !== null && /[sS]/.test(f.permissions[3]);
      case "-g": return f !== null && /[sS]/.test(f.permissions[6]);
      case "-k": return f !== null && /[tT]$/.test(f.permissions);
      case "-O": return f !== null && scope.owns(f);
      case "-G": return f !== null && scope.owns(f, true);
      case "-L":
      case "-h": return scope.isLink(arg);
      default: return f !== null && scope.can(arg, op[1] as "r" | "w" | "x");
    }
  };

  const binary = (left: string, op: string, right: Operand): boolean => {
    const r = right.text;
    switch (op) {
      case "=":
      case "==": return double ? globRegex(right.pattern ?? escapeGlob(r), scope.ignoreCase ? "i" : "").test(left) : left === r;
      case "!=": return double ? !globRegex(right.pattern ?? escapeGlob(r), scope.ignoreCase ? "i" : "").test(left) : left !== r;
      case "<": return left < r;
      case ">": return left > r;
      case "=~": {
        let m: RegExpMatchArray | null;
        try {
          m = left.match(posixRegex(right.regex ?? r, { extended: true, flags: scope.ignoreCase ? "i" : "" }));
        } catch {
          throw new ShellError(`syntax error in regular expression: ${r}`, 2);
        }
        m?.forEach((g, n) => scope.set(`BASH_REMATCH[${n}]`, g ?? ""));
        return m !== null;
      }
      case "-nt": return (scope.file(left)?.modified.getTime() ?? 0) > (scope.file(r)?.modified.getTime() ?? 0);
      case "-ot": return (scope.file(left)?.modified.getTime() ?? 0) < (scope.file(r)?.modified.getTime() ?? 0);
      case "-ef": return scope.same(left, r);
      default: {
        const [a, b] = [integer(left), integer(r)];
        return { "-eq": a === b, "-ne": a !== b, "-lt": a < b, "-le": a <= b, "-gt": a > b, "-ge": a >= b }[op]!;
      }
    }
  };

  const primary = (): boolean => {
    const t = peek();
    if (t === undefined) throw new ShellError(double ? "syntax error in conditional expression" : "argument expected", 2);
    // With three words the middle one decides: [ "$a" = "!" ] is a comparison.
    if (peek(1) !== undefined && BINARY.has(peek(1)!) && peek(2) !== undefined) {
      const [left, op, right] = [t, peek(1)!, operands[i + 2]];
      i += 3;
      return term([left, op, op === "=~" ? right.text : (right.pattern ?? right.text)], () => binary(left, op, right));
    }
    if (t === "!") {
      i++;
      return !primary();
    }
    if (isOp("(") && peek(1) !== undefined) {
      i++;
      const value = or();
      if (peek() !== ")") throw new ShellError("`)' expected", 2);
      i++;
      return value;
    }
    if (UNARY.has(t) && peek(1) !== undefined) {
      i += 2;
      const { text } = operands[i - 1];
      return term([t, text], () => unary(t, text));
    }
    if (peek(1) !== undefined && !isJoin(1)) {
      // `[ -f a b ]` or an unquoted variable with spaces in it.
      throw new ShellError(operands.length > 3 ? "too many arguments" : `${/^-/.test(t) ? t : peek(1)}: ${/^-/.test(t) ? "unary" : "binary"} operator expected`, 2);
    }
    i++;
    return term(["-n", t], () => t !== "");
  };
  /** The right side of && or ||, if the left one leaves it open. */
  const after = (value: boolean, open: boolean, side: () => boolean): boolean => {
    const before = skipping;
    skipping ||= double && !open;
    const next = side();
    skipping = before;
    return open ? next : value;
  };
  const isJoin = (n: number) => (double ? ["&&", "||", ")"] : ["-a", "-o", ")"]).includes(peek(n) ?? "");
  const and = (): boolean => {
    let value = primary();
    while (isOp(double ? "&&" : "-a")) {
      i++;
      value = after(value, value, primary);
    }
    return value;
  };
  const or = (): boolean => {
    let value = and();
    while (isOp(double ? "||" : "-o")) {
      i++;
      value = after(value, !value, and);
    }
    return value;
  };

  if (operands.length === 0) return false;
  const value = or();
  if (i < operands.length) throw new ShellError("too many arguments", 2);
  return value;
};
