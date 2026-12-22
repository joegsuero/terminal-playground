/** The language of jq: from a program to a tree. */
import { Json, literal } from "./json";

export type Pattern = { var: string } | { array: Pattern[] } | { object: { key: Node | string; bind?: string; value?: Pattern }[] };
export type Node =
  | { t: "dot" | "recurse" | "empty" }
  | { t: "literal"; value: Json }
  | { t: "string"; parts: (string | Node)[]; format?: string }
  | { t: "format"; name: string }
  | { t: "index"; of: Node; key: Node }
  | { t: "slice"; of: Node; from?: Node; to?: Node }
  | { t: "each"; of: Node }
  | { t: "neg" | "array"; of?: Node }
  | { t: "object"; entries: { key: Node; value: Node }[] }
  | { t: "pipe" | "comma" | "and" | "or" | "alt"; a: Node; b: Node }
  | { t: "op"; op: string; a: Node; b: Node }
  | { t: "assign"; op: string; a: Node; b: Node }
  | { t: "if"; test: Node; then: Node; else?: Node }
  | { t: "try"; body: Node; handler?: Node }
  | { t: "reduce"; source: Node; pattern: Pattern; start: Node; update: Node }
  | { t: "foreach"; source: Node; pattern: Pattern; start: Node; update: Node; extract?: Node }
  | { t: "def"; def: Definition; rest: Node }
  | { t: "as"; source: Node; patterns: Pattern[]; body: Node }
  | { t: "call"; name: string; args: Node[] }
  | { t: "var"; name: string }
  | { t: "label"; name: string; body: Node }
  | { t: "break"; name: string };

export interface Definition {
  name: string;
  params: string[];
  body: Node;
}

export class ProgramError extends Error {}

interface Token {
  kind: "field" | "ident" | "keyword" | "number" | "string" | "format" | "var" | "op" | "end";
  text: string;
  at: number;
  parts?: (string | Node)[];
}

const KEYWORDS = new Set(["if", "then", "elif", "else", "end", "as", "def", "reduce", "foreach", "try", "catch", "label", "import", "include", "and", "or"]);
const OPERATORS = ["?//=", "?//", "//=", "|=", "+=", "-=", "*=", "/=", "%=", "==", "!=", "<=", ">=", "//", "..", "and", "or", "|", ",", ".", "[", "]", "(", ")", "{", "}", ":", ";", "=", "<", ">", "+", "-", "*", "/", "%", "?"];

/** [operators, how they group], from the loosest. */
const LEVELS: [ops: string[], group: "left" | "right" | "none"][] = [
  [["//"], "right"],
  [["=", "|=", "+=", "-=", "*=", "/=", "%=", "//="], "none"],
  [["or"], "left"],
  [["and"], "left"],
  [["==", "!=", "<", "<=", ">", ">="], "none"],
  [["+", "-"], "left"],
  [["*", "/", "%"], "left"],
];

class Parser {
  private tokens: Token[] = [];
  private i = 0;

  constructor(private readonly source: string) {
    this.tokens = this.scan(0, false).tokens;
  }

  /** Tokens from `at` to the end, or to the ")" that closes an interpolation. */
  private scan(at: number, nested: boolean): { tokens: Token[]; end: number } {
    const src = this.source;
    const tokens: Token[] = [];
    let depth = 0;
    const add = (kind: Token["kind"], text: string, start: number, parts?: Token["parts"]) => tokens.push({ kind, text, at: start, parts });
    while (at < src.length) {
      const start = at;
      const rest = src.slice(at);
      const blank = rest.match(/^(\s+|#[^\n]*)/);
      if (blank) {
        at += blank[0].length;
        continue;
      }
      if (rest[0] === '"') {
        const { parts, end } = this.string(at + 1);
        add("string", '"', start, parts);
        at = end;
        continue;
      }
      const m =
        rest.match(/^(?<field>\.[a-zA-Z_]\w*)/) ?? rest.match(/^(?<number>(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/) ?? rest.match(/^@(?<format>[a-zA-Z0-9_]+)/) ??
        rest.match(/^\$(?<var>(?:[a-zA-Z_]\w*::)*[a-zA-Z_]\w*)/) ?? rest.match(/^(?<ident>(?:[a-zA-Z_]\w*::)*[a-zA-Z_]\w*)/);
      if (m) {
        const [kind, text] = Object.entries(m.groups!).find(([, v]) => v !== undefined)!;
        at += m[0].length;
        add(kind === "ident" && KEYWORDS.has(text) ? "keyword" : (kind as Token["kind"]), kind === "field" ? text.slice(1) : text, start);
        continue;
      }
      const op = OPERATORS.find((o) => rest.startsWith(o));
      if (!op) throw this.unexpected({ kind: "op", text: "\0", at: start });
      if ("([{".includes(op)) depth++;
      if (")]}".includes(op)) {
        if (depth === 0 && nested && op === ")") return { tokens: [...tokens, { kind: "end", text: "", at }], end: at + 1 };
        if (depth === 0) throw this.unexpected({ kind: "op", text: "\0", at: start }, tokens.length > 0 ? "end of file" : undefined);
        depth--;
      }
      add("op", op, start);
      at += op.length;
    }
    if (nested) throw this.unexpected({ kind: "end", text: "", at: src.length });
    add("end", "", src.length);
    return { tokens, end: at };
  }

  private string(at: number): { parts: (string | Node)[]; end: number } {
    const src = this.source;
    const parts: (string | Node)[] = [];
    let text = "";
    for (;;) {
      const c = src[at];
      if (c === undefined) throw this.unexpected({ kind: "end", text: "", at }, "QQSTRING_TEXT or QQSTRING_INTERP_START or QQSTRING_END");
      if (c === '"') return { parts: text === "" && parts.length > 0 ? parts : [...parts, text], end: at + 1 };
      if (c !== "\\") {
        text += c;
        at++;
        continue;
      }
      const next = src[at + 1];
      if (next === "(") {
        const outer = { tokens: this.tokens, i: this.i };
        const inner = this.scan(at + 2, true);
        this.tokens = inner.tokens;
        this.i = 0;
        const node = this.pipe();
        if (this.token.text !== "") throw this.unexpected(this.token);
        this.tokens = outer.tokens;
        this.i = outer.i;
        parts.push(text, node);
        text = "";
        at = inner.end;
      } else if (next === "u") {
        text += String.fromCharCode(parseInt(src.slice(at + 2, at + 6), 16));
        at += 6;
      } else {
        const value = ({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", "\\": "\\", "/": "/", '"': '"' } as Record<string, string>)[next];
        if (value === undefined) throw new ProgramError(`syntax error, unexpected INVALID_CHARACTER (Unix shell quoting issues?)`);
        text += value;
        at += 2;
      }
    }
  }

  private unexpected(token: Token, expecting?: string): ProgramError {
    const names: Record<Token["kind"], string> = { field: "FIELD", ident: "IDENT", keyword: token.text, number: "LITERAL", string: "QQSTRING_START", format: "FORMAT", var: "BINDING", op: `'${token.text}'`, end: "end of file" };
    const name = token.text === "\0" ? "INVALID_CHARACTER" : token.kind === "op" && token.text.length > 1 ? token.text : names[token.kind];
    return new ProgramError(`syntax error, unexpected ${name}${expecting ? `, expecting ${expecting}` : ""} (Unix shell quoting issues?)`);
  }

  private get token(): Token {
    return this.tokens[this.i];
  }
  private is(text: string): boolean {
    return (this.token.kind === "op" || this.token.kind === "keyword") && this.token.text === text;
  }
  private accept(text: string): boolean {
    if (!this.is(text)) return false;
    this.i++;
    return true;
  }
  private expect(text: string): void {
    if (!this.accept(text)) throw this.unexpected(this.token, text.length === 1 ? `'${text}'` : text);
  }
  private name(kind: "ident" | "var" | "field", what: string): string {
    if (this.token.kind !== kind) throw this.unexpected(this.token, what);
    return this.tokens[this.i++].text;
  }

  private get atEnd(): boolean {
    return this.token.kind === "end";
  }

  program(): Node {
    // Only definitions, or nothing at all, is the same as "."
    if (this.atEnd) return { t: "dot" };
    const node = this.pipe(true);
    if (!this.atEnd) throw this.unexpected(this.token, "end of file");
    return node;
  }

  private pipe(top = false): Node {
    if (this.is("def")) {
      const def = this.definition();
      return { t: "def", def, rest: top && this.atEnd ? { t: "dot" } : this.pipe(top) };
    }
    if (this.accept("label")) {
      const name = this.name("var", "BINDING");
      this.expect("|");
      return { t: "label", name, body: this.pipe() };
    }
    const start = this.i;
    // `TERM as $x | ...` takes everything that follows.
    const left = this.comma();
    if (this.is("as")) {
      this.i = start;
      const source = this.term();
      this.expect("as");
      const patterns = [this.pattern()];
      while (this.accept("?//")) patterns.push(this.pattern());
      this.expect("|");
      return { t: "as", source, patterns, body: this.pipe() };
    }
    return this.accept("|") ? { t: "pipe", a: left, b: this.pipe() } : left;
  }

  private comma(): Node {
    let left = this.level(0);
    while (this.accept(",")) left = { t: "comma", a: left, b: this.level(0) };
    return left;
  }

  private level(n: number): Node {
    if (n === LEVELS.length) return this.unary();
    const [ops, group] = LEVELS[n];
    let left = this.level(n + 1);
    while (ops.some((o) => this.is(o))) {
      const op = this.tokens[this.i++].text;
      const right = group === "right" ? this.level(n) : this.level(n + 1);
      left = op === "//" ? { t: "alt", a: left, b: right } : op === "and" || op === "or" ? { t: op, a: left, b: right } : { t: n === 1 ? "assign" : "op", op, a: left, b: right };
      if (group === "none" && ops.some((o) => this.is(o))) throw this.unexpected(this.token);
      if (group !== "left") break;
    }
    return left;
  }

  private unary(): Node {
    if (this.accept("-")) return { t: "neg", of: this.unary() };
    return this.term();
  }

  /** A term with what follows it: .a, [0], [], ?. */
  private term(): Node {
    let node = this.primary();
    for (;;) {
      if (this.token.kind === "field") node = { t: "index", of: node, key: { t: "literal", value: this.tokens[this.i++].text } };
      else if (this.is(".") && ["string"].includes(this.tokens[this.i + 1].kind)) {
        this.i++;
        node = { t: "index", of: node, key: this.quoted() };
      } else if (this.is(".") && this.tokens[this.i + 1].text === "[") this.i++;
      else if (this.is("[")) node = this.brackets(node);
      else if (this.accept("?")) node = { t: "try", body: node };
      else return node;
    }
  }

  private brackets(of: Node): Node {
    this.expect("[");
    if (this.accept("]")) return { t: "each", of };
    if (this.accept(":")) {
      const to = this.pipe();
      this.expect("]");
      return { t: "slice", of, to };
    }
    const key = this.pipe();
    if (this.accept(":")) {
      const to = this.is("]") ? undefined : this.pipe();
      this.expect("]");
      return { t: "slice", of, from: key, to };
    }
    this.expect("]");
    return { t: "index", of, key };
  }

  private quoted(format?: string): Node {
    return { t: "string", parts: this.tokens[this.i++].parts!, format };
  }

  private primary(): Node {
    const token = this.token;
    switch (token.kind) {
      case "number":
        this.i++;
        return { t: "literal", value: literal(token.text) };
      case "string":
        return this.quoted();
      case "format":
        this.i++;
        return this.token.kind === "string" ? this.quoted(token.text) : { t: "format", name: token.text };
      case "var":
        this.i++;
        if (token.text === "__loc__") return { t: "literal", value: new Map<string, Json>([["file", "<top-level>"], ["line", this.source.slice(0, token.at).split("\n").length]]) };
        return { t: "var", name: token.text };
      case "field":
        this.i++;
        return { t: "index", of: { t: "dot" }, key: { t: "literal", value: token.text } };
      case "ident": {
        this.i++;
        if (token.text === "break") return { t: "break", name: this.name("var", "BINDING") };
        const constant = { null: null, true: true, false: false }[token.text];
        if (constant !== undefined && !this.is("(")) return { t: "literal", value: constant };
        const args: Node[] = [];
        if (this.accept("(")) {
          do args.push(this.pipe());
          while (this.accept(";"));
          this.expect(")");
        }
        return { t: "call", name: token.text, args };
      }
      case "keyword":
        return this.statement();
      case "end":
        throw this.unexpected(token);
    }
    if (this.accept(".")) {
      if (this.token.kind === "string") return { t: "index", of: { t: "dot" }, key: this.quoted() };
      if (this.is("[")) return this.brackets({ t: "dot" });
      return { t: "dot" };
    }
    if (this.accept("..")) return { t: "recurse" };
    if (this.accept("(")) {
      const inner = this.pipe();
      this.expect(")");
      return inner;
    }
    if (this.accept("[")) {
      if (this.accept("]")) return { t: "array" };
      const of = this.pipe();
      this.expect("]");
      return { t: "array", of };
    }
    if (this.accept("{")) return this.object();
    throw this.unexpected(token);
  }

  private object(): Node {
    const entries: { key: Node; value: Node }[] = [];
    while (!this.is("}")) {
      const token = this.token;
      const text = (value: string): Node => ({ t: "literal", value });
      let key: Node;
      let value: Node | undefined;
      if (token.kind === "var") {
        this.i++;
        key = text(token.text);
        value = { t: "var", name: token.text };
      } else if (token.kind === "ident" || token.kind === "keyword" || token.kind === "number") {
        this.i++;
        key = token.kind === "number" ? { t: "literal", value: Number(token.text) } : text(token.text);
        value = { t: "index", of: { t: "dot" }, key };
      } else if (token.kind === "string") {
        key = this.quoted();
        value = { t: "index", of: { t: "dot" }, key };
      } else if (token.kind === "format") {
        this.i++;
        key = this.token.kind === "string" ? this.quoted(token.text) : { t: "format", name: token.text };
        value = { t: "index", of: { t: "dot" }, key };
      } else if (this.accept("(")) {
        key = this.pipe();
        this.expect(")");
      } else throw this.unexpected(token);
      if (this.accept(":")) {
        value = this.objectValue();
      } else if (value === undefined) this.expect(":");
      entries.push({ key, value: value! });
      if (!this.accept(",")) break;
    }
    this.expect("}");
    return { t: "object", entries };
  }

  /** Without parentheses a value of an object is a chain of terms: no commas. */
  private objectValue(): Node {
    const left = this.level(0);
    return this.accept("|") ? { t: "pipe", a: left, b: this.objectValue() } : left;
  }

  private statement(): Node {
    if (this.accept("if")) {
      const branch = (): Node => {
        const test = this.pipe();
        this.expect("then");
        const then = this.pipe();
        let other: Node | undefined;
        if (this.accept("elif")) return { t: "if", test, then, else: branch() };
        if (this.accept("else")) other = this.pipe();
        if (!this.accept("end")) throw this.unexpected(this.token);
        return { t: "if", test, then, else: other };
      };
      return branch();
    }
    if (this.accept("try")) {
      const body = this.postfixed();
      return { t: "try", body, handler: this.accept("catch") ? this.postfixed() : undefined };
    }
    if (this.is("reduce") || this.is("foreach")) {
      const kind = this.tokens[this.i++].text as "reduce" | "foreach";
      const source = this.term();
      this.expect("as");
      const pattern = this.pattern();
      this.expect("(");
      const parts = [this.pipe()];
      while (this.accept(";")) parts.push(this.pipe());
      this.expect(")");
      if (parts.length < 2 || parts.length > (kind === "reduce" ? 2 : 3)) throw this.unexpected(this.tokens[this.i - 1], "';'");
      const [start, update, extract] = parts;
      return kind === "reduce" ? { t: "reduce", source, pattern, start, update } : { t: "foreach", source, pattern, start, update, extract };
    }
    if (this.is("def")) {
      const def = this.definition();
      return { t: "def", def, rest: this.pipe() };
    }
    throw this.unexpected(this.token);
  }
  private postfixed(): Node {
    return this.is("-") ? this.unary() : this.term();
  }

  private definition(): Definition {
    this.expect("def");
    const token = this.tokens[this.i++];
    if (token.kind !== "ident" && token.kind !== "keyword") throw this.unexpected(token, "IDENT");
    const params: string[] = [];
    if (this.accept("(")) {
      do {
        const param = this.tokens[this.i++];
        if (param.kind !== "ident" && param.kind !== "var") throw this.unexpected(param);
        params.push((param.kind === "var" ? "$" : "") + param.text);
      } while (this.accept(";"));
      this.expect(")");
    }
    this.expect(":");
    const body = this.pipe();
    this.expect(";");
    return { name: token.text, params, body };
  }

  private pattern(): Pattern {
    if (this.token.kind === "var") return { var: this.tokens[this.i++].text };
    if (this.accept("[")) {
      const array: Pattern[] = [];
      do array.push(this.pattern());
      while (this.accept(","));
      this.expect("]");
      return { array };
    }
    if (this.accept("{")) {
      const object: { key: Node | string; bind?: string; value?: Pattern }[] = [];
      do {
        const token = this.token;
        let key: Node | string;
        let bind: string | undefined;
        if (token.kind === "var") {
          this.i++;
          key = bind = token.text;
        } else if (token.kind === "ident" || token.kind === "keyword") {
          this.i++;
          key = token.text;
        } else if (token.kind === "string") key = this.quoted();
        else {
          this.expect("(");
          key = this.pipe();
          this.expect(")");
        }
        const value = this.accept(":") ? this.pattern() : undefined;
        if (!bind && !value) this.expect(":");
        object.push({ key, bind, value });
      } while (this.accept(","));
      this.expect("}");
      return { object };
    }
    throw this.unexpected(this.token);
  }
}

export const parseProgram = (source: string): Node => new Parser(source).program();
/** Only definitions, as in the ones that come with jq. */
export const parseDefinitions = (source: string): Definition[] => {
  const list: Definition[] = [];
  for (let node = parseProgram(source); node.t === "def"; node = node.rest) list.push(node.def);
  return list;
};
