/** The language of bc: reads a program line by line and works out each statement. */
import { add, compare, dec, Decimal, divide, isZero, mathOf, MathName, multiply, negate, power, remainder, rescale, squareRoot, toNumber } from "./decimal";

type Expr =
  | { t: "number"; text: string }
  | { t: "name"; name: string; index?: Expr }
  | { t: "call"; name: string; args: Expr[] }
  | { t: "neg" | "not" | "group"; of: Expr }
  | { t: "op"; op: string; a: Expr; b: Expr }
  | { t: "set"; op: string; to: Expr & { t: "name" }; value: Expr }
  | { t: "step"; by: 1 | -1; to: Expr & { t: "name" }; before: boolean };
type Statement =
  | { t: "expr"; of: Expr }
  | { t: "text"; text: string }
  | { t: "print"; items: (string | Expr)[] }
  | { t: "if"; test: Expr; then: Statement; else?: Statement }
  | { t: "loop"; start?: Expr; test?: Expr; step?: Expr; body: Statement }
  | { t: "block"; list: Statement[] }
  | { t: "return"; of?: Expr }
  | { t: "define"; name: string; params: string[]; autos: string[]; body: Statement[] }
  | { t: "break" | "continue" | "halt" };

export class SyntaxTrouble extends Error {}
class IllegalCharacter {
  constructor(readonly at: number) {}
}
/** The program is not over: a brace or a comment is still open. */
export class Unfinished extends Error {}
class RuntimeTrouble extends Error {}
class Leave {
  constructor(
    readonly how: "break" | "continue" | "return" | "halt",
    readonly value: Decimal = dec(0)
  ) {}
}

interface Token {
  kind: "number" | "name" | "string" | "op" | "line" | "end";
  text: string;
}
const WORDS = new Set(["define", "auto", "if", "else", "while", "for", "return", "break", "continue", "print", "halt", "quit"]);

const scan = (source: string): Token[] => {
  const tokens: Token[] = [];
  const pattern = /(\/\*[^]*?\*\/|#[^\n]*|[ \t\r]+|\\\n)|(\n)|([\dA-F]+\.?[\dA-F]*|\.[\dA-F]+)|([a-z][a-z0-9_]*)|"([^"]*)"|(\+\+|--|&&|\|\||[-+*/%^=!<>]=|[-+*/%^=!<>(){}[\],;.])/y;
  while (pattern.lastIndex < source.length) {
    const at = pattern.lastIndex;
    if (source.startsWith("/*", at) && !source.includes("*/", at + 2)) throw new Unfinished();
    const m = pattern.exec(source);
    if (!m) {
      if (source[at] === '"') throw new Unfinished();
      throw new IllegalCharacter(at);
    }
    if (m[1] !== undefined) continue;
    const kind = (["line", "number", "name", "string", "op"] as const)[m.slice(2).findIndex((g) => g !== undefined)];
    tokens.push({ kind, text: m.slice(2).find((g) => g !== undefined)! });
  }
  return [...tokens, { kind: "end", text: "" }];
};

const LEVELS: [ops: string[], right?: boolean][] = [[["||"]], [["&&"]], [["!"]], [["<", "<=", ">", ">=", "==", "!="]], [["=", "+=", "-=", "*=", "/=", "%=", "^="], true], [["+", "-"]], [["*", "/", "%"]], [["^"], true]];

class Parser {
  private i = 0;
  constructor(private readonly tokens: Token[]) {}

  private get token(): Token {
    return this.tokens[this.i];
  }
  private is(...texts: string[]): boolean {
    return (this.token.kind === "op" || (this.token.kind === "name" && WORDS.has(this.token.text))) && texts.includes(this.token.text);
  }
  private accept(...texts: string[]): boolean {
    if (!this.is(...texts)) return false;
    this.i++;
    return true;
  }
  private trouble(): never {
    if (this.token.kind === "end") throw new Unfinished();
    throw new SyntaxTrouble("syntax error");
  }
  private expect(text: string): void {
    if (!this.accept(text)) this.trouble();
  }
  private skipLines(): void {
    while (this.token.kind === "line") this.i++;
  }

  private get atBreak(): boolean {
    return this.token.kind === "line" || this.token.kind === "end";
  }

  /** The statements of one line, or null at the end of the text. */
  line(): Statement[] | null {
    if (this.i === this.tokens.length - 1) return null;
    const list = this.statements(() => this.atBreak);
    if (this.token.kind === "line") this.i++;
    return list;
  }

  private statements(over: () => boolean): Statement[] {
    const list: Statement[] = [];
    while (!over()) {
      if (this.accept(";")) continue;
      list.push(this.statement());
      if (!over() && !this.is(";") && this.token.kind !== "line") this.trouble();
    }
    return list;
  }

  private block(): Statement[] {
    const list: Statement[] = [];
    for (;;) {
      this.skipLines();
      if (this.accept("}")) return list;
      if (this.accept(";")) continue;
      list.push(this.statement());
      if (!this.is(";", "}") && this.token.kind !== "line") this.trouble();
    }
  }

  private statement(): Statement {
    const { kind, text } = this.token;
    if (kind === "string") {
      this.i++;
      return { t: "text", text };
    }
    if (this.accept("{")) return { t: "block", list: this.block() };
    if (this.accept("break")) return { t: "break" };
    if (this.accept("continue")) return { t: "continue" };
    if (this.accept("halt")) return { t: "halt" };
    // quit works as soon as it is read, before anything else in its line.
    if (this.accept("quit")) throw new Leave("halt");
    if (this.accept("print")) {
      const items: (string | Expr)[] = [];
      do {
        if (this.token.kind === "string") items.push(this.tokens[this.i++].text);
        else items.push(this.expr());
      } while (this.accept(","));
      return { t: "print", items };
    }
    if (this.accept("return")) return { t: "return", of: this.is(";", "}") || this.token.kind === "line" ? undefined : this.expr() };
    if (this.accept("if")) {
      this.expect("(");
      const test = this.expr();
      this.expect(")");
      this.skipLines();
      const then = this.statement();
      // "else" may come after a ; or on the next line.
      const back = this.i;
      while (this.token.kind === "line" || this.is(";")) this.i++;
      if (this.accept("else")) {
        this.skipLines();
        return { t: "if", test, then, else: this.statement() };
      }
      this.i = back;
      return { t: "if", test, then };
    }
    if (this.accept("while")) {
      this.expect("(");
      const test = this.expr();
      this.expect(")");
      this.skipLines();
      return { t: "loop", test, body: this.statement() };
    }
    if (this.accept("for")) {
      this.expect("(");
      const part = (end: string) => {
        const e = this.is(end) ? undefined : this.expr();
        this.expect(end);
        return e;
      };
      const [start, test, step] = [part(";"), part(";"), part(")")];
      this.skipLines();
      return { t: "loop", start, test, step, body: this.statement() };
    }
    if (this.accept("define")) return this.definition();
    if (this.is("auto", "else")) this.trouble();
    return { t: "expr", of: this.expr() };
  }

  private names(end: string): string[] {
    const names: string[] = [];
    while (!this.accept(end)) {
      if (this.token.kind !== "name") this.trouble();
      names.push(this.tokens[this.i++].text + (this.accept("[") ? (this.expect("]"), "[]") : ""));
      if (!this.is(end)) this.expect(",");
    }
    return names;
  }
  private definition(): Statement {
    if (this.accept("void")) this.skipLines();
    const name = this.tokens[this.i].kind === "name" ? this.tokens[this.i++].text : this.trouble();
    this.expect("(");
    const params = this.names(")");
    this.skipLines();
    this.expect("{");
    this.skipLines();
    let autos: string[] = [];
    if (this.accept("auto")) {
      const start = this.i;
      while (!this.atBreak && !this.is(";")) this.i++;
      const inner = new Parser([...this.tokens.slice(start, this.i), { kind: "op", text: ")" }, { kind: "end", text: "" }]);
      autos = inner.names(")");
    }
    return { t: "define", name, params, autos, body: this.block() };
  }

  private expr(level = 0): Expr {
    if (level === LEVELS.length) return this.unary();
    const [ops, right] = LEVELS[level];
    if (ops[0] === "!") return this.accept("!") ? { t: "not", of: this.expr(level) } : this.expr(level + 1);
    let left = this.expr(level + 1);
    while (this.is(...ops)) {
      const op = this.tokens[this.i++].text;
      if (ops[0] === "=") {
        if (left.t !== "name") throw new SyntaxTrouble("syntax error");
        return { t: "set", op, to: left, value: this.expr(level) };
      }
      left = { t: "op", op, a: left, b: this.expr(right ? level : level + 1) };
      if (right) break;
    }
    return left;
  }

  private unary(): Expr {
    if (this.accept("-")) return { t: "neg", of: this.unary() };
    if (this.is("++", "--")) {
      const by = this.tokens[this.i++].text === "++" ? 1 : -1;
      const to = this.primary();
      if (to.t !== "name") throw new SyntaxTrouble("syntax error");
      return { t: "step", by, to, before: true };
    }
    const of = this.primary();
    if (of.t === "name" && this.is("++", "--")) return { t: "step", by: this.tokens[this.i++].text === "++" ? 1 : -1, to: of, before: false };
    return of;
  }

  private primary(): Expr {
    const { kind, text } = this.token;
    if (this.accept("(")) {
      const of = this.expr();
      this.expect(")");
      return { t: "group", of };
    }
    if (this.accept(".")) return { t: "name", name: "last" };
    if (kind === "number") {
      this.i++;
      return { t: "number", text };
    }
    if (kind !== "name" || WORDS.has(text)) this.trouble();
    this.i++;
    if (this.accept("(")) {
      const args: Expr[] = [];
      while (!this.accept(")")) {
        args.push(this.expr());
        if (!this.is(")")) this.expect(",");
      }
      return { t: "call", name: text, args };
    }
    if (this.accept("[")) {
      if (this.accept("]")) return { t: "name", name: `${text}[]` };
      const index = this.expr();
      this.expect("]");
      return { t: "name", name: text, index };
    }
    return { t: "name", name: text };
  }
}

/** How many characters fit in a line before bc breaks a number with a backslash. */
const WIDTH = 69;
const MOST_STEPS = 3_000_000;

/** A calculator that remembers its variables from one line to the next. */
export class Bc {
  private variables = new Map<string, Decimal>();
  private arrays = new Map<string, Map<number, Decimal>>();
  private functions = new Map<string, Statement & { t: "define" }>();
  private last = dec(0);
  private scale = 0;
  private bases = { ibase: 10, obase: 10 };
  private steps = 0;
  private pending = "";
  private lineNumber = 1;
  /** Written since the last call of `feed`. */
  private output: { text: string; error?: boolean }[] = [];

  constructor(
    private readonly math: boolean,
    private readonly source = "(standard_in)"
  ) {
    if (math) this.scale = 20;
  }

  /** Give it a line, line break included. `over` when it was told to stop. */
  feed(line: string): { output: { text: string; error?: boolean }[]; over: boolean } {
    this.output = [];
    this.pending += line;
    let over = false;
    try {
      const parser = new Parser(scan(this.pending));
      const lines: Statement[][] = [];
      for (let list = parser.line(); list; list = parser.line()) lines.push(list);
      this.advance();
      this.steps = 0;
      for (const list of lines) this.runLine(list);
    } catch (e) {
      if (e instanceof Unfinished) return { output: [], over };
      const breaks = (this.pending.match(/\n/g) ?? []).length;
      if (e instanceof IllegalCharacter) {
        // It says so and goes on without the character.
        const message = { text: `${this.source} ${this.lineNumber + breaks - 1}: illegal character: ${this.pending[e.at]}\n`, error: true };
        this.pending = this.pending.slice(0, e.at) + this.pending.slice(e.at + 1);
        const rest = this.feed("");
        return { output: [message, ...rest.output], over: rest.over };
      }
      if (e instanceof SyntaxTrouble) {
        // An error found at the end of a line is counted in the next one.
        this.output.push({ text: `${this.source} ${this.lineNumber + breaks - 1 + Number(this.endsEarly())}: ${e.message}\n`, error: true });
        this.advance();
      } else if (e instanceof Leave) over = true;
      else throw e;
    }
    return { output: this.output, over };
  }
  private advance(): void {
    this.lineNumber += (this.pending.match(/\n/g) ?? []).length;
    this.pending = "";
  }
  /** Whether the line is right as far as it goes, and only something is missing. */
  private endsEarly(): boolean {
    try {
      new Parser(scan(this.pending.replace(/\n$/, ""))).line();
      return false;
    } catch (e) {
      return e instanceof Unfinished;
    }
  }

  private runLine(list: Statement[]): void {
    try {
      for (const s of list) this.run(s);
    } catch (e) {
      if (e instanceof RangeError) this.output.push({ text: "Runtime error (func=(main), adr=3): the function calls itself too many times\n", error: true });
      else if (e instanceof RuntimeTrouble) this.output.push({ text: `Runtime error (func=(main), adr=3): ${e.message}\n`, error: true });
      else if (e instanceof Leave && e.how !== "halt") this.output.push({ text: `${this.source} ${this.lineNumber - 1}: ${e.how === "break" ? "Break outside a for/while" : e.how === "continue" ? "Continue outside a for" : "Return outside of a function."}\n`, error: true });
      else throw e;
    }
  }
  private warn(text: string): void {
    this.output.push({ text: `Runtime warning (func=(main), adr=4): ${text}\n`, error: true });
  }
  private write(text: string): void {
    this.output.push({ text });
  }

  private run(s: Statement): void {
    if (++this.steps > MOST_STEPS) throw new RuntimeTrouble("the playground stops programs that go on for this long");
    switch (s.t) {
      case "expr": {
        const value = this.value(s.of);
        // An assignment says nothing, unless it is in parentheses.
        if (s.of.t !== "set") {
          this.last = value;
          this.write(`${this.show(value)}\n`);
        }
        return;
      }
      case "text": return this.write(s.text);
      case "print":
        for (const item of s.items) {
          if (typeof item === "string") this.write(item.replace(/\\(.)/g, (_, c) => ({ n: "\n", t: "\t", a: "\x07", b: "\b", f: "\f", r: "\r", q: '"', "\\": "\\" })[c as string] ?? ""));
          else {
            this.last = this.value(item);
            this.write(this.show(this.last));
          }
        }
        return;
      case "block":
        for (const inner of s.list) this.run(inner);
        return;
      case "if":
        if (!isZero(this.value(s.test))) this.run(s.then);
        else if (s.else) this.run(s.else);
        return;
      case "loop":
        if (s.start) this.value(s.start);
        while (!s.test || !isZero(this.value(s.test))) {
          try {
            this.run(s.body);
          } catch (e) {
            if (!(e instanceof Leave) || (e.how !== "break" && e.how !== "continue")) throw e;
            if (e.how === "break") return;
          }
          if (s.step) this.value(s.step);
        }
        return;
      case "define":
        this.functions.set(s.name, s);
        return;
      case "return": throw new Leave("return", s.of ? this.value(s.of) : dec(0));
      default: throw new Leave(s.t);
    }
  }

  private value(e: Expr): Decimal {
    if (++this.steps > MOST_STEPS) throw new RuntimeTrouble("the playground stops programs that go on for this long");
    switch (e.t) {
      case "number": return this.read(e.text);
      case "group": return this.value(e.of);
      case "neg": return negate(this.value(e.of));
      case "not": return dec(Number(isZero(this.value(e.of))));
      case "name": return this.load(e);
      case "set": {
        const right = this.value(e.value);
        const value = e.op === "=" ? right : this.operate(e.op[0], this.load(e.to), right);
        this.store(e.to, value);
        return value;
      }
      case "step": {
        const before = this.load(e.to);
        const after = add(before, dec(e.by));
        this.store(e.to, after);
        return e.before ? after : before;
      }
      case "op": {
        if (e.op === "&&" || e.op === "||") {
          const [a, b] = [!isZero(this.value(e.a)), !isZero(this.value(e.b))];
          return dec(Number(e.op === "&&" ? a && b : a || b));
        }
        return this.operate(e.op, this.value(e.a), this.value(e.b));
      }
      case "call": return this.call(e.name, e.args);
    }
  }

  private operate(op: string, a: Decimal, b: Decimal): Decimal {
    const order = () => compare(a, b);
    switch (op) {
      case "+": return add(a, b);
      case "-": return add(a, negate(b));
      case "*": return multiply(a, b, this.scale);
      case "/":
        if (isZero(b)) throw new RuntimeTrouble("Divide by zero");
        return divide(a, b, this.scale);
      case "%":
        if (isZero(b)) throw new RuntimeTrouble("Modulo by zero");
        return remainder(a, b, this.scale);
      case "^": {
        if (b.scale > 0 && b.digits % 10n ** BigInt(b.scale) !== 0n) this.warn("non-zero scale in exponent");
        const n = Number(rescale(b, 0).digits);
        if (n < 0 && isZero(a)) throw new RuntimeTrouble("Divide by zero");
        if (Math.abs(n) * Math.max(1, String(a.digits).length) > 200_000) throw new RuntimeTrouble("exponent too large in raise");
        return power(a, n, this.scale);
      }
      default: return dec(Number({ "<": order() < 0, "<=": order() <= 0, ">": order() > 0, ">=": order() >= 0, "==": order() === 0, "!=": order() !== 0 }[op]));
    }
  }

  private call(name: string, args: Expr[]): Decimal {
    const f = this.functions.get(name);
    if (f) {
      if (f.params.length !== args.length) throw new RuntimeTrouble("Parameter number mismatch");
      // The variables of a function hide the ones outside while it runs.
      const values = args.map((a, i) => (f.params[i].endsWith("[]") ? null : this.value(a)));
      const names = [...f.params, ...f.autos];
      const saved = names.map((n) => [n, this.variables.get(n), this.arrays.get(n)] as const);
      const copies = args.map((a, i) => (values[i] === null ? new Map(this.arrays.get((a as { name: string }).name)) : null));
      names.forEach((n, i) => (n.endsWith("[]") ? this.arrays.set(n, copies[i] ?? new Map()) : this.variables.set(n, values[i] ?? dec(0))));
      try {
        for (const s of f.body) this.run(s);
        return dec(0);
      } catch (e) {
        if (e instanceof Leave && e.how === "return") return e.value;
        throw e;
      } finally {
        for (const [n, value, list] of saved) {
          if (value) this.variables.set(n, value);
          else this.variables.delete(n);
          if (list) this.arrays.set(n, list);
          else this.arrays.delete(n);
        }
      }
    }
    const values = args.map((a) => this.value(a));
    const [x] = values;
    if (name === "sqrt" && x) {
      if (x.digits < 0n) throw new RuntimeTrouble("Square root of a negative number");
      return squareRoot(x, this.scale);
    }
    if (name === "scale" && x) return dec(x.scale);
    if (name === "length" && x) return dec(Math.max(String(x.digits < 0n ? -x.digits : x.digits).length, x.scale));
    if (this.math && /^[scalej]$/.test(name) && values.length === (name === "j" ? 2 : 1)) {
      // The logarithm of nothing, or of less: the lowest number it can write.
      if (name === "l" && x.digits <= 0n) return { digits: (1n - 10n ** BigInt(this.scale)) * 10n ** BigInt(this.scale), scale: this.scale };
      if (name === "l" && compare(x, dec(1)) === 0) return dec(0);
      if ((name === "s" || name === "a") && isZero(x)) return dec(0);
      return mathOf(name as MathName, values, this.scale);
    }
    throw new RuntimeTrouble(`Function ${name} not defined.`);
  }

  // ---- Variables ----

  private load(e: Expr & { t: "name" }): Decimal {
    if (e.index) return this.arrays.get(`${e.name}[]`)?.get(toNumber(rescale(this.value(e.index), 0))) ?? dec(0);
    if (e.name === "scale") return dec(this.scale);
    if (e.name === "last") return this.last;
    if (e.name === "ibase" || e.name === "obase") return dec(this.bases[e.name]);
    return this.variables.get(e.name) ?? dec(0);
  }
  private store(e: Expr & { t: "name" }, value: Decimal): void {
    const n = toNumber(rescale(value, 0));
    if (e.index) {
      const name = `${e.name}[]`;
      if (!this.arrays.has(name)) this.arrays.set(name, new Map());
      this.arrays.get(name)!.set(toNumber(rescale(this.value(e.index), 0)), value);
    } else if (e.name === "scale") {
      if (n < 0) this.warn("negative scale, set to 0");
      this.scale = Math.max(0, Math.min(1000, n));
    } else if (e.name === "ibase") {
      if (n < 2 || n > 16) this.warn(n < 2 ? "ibase too small, set to 2" : "ibase too large, set to 16");
      this.bases.ibase = Math.max(2, Math.min(16, n));
    } else if (e.name === "obase") {
      if (n < 2) this.warn("obase too small, set to 2");
      this.bases.obase = Math.max(2, Math.min(999, n));
    } else if (e.name === "last") this.last = value;
    else this.variables.set(e.name, value);
  }

  // ---- Reading and writing numbers ----

  private read(text: string): Decimal {
    const [whole, part = ""] = text.split(".");
    const base = this.bases.ibase;
    if (base === 10 && /^\d*$/.test(whole + part)) return { digits: BigInt(whole + part || "0"), scale: part.length };
    // In a number of several digits, one that is too big for the base counts as the biggest.
    const single = (whole + part).length === 1;
    const digit = (c: string) => (single ? parseInt(c, 16) : Math.min(parseInt(c, 16), base - 1));
    const all = [...(whole + part)].reduce((n, c) => n * BigInt(base) + BigInt(digit(c)), 0n);
    return divide(dec(all), dec(BigInt(base) ** BigInt(part.length)), part.length);
  }

  private show(value: Decimal): string {
    const text = this.bases.obase === 10 ? this.decimal(value) : this.inBase(value, this.bases.obase);
    if (text.length < WIDTH + 1) return text;
    return (text.match(new RegExp(`.{1,${WIDTH - 1}}`, "g")) ?? []).join("\\\n");
  }
  private decimal({ digits, scale }: Decimal): string {
    if (digits === 0n) return "0";
    const all = String(digits < 0n ? -digits : digits).padStart(scale, "0");
    return `${digits < 0n ? "-" : ""}${all.slice(0, all.length - scale)}${scale > 0 ? `.${all.slice(-scale)}` : ""}`;
  }
  private inBase({ digits, scale }: Decimal, base: number): string {
    if (digits === 0n) return "0";
    const one = 10n ** BigInt(scale);
    const all = digits < 0n ? -digits : digits;
    const width = String(base - 1).length;
    const digit = (n: number) => (base <= 16 ? "0123456789ABCDEF"[n] : ` ${String(n).padStart(width, "0")}`);
    let whole = "";
    for (let n = all / one; n > 0n; n /= BigInt(base)) whole = digit(Number(n % BigInt(base))) + whole;
    let part = "";
    let rest = all % one;
    // As many digits as it takes to tell apart what the decimal ones do.
    for (let reach = 1n; reach < one; reach *= BigInt(base)) {
      rest *= BigInt(base);
      part += digit(Number(rest / one));
      rest %= one;
    }
    return `${digits < 0n ? "-" : ""}${whole}${part ? `.${part}` : ""}`;
  }
}
