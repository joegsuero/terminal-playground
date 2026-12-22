/**
 * awk: patterns and actions over the fields of each line. Covers the language
 * people learn (print, printf, variables, arrays, if/for/while, the string
 * functions, BEGIN and END); user-defined functions and getline are left out.
 */
import { Command } from "@/types/types";
import { format, unescape } from "@/lib/format";
import { posixRegex } from "@/lib/regex";
import { CommandFs, err, linesOf, readSources, text } from "./util";

class AwkError extends Error {}
class Next {}
class Leave {
  constructor(readonly code: number) {}
}
class Loop {
  constructor(readonly kind: "break" | "continue") {}
}

type Value = string | number | undefined;
type Arrays = Record<string, Map<string, Value>>;

// ---- Words -------------------------------------------------------------------------

interface Token {
  t: "num" | "str" | "regex" | "name" | "func" | "op" | "newline" | "end";
  v: string;
}

const KEYWORDS = new Set(["BEGIN", "END", "print", "printf", "if", "else", "while", "for", "do", "in", "next", "exit", "break", "continue", "delete"]);
const FUNCTIONS = new Set(["length", "substr", "index", "split", "sub", "gsub", "match", "sprintf", "toupper", "tolower", "int", "sqrt", "sin", "cos", "atan2", "exp", "log", "rand", "srand", "systime", "system"]);
const OPERATORS = /^(\+\+|--|\+=|-=|\*=|\/=|%=|\^=|==|<=|>=|!=|!~|&&|\|\||>>|[-+*/%^<>=!~?:,;(){}[\]$|])/;

const scan = (src: string): Token[] => {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    let m: RegExpMatchArray | null;
    if ((m = rest.match(/^([ \t\r]+|\\\n|#[^\n]*)/))) {
      i += m[0].length;
      continue;
    }
    if (rest[0] === "\n") {
      tokens.push({ t: "newline", v: "\n" });
      i++;
      continue;
    }
    const last = tokens[tokens.length - 1];
    // A slash divides after a value and opens a regular expression elsewhere.
    const afterValue = last && (["num", "str", "name"].includes(last.t) ? !KEYWORDS.has(last.v) : last.t === "op" && [")", "]", "$"].includes(last.v));
    if (rest[0] === "/" && !afterValue) {
      m = rest.match(/^\/((?:\\.|\[(?:\\.|[^\]])*\]|[^/\n\\])*)\//);
      if (!m) throw new AwkError("unterminated regexp");
      tokens.push({ t: "regex", v: m[1].replace(/\\\//g, "/") });
    } else if ((m = rest.match(/^"((?:\\[^]|[^"\\])*)"/))) tokens.push({ t: "str", v: unescape(m[1]) });
    else if ((m = rest.match(/^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/))) tokens.push({ t: "num", v: m[0] });
    else if ((m = rest.match(/^[A-Za-z_]\w*/))) tokens.push({ t: FUNCTIONS.has(m[0]) ? "func" : "name", v: m[0] });
    else if ((m = rest.match(OPERATORS))) tokens.push({ t: "op", v: m[0] });
    else throw new AwkError(rest[0] === '"' ? "unterminated string" : `syntax error at or near ${rest[0]}`);
    i += m[0].length;
  }
  tokens.push({ t: "end", v: "end of program" });
  return tokens;
};

// ---- The program: a tree of closures ----------------------------------------------------

/** The state a program runs with. */
interface Machine {
  vars: Record<string, Value>;
  arrays: Arrays;
  fields: string[];
  getField(n: number): Value;
  setField(n: number, value: string): void;
  write(content: string, target?: { file: string; append: boolean }): void;
}

type Expr = ((m: Machine) => Value) & { assign?: (m: Machine, v: Value) => Value; regex?: RegExp };
type Action = (m: Machine) => void;

interface Rule {
  kind: "BEGIN" | "END" | "line";
  test?: Expr;
  /** The end of a from,to range. */
  until?: Expr;
  inside?: boolean;
  action?: Action;
}

/** Text that looks like a number compares as one: fields, and what came from outside. */
const NUMERIC = /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/;
const num = (v: Value): number => (typeof v === "number" ? v : parseFloat(String(v ?? "").match(/^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/)?.[0] ?? "0"));
const str = (v: Value, how = "%.6g"): string => (typeof v !== "number" ? v ?? "" : Number.isInteger(v) ? String(v) : format(how, () => String(v)));

/** A string that came from the input, which may be a number in disguise. */
class Input extends String {}
const isInput = (v: Value) => (v as unknown) instanceof Input;
const input = (s: string): Value => new Input(s) as unknown as string;
const plain = (v: Value): Value => (isInput(v) ? v.toString() : v);

const truth = (v: Value): boolean => {
  if (typeof v === "number") return v !== 0;
  const s = str(plain(v));
  return s !== "" && !(isInput(v) && NUMERIC.test(s) && num(s) === 0);
};

const compare = (a: Value, b: Value): number => {
  const looks = (v: Value) => v === undefined || typeof v === "number" || (isInput(v) && NUMERIC.test(v.toString()));
  if (looks(a) && looks(b)) return num(plain(a)) - num(plain(b));
  const [x, y] = [str(plain(a)), str(plain(b))];
  return x < y ? -1 : x > y ? 1 : 0;
};

const parse = (src: string): Rule[] => {
  const tokens = scan(src);
  let i = 0;
  const peek = (v: string) => tokens[i].v === v && tokens[i].t !== "str" && tokens[i].t !== "regex";
  const take = (v: string) => (peek(v) ? (i++, true) : false);
  const fail = (): never => {
    const { t, v } = tokens[i];
    throw new AwkError(`syntax error at ${t === "end" ? "the end of the program" : t === "newline" ? "the end of a line" : `or near ${v}`}`);
  };
  const expect = (v: string) => take(v) || fail();
  const newlines = () => {
    while (tokens[i].t === "newline") i++;
  };
  const ends = () => {
    while (tokens[i].t === "newline" || peek(";")) i++;
  };

  // ---- Expressions, loosest first. `plainGt` is false inside print, where > redirects.
  let plainGt = true;

  const regexOf = (e: Expr) => (m: Machine) => e.regex ?? posixRegex(str(plain(e(m))), { extended: true });

  const primary = (): Expr => {
    const tok = tokens[i++];
    if (tok.t === "num") {
      const n = Number(tok.v);
      return () => n;
    }
    if (tok.t === "str") return () => tok.v;
    if (tok.t === "regex") {
      const regex = posixRegex(tok.v, { extended: true });
      const test: Expr = (m) => Number(regex.test(str(plain(m.getField(0)))));
      test.regex = regex;
      return test;
    }
    if (tok.v === "$" && tok.t === "op") {
      const target = peek("++") || peek("--") ? unary() : primary();
      const field: Expr = (m) => m.getField(num(plain(target(m))));
      field.assign = (m, v) => {
        m.setField(num(plain(target(m))), str(plain(v)));
        return v;
      };
      return field;
    }
    if (tok.v === "(" && tok.t === "op") {
      const outer = plainGt;
      plainGt = true;
      const first = expression();
      const list = [first];
      while (take(",")) list.push(expression());
      expect(")");
      plainGt = outer;
      if (list.length > 1) {
        // (a, b) in array
        expect("in");
        const name = tokens[i++].v;
        return (m) => Number((m.arrays[name] ??= new Map()).has(list.map((e) => str(plain(e(m)))).join("\x1c")));
      }
      return (m) => first(m);
    }
    if (tok.t === "func") return call(tok.v);
    if (tok.t === "name" && !KEYWORDS.has(tok.v)) {
      const name = tok.v;
      if (take("[")) {
        const keys = [expression()];
        while (take(",")) keys.push(expression());
        expect("]");
        const key = (m: Machine) => keys.map((e) => str(plain(e(m)))).join("\x1c");
        const item: Expr = (m) => {
          const array = (m.arrays[name] ??= new Map());
          const k = key(m);
          // Looking at an item creates it, as in awk.
          if (!array.has(k)) array.set(k, undefined);
          return array.get(k);
        };
        item.assign = (m, v) => {
          (m.arrays[name] ??= new Map()).set(key(m), v);
          return v;
        };
        return item;
      }
      const variable: Expr = (m) => m.vars[name];
      variable.assign = (m, v) => {
        m.vars[name] = v;
        if (name === "NF") m.setField(-1, str(plain(v)));
        return v;
      };
      return variable;
    }
    i--;
    return fail();
  };

  const call = (name: string): Expr => {
    const args: Expr[] = [];
    const arrayNames: (string | undefined)[] = [];
    if (take("(")) {
      const outer = plainGt;
      plainGt = true;
      newlines();
      while (!peek(")")) {
        const next = tokens[i + 1];
        arrayNames.push(tokens[i].t === "name" && next.t === "op" && [",", ")"].includes(next.v) ? tokens[i].v : undefined);
        args.push(expression());
        newlines();
        if (!take(",")) break;
        newlines();
      }
      expect(")");
      plainGt = outer;
    } else if (name !== "length") fail();
    const s = (m: Machine, n: number) => str(plain(args[n]?.(m)));
    const n = (m: Machine, k: number) => num(plain(args[k]?.(m)));

    switch (name) {
      case "length":
        return (m) => (arrayNames[0] && m.arrays[arrayNames[0]] ? m.arrays[arrayNames[0]].size : (args.length > 0 ? s(m, 0) : str(plain(m.getField(0)))).length);
      case "substr":
        return (m) => {
          const from = Math.round(n(m, 1));
          const to = args[2] ? from + Math.round(n(m, 2)) : Infinity;
          return s(m, 0).slice(Math.max(0, from - 1), Math.max(0, to - 1));
        };
      case "index": return (m) => s(m, 0).indexOf(s(m, 1)) + 1;
      case "toupper": return (m) => s(m, 0).toUpperCase();
      case "tolower": return (m) => s(m, 0).toLowerCase();
      case "int": return (m) => Math.trunc(n(m, 0));
      case "sqrt": case "sin": case "cos": case "exp": case "log":
        return (m) => Math[name](n(m, 0));
      case "atan2": return (m) => Math.atan2(n(m, 0), n(m, 1));
      case "rand": return () => Math.random();
      case "srand": return () => 0;
      case "systime": return () => Math.floor(Date.now() / 1000);
      case "system": throw new AwkError("system() is not available in the playground");
      case "sprintf": return (m) => {
        const values = args.slice(1).map((e) => str(plain(e(m)), "%.17g"));
        return format(s(m, 0), () => values.shift());
      };
      case "match": return (m) => {
        const found = regexOf(args[1])(m).exec(s(m, 0));
        m.vars.RSTART = found ? found.index + 1 : 0;
        m.vars.RLENGTH = found ? found[0].length : -1;
        return m.vars.RSTART;
      };
      case "split": {
        const target = arrayNames[1] ?? fail();
        return (m) => {
          const whole = s(m, 0);
          const parts = whole === "" ? [] : splitFields(whole, args[2] ? args[2].regex ?? str(plain(args[2](m))) : str(plain(m.vars.FS)));
          m.arrays[target] = new Map(parts.map((p, k) => [String(k + 1), input(p)]));
          return parts.length;
        };
      }
      default: {
        // sub and gsub change a variable or field, $0 unless told otherwise.
        const target: Expr = args[2] ?? Object.assign((m: Machine) => m.getField(0), { assign: (m: Machine, v: Value) => (m.setField(0, str(v)), v) });
        if (!target.assign) fail();
        return (m) => {
          let count = 0;
          const regex = regexOf(args[0])(m);
          const template = s(m, 1);
          const before = str(plain(target(m)));
          const after = before.replace(new RegExp(regex.source, name === "gsub" ? "g" : ""), (whole) => {
            count++;
            return template.replace(/\\\\|\\&|&/g, (x) => (x === "&" ? whole : x.slice(1)));
          });
          if (count > 0) target.assign!(m, after);
          return count;
        };
      }
    }
  };

  const postfix = (): Expr => {
    const e = primary();
    const op = peek("++") ? 1 : peek("--") ? -1 : 0;
    if (!op || !e.assign) return e;
    i++;
    return (m) => {
      const old = num(plain(e(m)));
      e.assign!(m, old + op);
      return old;
    };
  };
  const power = (): Expr => {
    const base = postfix();
    if (!take("^")) return base;
    const exponent = unary();
    return (m) => num(plain(base(m))) ** num(plain(exponent(m)));
  };
  function unary(): Expr {
    if (take("!")) {
      const e = unary();
      return (m) => Number(!truth(e(m)));
    }
    if (take("-")) {
      const e = unary();
      return (m) => -num(plain(e(m)));
    }
    if (take("+")) {
      const e = unary();
      return (m) => num(plain(e(m)));
    }
    if (peek("++") || peek("--")) {
      const step = tokens[i++].v === "++" ? 1 : -1;
      const e = primary();
      if (!e.assign) fail();
      return (m) => e.assign!(m, num(plain(e(m))) + step);
    }
    return power();
  }
  const chain = (next: () => Expr, table: Record<string, (a: number, b: number) => number>) => (): Expr => {
    let left = next();
    while (tokens[i].t === "op" && Object.hasOwn(table, tokens[i].v)) {
      const apply = table[tokens[i++].v];
      const a = left;
      const b = next();
      left = (m) => apply(num(plain(a(m))), num(plain(b(m))));
    }
    return left;
  };
  const divide = (what: string, fn: (a: number, b: number) => number) => (a: number, b: number) => {
    if (b === 0) throw new AwkError(`division by zero${what}`);
    return fn(a, b);
  };
  const product = chain(unary, { "*": (a, b) => a * b, "/": divide("", (a, b) => a / b), "%": divide(" in %", (a, b) => a % b) });
  const sum = chain(product, { "+": (a, b) => a + b, "-": (a, b) => a - b });
  const concat = (): Expr => {
    let left = sum();
    // Two values side by side are glued together.
    const startsValue = () => {
      const { t, v } = tokens[i];
      return t === "num" || t === "str" || t === "func" || (t === "name" && !KEYWORDS.has(v)) || (t === "op" && ["$", "(", "!", "-", "+", "++", "--"].includes(v));
    };
    while (startsValue()) {
      const a = left;
      const b = sum();
      left = (m) => str(plain(a(m))) + str(plain(b(m)));
    }
    return left;
  };
  const COMPARE: Record<string, (d: number) => boolean> = { "<": (d) => d < 0, "<=": (d) => d <= 0, ">": (d) => d > 0, ">=": (d) => d >= 0, "==": (d) => d === 0, "!=": (d) => d !== 0 };
  const comparison = (): Expr => {
    const left = concat();
    const op = tokens[i].t === "op" ? tokens[i].v : "";
    if (!Object.hasOwn(COMPARE, op) || (op === ">" && !plainGt)) return left;
    i++;
    const right = concat();
    return (m) => Number(COMPARE[op](compare(left(m), right(m))));
  };
  const matching = (): Expr => {
    let left = comparison();
    while (peek("~") || peek("!~")) {
      const wanted = tokens[i++].v === "~";
      const a = left;
      const regex = regexOf(comparison());
      left = (m) => Number(regex(m).test(str(plain(a(m)))) === wanted);
    }
    return left;
  };
  const membership = (): Expr => {
    const left = matching();
    if (!take("in")) return left;
    const name = tokens[i++].v;
    return (m) => Number((m.arrays[name] ??= new Map()).has(str(plain(left(m)))));
  };
  const and = (): Expr => {
    let left = membership();
    while (take("&&")) {
      newlines();
      const a = left;
      const b = membership();
      left = (m) => Number(truth(a(m)) && truth(b(m)));
    }
    return left;
  };
  const or = (): Expr => {
    let left = and();
    while (take("||")) {
      newlines();
      const a = left;
      const b = and();
      left = (m) => Number(truth(a(m)) || truth(b(m)));
    }
    return left;
  };
  function expression(): Expr {
    const test = or();
    if (test.assign && tokens[i].t === "op" && /^([-+*/%^]?=)$/.test(tokens[i].v)) {
      const op = tokens[i++].v[0];
      const value = expression();
      if (op === "=") return (m) => test.assign!(m, value(m));
      return (m) => {
        const [a, b] = [num(plain(test(m))), num(plain(value(m)))];
        if ((op === "/" || op === "%") && b === 0) throw new AwkError(`division by zero in ${op}=`);
        return test.assign!(m, op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : op === "%" ? a % b : a ** b);
      };
    }
    if (!take("?")) return test;
    const yes = expression();
    expect(":");
    const no = expression();
    return (m) => (truth(test(m)) ? yes(m) : no(m));
  }

  // ---- Statements
  const block = (): Action => {
    const list: Action[] = [];
    expect("{");
    ends();
    while (!take("}")) {
      if (tokens[i].t === "end") fail();
      list.push(statement());
      ends();
    }
    return (m) => list.forEach((s) => s(m));
  };
  const body = (): Action => {
    newlines();
    return take(";") ? () => {} : statement();
  };
  const loop = (m: Machine, run: Action): boolean => {
    try {
      run(m);
    } catch (e) {
      if (!(e instanceof Loop)) throw e;
      return e.kind === "continue";
    }
    return true;
  };
  const whileLoop = (m: Machine, test: (() => boolean) | undefined, run: Action, step?: Action, first = false) => {
    let turns = 0;
    while (first || !test || test()) {
      first = false;
      if (++turns > 1_000_000) throw new AwkError("stopped: this loop does not seem to end");
      if (!loop(m, run)) return;
      step?.(m);
    }
  };

  const print = (kind: string): Action => {
    plainGt = false;
    // print (a, b) > "file": the parentheses belong to print.
    const list: Expr[] = [];
    if (peek("(")) {
      let depth = 0;
      let j = i;
      do {
        if (tokens[j].t === "op") depth += tokens[j].v === "(" ? 1 : tokens[j].v === ")" ? -1 : 0;
        j++;
      } while (depth > 0 && j < tokens.length);
      const after = tokens[j];
      if (["newline", "end"].includes(after.t) || [";", "}", ">", ">>", "|"].includes(after.v)) {
        i++;
        plainGt = true;
        list.push(expression());
        while (take(",")) list.push(expression());
        expect(")");
        plainGt = false;
      }
    }
    if (list.length === 0 && !["newline", "end"].includes(tokens[i].t) && !peek(";") && !peek("}") && !peek(">") && !peek(">>")) {
      list.push(expression());
      while (take(",")) {
        newlines();
        list.push(expression());
      }
    }
    if (peek("|")) throw new AwkError("print to a command is not available in the playground");
    const append = peek(">>");
    const target = take(">") || take(">>") ? concat() : undefined;
    plainGt = true;
    if (kind === "printf" && list.length === 0) throw new AwkError("printf: no format");
    return (m) => {
      const where = target && { file: str(plain(target(m))), append };
      if (kind === "printf") {
        const values = list.map((e) => str(plain(e(m)), "%.17g"));
        const template = values.shift()!;
        m.write(format(template, () => values.shift()), where);
      } else {
        const values = (list.length > 0 ? list : [(x: Machine) => x.getField(0)]).map((e) => str(plain(e(m)), str(plain(m.vars.OFMT))));
        m.write(values.join(str(plain(m.vars.OFS))) + str(plain(m.vars.ORS)), where);
      }
    };
  };

  function statement(): Action {
    if (peek("{")) return block();
    if (take("if")) {
      expect("(");
      const test = expression();
      expect(")");
      const yes = body();
      const mark = i;
      ends();
      if (!take("else")) {
        i = mark;
        return (m) => {
          if (truth(test(m))) yes(m);
        };
      }
      const no = body();
      return (m) => (truth(test(m)) ? yes(m) : no(m));
    }
    if (take("while")) {
      expect("(");
      const test = expression();
      expect(")");
      const run = body();
      return (m) => whileLoop(m, () => truth(test(m)), run);
    }
    if (take("do")) {
      const run = body();
      ends();
      expect("while");
      expect("(");
      const test = expression();
      expect(")");
      return (m) => whileLoop(m, () => truth(test(m)), run, undefined, true);
    }
    if (take("for")) {
      expect("(");
      if (tokens[i].t === "name" && tokens[i + 1].v === "in" && tokens[i + 3].v === ")") {
        const name = tokens[i].v;
        const array = tokens[i + 2].v;
        i += 4;
        const run = body();
        return (m) => {
          for (const key of [...(m.arrays[array] ?? new Map<string, Value>()).keys()]) {
            m.vars[name] = input(key);
            if (!loop(m, run)) return;
          }
        };
      }
      const init = peek(";") ? undefined : expression();
      expect(";");
      const test = peek(";") ? undefined : expression();
      expect(";");
      const step = peek(")") ? undefined : expression();
      expect(")");
      const run = body();
      return (m) => {
        init?.(m);
        whileLoop(m, test && (() => truth(test(m))), run, step);
      };
    }
    if (peek("print") || peek("printf")) return print(tokens[i++].v);
    if (take("next")) return () => {
      throw new Next();
    };
    if (take("exit")) {
      const code = ["newline", "end"].includes(tokens[i].t) || peek(";") || peek("}") ? undefined : expression();
      return (m) => {
        throw new Leave(code ? num(plain(code(m))) : 0);
      };
    }
    if (peek("break") || peek("continue")) {
      const kind = tokens[i++].v as "break" | "continue";
      return () => {
        throw new Loop(kind);
      };
    }
    if (take("delete")) {
      const name = tokens[i++].v;
      if (!take("[")) return (m) => void delete m.arrays[name];
      const key = expression();
      expect("]");
      return (m) => void m.arrays[name]?.delete(str(plain(key(m))));
    }
    const e = expression();
    return (m) => void e(m);
  }

  const rules: Rule[] = [];
  ends();
  while (tokens[i].t !== "end") {
    if (peek("BEGIN") || peek("END")) rules.push({ kind: tokens[i++].v as "BEGIN" | "END", action: block() });
    else {
      const rule: Rule = { kind: "line" };
      if (!peek("{")) {
        rule.test = expression();
        if (take(",")) {
          newlines();
          rule.until = expression();
        }
      }
      if (peek("{")) rule.action = block();
      rules.push(rule);
    }
    if (tokens[i].t !== "end" && tokens[i].t !== "newline" && !peek(";") && !peek("{") && tokens[i - 1].v !== "}") fail();
    ends();
  }
  return rules;
};

const splitFields = (line: string, separator: string | RegExp): string[] => {
  if (separator === " ") return line.trim() === "" ? [] : line.trim().split(/\s+/);
  if (line === "") return [];
  if (typeof separator === "string" && separator.length === 1) return separator === "\t" ? line.split("\t") : line.split(separator);
  if (separator === "") return [...line];
  return line.split(typeof separator === "string" ? posixRegex(separator, { extended: true }) : separator);
};

// ---- The command ---------------------------------------------------------------------

export const awk: Command = {
  name: "awk",
  description: "Work with the columns of a text",
  readsKeyboard: (args) => {
    const rest = args.filter((a, i) => !/^-[Fv]/.test(a) && !/^-[Fv]$/.test(args[i - 1] ?? ""));
    return rest.length === 1 && !/^\s*BEGIN\s*\{[^]*\}\s*$/.test(rest[0]);
  },
  execute: (args, fs: CommandFs, _history, stdin) => {
    const vars: Record<string, Value> = { FS: " ", OFS: " ", ORS: "\n", RS: "\n", OFMT: "%.6g", NR: 0, FNR: 0, NF: 0, FILENAME: "", RSTART: 0, RLENGTH: -1 };
    const operands: string[] = [];
    let program: string | undefined;
    const fail = (message: string) => {
      fs.status = 2;
      return [err(`awk: ${message}`)];
    };
    const assign = (pair: string) => {
      const eq = pair.indexOf("=");
      vars[pair.slice(0, eq)] = input(unescape(pair.slice(eq + 1)));
    };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (operands.length === 0 && program === undefined && /^-[Fvf]/.test(a)) {
        const value = a.slice(2) || (args[++i] ?? "");
        if (a[1] === "F") vars.FS = unescape(value);
        else if (a[1] === "v") {
          if (!/^\w+=/.test(value)) return fail(`invalid -v argument: ${value}`);
          assign(value);
        } else {
          const file = fs.readForRedirect(value);
          if ("error" in file) return fail(`can't open file ${value}: ${file.error}`);
          program = file.content;
        }
      } else if (program === undefined) program = a;
      else operands.push(a);
    }
    if (program === undefined) return fail("usage: awk [-F fs][-v var=value] 'program' [file ...]");

    let output = "";
    const files = new Map<string, string>();
    const machine: Machine = {
      vars,
      arrays: { ENVIRON: new Map(Object.entries(fs.envVars)) },
      fields: [],
      getField(n) {
        if (n < 0) throw new AwkError(`attempt to access field ${n}`);
        if (n === 0) return input(this.fields[0] ?? "");
        return this.fields[n] === undefined ? undefined : input(this.fields[n]);
      },
      setField(n, value) {
        if (n === 0) {
          this.fields = [value, ...splitFields(value, str(plain(vars.FS)))];
          vars.NF = this.fields.length - 1;
          return;
        }
        // n = -1: NF was changed.
        if (n > 0) {
          for (let k = this.fields.length; k < n; k++) this.fields[k] = "";
          this.fields[n] = value;
          vars.NF = this.fields.length - 1;
        } else {
          const count = Number(value);
          while (this.fields.length - 1 < count) this.fields.push("");
          this.fields.length = count + 1;
        }
        this.fields[0] = this.fields.slice(1).join(str(plain(vars.OFS)));
      },
      write(content, target) {
        if (!target) output += content;
        else {
          if (!files.has(target.file)) files.set(target.file, target.append ? fs.getFile(target.file)?.content ?? "" : "");
          files.set(target.file, files.get(target.file)! + content);
        }
      },
    };

    const problems: string[] = [];
    try {
      const rules = parse(program);
      const run = (kind: Rule["kind"]) => rules.filter((r) => r.kind === kind).forEach((r) => r.action?.(machine));
      const line = (rule: Rule) => {
        if (rule.inside === undefined || !rule.inside) {
          if (rule.test && !truth(rule.test(machine))) return;
          if (rule.until) rule.inside = true;
        }
        if (rule.until && truth(rule.until(machine))) rule.inside = false;
        if (rule.action) rule.action(machine);
        else machine.write(str(plain(machine.getField(0))) + str(plain(vars.ORS)));
      };
      let code = 0;
      try {
        run("BEGIN");
        if (rules.some((r) => r.kind !== "BEGIN")) {
          for (const operand of operands.some((o) => !/^\w+=/.test(o)) ? operands : [...operands, "-"]) {
            if (/^[A-Za-z_]\w*=/.test(operand)) {
              assign(operand);
              continue;
            }
            const { sources, problems: unread } = readSources(fs, [operand], stdin, (n, why) => `awk: can't open file ${n}: ${why}`);
            if (unread.length > 0) {
              problems.push(unread[0].content);
              fs.status = 2;
              continue;
            }
            vars.FILENAME = operand === "-" ? "" : operand;
            vars.FNR = 0;
            const { content } = sources[0];
            const rs = str(plain(vars.RS));
            const records = rs === "\n" ? linesOf(content) : rs === "" ? content.trim().split(/\n\n+/) : content.replace(/\n$/, "").split(rs);
            for (const record of records) {
              vars.NR = num(vars.NR) + 1;
              vars.FNR = num(vars.FNR) + 1;
              machine.setField(0, record);
              try {
                rules.filter((r) => r.kind === "line").forEach(line);
              } catch (e) {
                if (!(e instanceof Next)) throw e;
              }
            }
          }
        }
      } catch (e) {
        if (!(e instanceof Leave)) throw e;
        code = e.code;
      }
      try {
        run("END");
      } catch (e) {
        if (!(e instanceof Leave)) throw e;
        code = e.code || code;
      }
      if (code !== 0) fs.status = code & 255;
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      problems.push(`awk: ${e.message}`);
      fs.status = 2;
    }
    for (const [file, content] of files) {
      const problem = fs.openForWrite(file, false);
      if (problem) problems.push(`awk: can't redirect to ${file}: ${problem}`);
      else fs.createFile(file, content);
    }
    return [...problems.map((p) => err(p)), ...text(output)];
  },
};
