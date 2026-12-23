/**
 * The shell grammar: turns source text into a tree the interpreter can run.
 *
 * It covers the bash people learn with: quoting, expansions, redirections,
 * here-documents, pipelines, lists, if/for/while/until/case, functions,
 * groups, subshells and [[ ]]. Nothing is expanded here; words keep their
 * parts so the interpreter can do it at the right moment.
 *
 * Input that stops halfway (an open quote, `for` without `done`) raises
 * `Incomplete`, which is what lets the prompt ask for another line.
 */

// ---- Tree -------------------------------------------------------------------

export type Part =
  /** Plain text. `quoted` text is never split nor matched against file names. */
  | { t: "text"; v: string; quoted: boolean }
  /** $NAME, ${NAME...}: `expr` is what is between the braces. */
  | { t: "param"; expr: string; quoted: boolean }
  /** $(...) and `...` */
  | { t: "command"; src: string; quoted: boolean }
  /** $((...)) */
  | { t: "arith"; src: string; quoted: boolean }
  /** <(...) and >(...): a file name that gives what the command prints, or takes what it reads. */
  | { t: "process"; src: string; into: boolean; quoted: boolean };

export interface Word {
  /** `local a=$b`: a value given to a declaration is not split into words. */
  assigns?: boolean;
  parts: Part[];
  /** The word as it was typed, quotes included. */
  raw: string;
}

export interface Redirection {
  /** Descriptor it changes; "both" is stdout and stderr (&>). */
  fd: number | "both";
  /** {name}> file: the shell picks the number and leaves it in this variable. */
  variable?: string;
  op: "<" | ">" | ">>" | ">|" | "<>" | "dup" | "heredoc" | "herestring";
  /** File name, or the descriptor number for "dup", or the here-document text. */
  target: Word;
  /** The word that ends a here-document. */
  end?: string;
}

export interface Assignment {
  name: string;
  /** name[index]=value */
  index?: Word;
  append: boolean;
  /** A list for name=(a b c). */
  value: Word | Word[];
}

export type Node = { line: number; redirections: Redirection[] } & (
  /** `declared` are the arrays given to declare, local...: declare -A m=([a]=1). */
  | { kind: "simple"; assignments: Assignment[]; words: Word[]; declared?: Assignment[]; src: string }
  | { kind: "if"; branches: { test: List; body: List }[]; otherwise?: List }
  | { kind: "for"; name: string; items: Word[] | null; body: List }
  | { kind: "select"; name: string; items: Word[] | null; body: List }
  | { kind: "cfor"; init: string; test: string; step: string; body: List }
  | { kind: "while"; until: boolean; test: List; body: List }
  | { kind: "case"; subject: Word; clauses: Clause[] }
  | { kind: "group"; body: List }
  | { kind: "subshell"; body: List }
  | { kind: "function"; name: string; body: Node }
  | { kind: "test"; words: Word[] }
  | { kind: "arith"; src: string }
);

export interface Clause {
  patterns: Word[];
  body: List;
  /** ";;" ends the case, ";&" runs the next body too, and ";;&" goes on looking. */
  end: ";;" | ";&" | ";;&";
}

export interface Pipeline {
  nodes: Node[];
  negate: boolean;
  /** `time`, or `time -p`. */
  timed?: "long" | "short";
  /** Source text, for `jobs`. */
  src: string;
}

export interface ListItem {
  pipeline: Pipeline;
  /** What separates it from the next one. */
  then: ";" | "&&" | "||" | "&";
}

export type List = ListItem[];

export class SyntaxFailure extends Error {
  /** Line of the source where it is. */
  line?: number;
  /** The commands of the lines before it: a script runs them. */
  before?: List;
}
/** The input is fine so far but needs more lines. */
export class Incomplete extends SyntaxFailure {
  /** @param open what the text ends inside of: a quote, or a here-document. */
  constructor(message: string, readonly open?: "'" | '"' | "<<") {
    super(message);
  }
}

// ---- Scanning ---------------------------------------------------------------

const unexpected = (token: string) => new SyntaxFailure(`syntax error near unexpected token \`${token}'`);

/** Index just past the ")" that closes the "(" at `i`, minding quotes. */
const skipParens = (s: string, i: number): number => {
  let depth = 0;
  for (let j = i; j < s.length; j = /['"`\\$]/.test(s[j]) ? skipUnit(s, j) : j + 1) {
    if (s[j] === "(") depth++;
    else if (s[j] === ")" && --depth === 0) return j + 1;
  }
  throw new Incomplete("unexpected EOF while looking for matching `)'");
};

/** Index just past the quoted or $-construct that starts at `i`, or i + 1. */
const skipUnit = (s: string, i: number): number => {
  const c = s[i];
  if (c === "\\") return i + 2;
  if (c === "'") {
    const end = s.indexOf("'", i + 1);
    if (end === -1) throw new Incomplete("unexpected EOF while looking for matching `''", "'");
    return end + 1;
  }
  if (c === "$" && s[i + 1] === "'") {
    let j = i + 2;
    while (j < s.length && s[j] !== "'") j += s[j] === "\\" ? 2 : 1;
    if (j >= s.length) throw new Incomplete("unexpected EOF while looking for matching `''", "'");
    return j + 1;
  }
  if (c === '"') {
    let j = i + 1;
    while (j < s.length && s[j] !== '"') j = s[j] === "$" || s[j] === "`" || s[j] === "\\" ? skipUnit(s, j) : j + 1;
    if (j >= s.length) throw new Incomplete("unexpected EOF while looking for matching `\"'", '"');
    return j + 1;
  }
  if (c === "`") {
    let j = i + 1;
    while (j < s.length && s[j] !== "`") j += s[j] === "\\" ? 2 : 1;
    if (j >= s.length) throw new Incomplete("unexpected EOF while looking for matching ``'");
    return j + 1;
  }
  if (c === "$" && (s[i + 1] === "(" || s[i + 1] === "{")) {
    const [open, close] = s[i + 1] === "(" ? ["(", ")"] : ["{", "}"];
    let depth = 1;
    let j = i + 2;
    while (j < s.length && depth > 0) {
      if (s[j] === open) depth++;
      else if (s[j] === close) depth--;
      j = /['"`\\$]/.test(s[j]) ? skipUnit(s, j) : j + 1;
    }
    if (depth > 0) throw new Incomplete(`unexpected EOF while looking for matching \`${close}'`);
    return j;
  }
  return i + 1;
};

const ANSI_C: Record<string, string> = { n: "\n", t: "\t", r: "\r", e: "\x1b", a: "\x07", b: "\b", "\\": "\\", "'": "'", '"': '"', "0": "\0" };

const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

/** Split the text of one word into its parts. */
export const makeWord = (raw: string): Word => {
  const parts: Part[] = [];
  const text = (v: string, quoted: boolean) => {
    const last = parts[parts.length - 1];
    if (last?.t === "text" && last.quoted === quoted) last.v += v;
    else parts.push({ t: "text", v, quoted });
  };

  /** Read a $... or `...` at `i`; returns the index after it, or null for a lone "$". */
  const dollar = (s: string, i: number, quoted: boolean): number | null => {
    if (s[i] === "`") {
      const end = skipUnit(s, i);
      parts.push({ t: "command", src: s.slice(i + 1, end - 1).replace(/\\([`\\$])/g, "$1"), quoted });
      return end;
    }
    const next = s[i + 1];
    if (next === "(") {
      const end = skipUnit(s, i);
      if (s[i + 2] === "(" && s[end - 2] === ")") parts.push({ t: "arith", src: s.slice(i + 3, end - 2), quoted });
      else parts.push({ t: "command", src: s.slice(i + 2, end - 1), quoted });
      return end;
    }
    if (next === "{") {
      const end = skipUnit(s, i);
      parts.push({ t: "param", expr: s.slice(i + 2, end - 1), quoted });
      return end;
    }
    const name = s.slice(i + 1).match(NAME)?.[0] ?? (next && /[0-9?$!#@*-]/.test(next) ? next : null);
    if (!name) return null;
    parts.push({ t: "param", expr: name, quoted });
    return i + 1 + name.length;
  };

  let i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (c === "\\") {
      if (raw[i + 1] !== "\n") text(raw[i + 1] ?? "\\", true);
      i += 2;
    } else if (c === "'") {
      const end = skipUnit(raw, i);
      text(raw.slice(i + 1, end - 1), true);
      i = end;
    } else if (c === "$" && raw[i + 1] === "'") {
      const end = skipUnit(raw, i);
      text(raw.slice(i + 2, end - 1).replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|[0-7]{1,3}|[^])/g, (m, e: string) => (/^[xu]./.test(e) ? String.fromCharCode(parseInt(e.slice(1), 16)) : /^[0-7]/.test(e) ? String.fromCharCode(parseInt(e, 8)) : ANSI_C[e] ?? m)), true);
      i = end;
    } else if (c === '"') {
      const end = skipUnit(raw, i);
      text("", true); // "" is an empty word, not no word
      let j = i + 1;
      while (j < end - 1) {
        if (raw[j] === "\\" && '"\\$`\n'.includes(raw[j + 1])) {
          if (raw[j + 1] !== "\n") text(raw[j + 1], true);
          j += 2;
          continue;
        }
        const after = raw[j] === "$" || raw[j] === "`" ? dollar(raw, j, true) : null;
        if (after === null) text(raw[j++], true);
        else j = after;
      }
      i = end;
    } else if ((c === "<" || c === ">") && raw[i + 1] === "(") {
      const end = skipParens(raw, i + 1);
      parts.push({ t: "process", src: raw.slice(i + 2, end - 1), into: c === ">", quoted: false });
      i = end;
    } else {
      const after = c === "$" || c === "`" ? dollar(raw, i, false) : null;
      if (after === null) text(raw[i++], false);
      else i = after;
    }
  }
  return { parts, raw };
};

/** The text of a word when it holds no expansions, or null. */
export const literal = (w: Word): string | null =>
  w.parts.every((p) => p.t === "text") ? w.parts.map((p) => (p as { v: string }).v).join("") : null;

// ---- Brace expansion ----------------------------------------------------------

/** Split at top-level commas, minding nested braces and quotes. */
const splitCommas = (s: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i = /['"`\\$]/.test(s[i]) ? skipUnit(s, i) : i + 1) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}") depth--;
    else if (s[i] === "," && depth === 0) {
      parts.push(s.slice(from, i));
      from = i + 1;
    }
  }
  return [...parts, s.slice(from)];
};

/** Expand a numeric ({1..5}) or character ({a..e}) range, or null if invalid. */
const expandRange = (body: string): string[] | null => {
  const m = body.match(/^(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?$/);
  if (m) {
    const [start, end] = [parseInt(m[1], 10), parseInt(m[2], 10)];
    const step = Math.abs(m[3] ? parseInt(m[3], 10) : 1) || 1;
    const width = /^-?0\d/.test(m[1]) || /^-?0\d/.test(m[2]) ? Math.max(m[1].replace("-", "").length, m[2].replace("-", "").length) : 0;
    const out: string[] = [];
    const show = (n: number) => (n < 0 ? "-" : "") + String(Math.abs(n)).padStart(width, "0");
    for (let n = start; start <= end ? n <= end : n >= end; n += start <= end ? step : -step) out.push(show(n));
    return out;
  }
  const c = body.match(/^([a-zA-Z])\.\.([a-zA-Z])(?:\.\.(-?\d+))?$/);
  if (!c) return null;
  const [a, b] = [c[1].charCodeAt(0), c[2].charCodeAt(0)];
  const step = Math.abs(Number(c[3] ?? 1)) || 1;
  return Array.from({ length: Math.floor(Math.abs(b - a) / step) + 1 }, (_, i) => String.fromCharCode(a <= b ? a + i * step : a - i * step));
};

/**
 * Brace expansion: foo{a,b}bar -> [fooabar, foobbar], {1..3} -> [1, 2, 3].
 * Works on the text as typed, before anything else, and leaves quotes alone.
 */
export const expandBraces = (input: string): string[] => {
  let start = -1;
  let depth = 0;
  for (let i = 0; i < input.length; i = /['"`\\$]/.test(input[i]) ? skipUnit(input, i) : i + 1) {
    if (input[i] === "{") {
      if (depth++ === 0) start = i;
    } else if (input[i] === "}" && depth > 0 && --depth === 0) {
      const body = input.slice(start + 1, i);
      const commas = splitCommas(body);
      const options = commas.length > 1 ? commas : expandRange(body);
      if (!options) continue;
      const tails = expandBraces(input.slice(i + 1));
      return options.flatMap(expandBraces).flatMap((o) => tails.map((t) => input.slice(0, start) + o + t));
    }
  }
  return [input];
};

// ---- Parser ---------------------------------------------------------------------

export const RESERVED = new Set(["if", "then", "elif", "else", "fi", "for", "while", "until", "do", "done", "case", "esac", "in", "function", "select", "{", "}", "[[", "]]", "!", "time"]);
const DECLARE = new Set(["declare", "export", "local", "readonly", "typeset"]);
const META = new Set([" ", "\t", "\n", ";", "&", "|", "<", ">", "(", ")"]);
const REDIRECTION = /^(?:(\d+|\{[A-Za-z_]\w*\}(?=[<>]))?(<<<|<<-|<<|<&|<>|<|>>|>&|>\||>)|(&>>|&>))/;
/** ?(...) and its family. */
const EXTENDED = /^[?*+@!]\(/;

class Parser {
  private pos = 0;
  private heredocs: { redirection: Redirection; end: string; strip: boolean; literal: boolean }[] = [];
  /** Aliases being expanded, until the parser moves past their text. */
  private expanding: { name: string; end: number }[] = [];

  /** Commands of the lines read so far, for scripts with an error further down. */
  private done: List = [];

  constructor(
    private src: string,
    private alias: (name: string) => string | undefined,
    /** Whether ?(...) and its family are patterns here. In [[ ]] they always are. */
    private extended: boolean
  ) {}

  program(): List {
    try {
      const list = this.list(() => false, true);
      if (this.pos < this.src.length) throw unexpected(this.token());
      if (this.heredocs.length) throw new Incomplete("here-document delimited by end-of-file", "<<");
      return list;
    } catch (e) {
      if (e instanceof SyntaxFailure) {
        e.line ??= this.line;
        e.before = this.done;
      }
      throw e;
    }
  }

  private get line() {
    return this.src.slice(0, this.pos).split("\n").length;
  }

  /** What to name in an error: the operator or word at the cursor. */
  private token(): string {
    const rest = this.src.slice(this.pos);
    if (rest === "" || rest[0] === "\n") return "newline";
    return rest.match(/^(&&|\|\||;;|<<|>>|&>|[;&|<>()])/)?.[0] ?? this.peekWord() ?? rest[0];
  }

  /** Spaces, escaped line breaks and comments. */
  private blanks() {
    for (;;) {
      if (this.src.startsWith("\\\n", this.pos)) this.pos += 2;
      else if (this.src[this.pos] === " " || this.src[this.pos] === "\t") this.pos++;
      else break;
    }
    if (this.src[this.pos] === "#") while (this.pos < this.src.length && this.src[this.pos] !== "\n") this.pos++;
  }

  /** Blanks and line breaks; here-documents start after the break. */
  private newlines() {
    this.blanks();
    while (this.src[this.pos] === "\n") {
      this.pos++;
      this.readHeredocs();
      this.blanks();
    }
  }

  private readHeredocs() {
    for (const h of this.heredocs.splice(0)) {
      const lines: string[] = [];
      for (;;) {
        if (this.pos >= this.src.length) throw new Incomplete("here-document delimited by end-of-file", "<<");
        const eol = this.src.indexOf("\n", this.pos);
        const end = eol === -1 ? this.src.length : eol;
        const line = h.strip ? this.src.slice(this.pos, end).replace(/^\t+/, "") : this.src.slice(this.pos, end);
        this.pos = Math.min(end + 1, this.src.length);
        if (line === h.end) break;
        if (eol === -1) throw new Incomplete("here-document delimited by end-of-file", "<<");
        lines.push(line);
      }
      const body = lines.map((l) => l + "\n").join("");
      // Expanded like the inside of double quotes, except that " is just a character.
      h.redirection.target = h.literal
        ? { parts: [{ t: "text", v: body, quoted: true }], raw: body }
        : makeWord(`"${body.replace(/"/g, '\\"')}"`);
    }
  }

  private peekWord(): string | null {
    const at = this.pos;
    const w = this.rawWord();
    this.pos = at;
    return w;
  }

  /** The text of the word at the cursor, or null when there is none. */
  private rawWord(): string | null {
    const from = this.pos;
    for (;;) {
      const c = this.src[this.pos];
      if (this.extended && EXTENDED.test(this.src.slice(this.pos, this.pos + 2))) this.pos = skipParens(this.src, this.pos + 1);
      else if ((c === "<" || c === ">") && this.src[this.pos + 1] === "(") this.pos = skipParens(this.src, this.pos + 1);
      else if (this.pos < this.src.length && !META.has(c)) this.pos = skipUnit(this.src, this.pos);
      else break;
    }
    if (this.pos > this.src.length) {
      // A backslash at the very end: the line goes on.
      this.pos = this.src.length;
      throw new Incomplete("unexpected end of file");
    }
    return this.pos > from ? this.src.slice(from, this.pos) : null;
  }

  private accept(token: string): boolean {
    this.blanks();
    if (!this.src.startsWith(token, this.pos)) return false;
    // Words must match whole: "do" is not "done".
    if (/\w$/.test(token) || token === "{" || token === "}" || token === "!" || token === "[[") {
      if (this.peekWord() !== token) return false;
    }
    this.pos += token.length;
    return true;
  }

  private expect(token: string) {
    this.newlines();
    if (this.accept(token)) return;
    if (this.pos >= this.src.length) throw new Incomplete("syntax error: unexpected end of file");
    throw unexpected(this.token());
  }

  private list(stop: () => boolean, outermost = false): List {
    const items: List = [];
    for (;;) {
      const before = this.pos;
      this.newlines();
      if (outermost && this.src.slice(before, this.pos).includes("\n")) this.done = [...items];
      if (this.pos >= this.src.length || stop()) return items;
      const from = this.pos;
      const pipeline = this.pipeline();
      pipeline.src = this.src.slice(from, this.pos).trim();
      this.blanks();
      let then: ListItem["then"] = ";";
      if (this.src.startsWith("&&", this.pos) || this.src.startsWith("||", this.pos)) {
        then = this.src.slice(this.pos, this.pos + 2) as "&&" | "||";
        this.pos += 2;
        this.newlines();
        if (this.pos >= this.src.length) throw new Incomplete("syntax error: unexpected end of file");
      } else if (/^;[;&]/.test(this.src.slice(this.pos, this.pos + 2))) {
        items.push({ pipeline, then });
        return items;
      } else if (this.src[this.pos] === ";" || this.src[this.pos] === "&") {
        if (this.src[this.pos] === "&") then = "&";
        this.pos++;
      } else if (this.pos < this.src.length && this.src[this.pos] !== "\n" && !stop()) {
        throw unexpected(this.token());
      }
      items.push({ pipeline, then });
    }
  }

  private pipeline(): Pipeline {
    let negate = false;
    let timed: Pipeline["timed"];
    for (;;) {
      if (this.accept("!")) negate = !negate;
      else if (!timed && this.accept("time")) timed = this.accept("-p") ? "short" : "long";
      else break;
    }
    this.blanks();
    if (timed && (this.pos >= this.src.length || /[\n;&)]/.test(this.src[this.pos]))) return { nodes: [], negate, timed, src: "" };
    const nodes = [this.command()];
    for (;;) {
      this.blanks();
      if (this.src[this.pos] !== "|" || this.src[this.pos + 1] === "|") return { nodes, negate, src: "", ...(timed && { timed }) };
      this.pos++;
      if (this.src[this.pos] === "&") {
        // |& sends stderr down the pipe too.
        this.pos++;
        nodes[nodes.length - 1].redirections.push({ fd: 2, op: "dup", target: makeWord("1") });
      }
      this.newlines();
      if (this.pos >= this.src.length) throw new Incomplete("syntax error: unexpected end of file");
      nodes.push(this.command());
    }
  }

  private body(...ends: string[]): List {
    const list = this.list(() => ends.some((e) => (e === ")" ? this.src[this.pos] === ")" : e === ";;" ? /^;[;&]/.test(this.src.slice(this.pos, this.pos + 2)) : this.peekWord() === e)));
    if (this.pos >= this.src.length) throw new Incomplete("syntax error: unexpected end of file");
    if (list.length === 0 && ends[0] !== ";;") throw unexpected(this.token());
    return list;
  }

  private command(): Node {
    this.blanks();
    const line = this.line;
    const node = this.compound(line) ?? this.simple(line);
    if (node.kind !== "simple") {
      for (let r = this.redirection(); r; r = this.redirection()) node.redirections.push(r);
    }
    return node;
  }

  private compound(line: number): Node | null {
    const base = { line, redirections: [] as Redirection[] };
    if (this.src.startsWith("((", this.pos)) {
      const end = this.matchParens();
      return { ...base, kind: "arith", src: end };
    }
    if (this.src[this.pos] === "(") {
      this.pos++;
      const body = this.body(")");
      this.pos++;
      return { ...base, kind: "subshell", body };
    }
    const word = this.peekWord();
    switch (word) {
      case "{": {
        this.pos++;
        const body = this.body("}");
        this.pos++;
        return { ...base, kind: "group", body };
      }
      case "if": {
        this.pos += 2;
        const branches: { test: List; body: List }[] = [];
        let otherwise: List | undefined;
        do {
          const test = this.body("then");
          this.pos += 4;
          branches.push({ test, body: this.body("elif", "else", "fi") });
        } while (this.accept("elif"));
        if (this.accept("else")) otherwise = this.body("fi");
        this.expect("fi");
        return { ...base, kind: "if", branches, otherwise };
      }
      case "while":
      case "until": {
        this.pos += 5;
        const test = this.body("do");
        this.pos += 2;
        const body = this.body("done");
        this.pos += 4;
        return { ...base, kind: "while", until: word === "until", test, body };
      }
      case "select":
      case "for": {
        this.pos += word.length;
        this.blanks();
        if (word === "for" && this.src.startsWith("((", this.pos)) {
          const [init = "", test = "", step = ""] = this.matchParens().split(";");
          this.accept(";");
          return { ...base, kind: "cfor", init, test, step, body: this.loopBody() };
        }
        const name = this.rawWord();
        if (!name) throw this.pos >= this.src.length ? new Incomplete("") : unexpected(this.token());
        if (NAME.exec(name)?.[0] !== name) throw new SyntaxFailure(`\`${name}': not a valid identifier`);
        this.newlines();
        let items: Word[] | null = null;
        if (this.accept("in")) items = this.words();
        this.accept(";");
        return { ...base, kind: word, name, items, body: this.loopBody() };
      }
      case "case": {
        this.pos += 4;
        this.blanks();
        const subject = makeWord(this.rawWord() ?? "");
        this.expect("in");
        const clauses: Clause[] = [];
        for (;;) {
          this.newlines();
          if (this.accept("esac")) break;
          if (this.pos >= this.src.length) throw new Incomplete("syntax error: unexpected end of file");
          this.accept("(");
          const patterns: Word[] = [];
          do {
            this.blanks();
            const p = this.rawWord();
            if (!p) throw unexpected(this.token());
            patterns.push(makeWord(p));
          } while (this.accept("|"));
          this.expect(")");
          const body = this.body(";;", "esac");
          const end = (this.src.slice(this.pos).match(/^(;;&|;;|;&)/)?.[0] ?? ";;") as Clause["end"];
          if (this.src.startsWith(end, this.pos)) this.pos += end.length;
          clauses.push({ patterns, body, end });
        }
        return { ...base, kind: "case", subject, clauses };
      }
      case "[[": {
        this.pos += 2;
        const words: Word[] = [];
        const { extended } = this;
        this.extended = true;
        for (;;) {
          this.newlines();
          if (this.pos >= this.src.length) throw new Incomplete("syntax error: unexpected end of file");
          const op = this.src.slice(this.pos).match(/^(&&|\|\||[()]|[<>](?!\())/)?.[0];
          if (op) {
            this.pos += op.length;
            words.push({ parts: [{ t: "text", v: op, quoted: false }], raw: op });
            continue;
          }
          // The pattern after =~ may hold parentheses and pipes.
          if (words[words.length - 1]?.raw === "=~") {
            const from = this.pos;
            while (this.pos < this.src.length && !/\s/.test(this.src[this.pos])) this.pos = skipUnit(this.src, this.pos);
            words.push(makeWord(this.src.slice(from, this.pos)));
            continue;
          }
          const w = this.rawWord();
          if (w === "]]") break;
          if (!w) throw unexpected(this.token());
          words.push(makeWord(w));
        }
        this.extended = extended;
        return { ...base, kind: "test", words };
      }
      case "function": {
        this.pos += 8;
        this.blanks();
        const name = this.rawWord();
        if (!name) throw unexpected(this.token());
        if (this.accept("(")) this.expect(")");
        this.newlines();
        return { ...base, kind: "function", name, body: this.functionBody() };
      }
    }
    const def = this.src.slice(this.pos).match(/^([A-Za-z_][\w.:+@-]*)[ \t]*\([ \t]*\)/);
    if (def) {
      this.pos += def[0].length;
      this.newlines();
      return { ...base, kind: "function", name: def[1], body: this.functionBody() };
    }
    if (word && RESERVED.has(word) && word !== "in" && word !== "time") throw unexpected(word);
    return null;
  }

  private functionBody(): Node {
    if (this.pos >= this.src.length) throw new Incomplete("syntax error: unexpected end of file");
    const body = this.command();
    if (body.kind === "simple") throw new SyntaxFailure("syntax error: a function body must be { ... }");
    return body;
  }

  private loopBody(): List {
    this.expect("do");
    const body = this.body("done");
    this.pos += 4;
    return body;
  }

  /** The text inside (( ... )) at the cursor. */
  private matchParens(): string {
    let depth = 0;
    const from = this.pos;
    while (this.pos < this.src.length) {
      if (this.src[this.pos] === "(") depth++;
      if (this.src[this.pos] === ")" && --depth === 0) {
        this.pos++;
        return this.src.slice(from + 2, this.pos - 2);
      }
      this.pos++;
    }
    throw new Incomplete("unexpected EOF while looking for matching `)'");
  }

  private words(): Word[] {
    const words: Word[] = [];
    for (;;) {
      this.blanks();
      const w = this.rawWord();
      if (!w) return words;
      words.push(...expandBraces(w).map(makeWord));
    }
  }

  private redirection(): Redirection | null {
    this.blanks();
    const m = this.src.slice(this.pos).match(REDIRECTION);
    if (!m) return null;
    // <(...) is a word, not a redirection.
    if (!m[1] && /^[<>]$/.test(m[0]) && this.src[this.pos + 1] === "(") return null;
    this.pos += m[0].length;
    const op = m[2] ?? m[3];
    this.blanks();
    const raw = this.rawWord();
    if (raw === null) throw unexpected(this.token());
    const target = makeWord(raw);
    const variable = m[1]?.startsWith("{") ? m[1].slice(1, -1) : undefined;
    const fd = m[1] && !variable ? Number(m[1]) : op.startsWith("<") ? 0 : 1;
    const named = variable ? { variable } : {};

    if (op === "&>" || op === "&>>") return { fd: "both", op: op === "&>" ? ">" : ">>", target };
    // >& and a name sends both outputs there; and a number, or a variable that has one, copies a descriptor.
    if (op === ">&" || op === "<&") return /^\d+-?$|^-$|^"?\$/.test(raw) || op === "<&" ? { fd, op: "dup", target, ...named } : { fd: "both", op: ">", target };
    if (op === "<<<") return { fd, op: "herestring", target };
    if (op === "<<" || op === "<<-") {
      const redirection: Redirection = { fd, op: "heredoc", target };
      const end = target.parts.map((p) => ("v" in p ? p.v : "")).join("");
      redirection.end = end;
      this.heredocs.push({ redirection, end, strip: op === "<<-", literal: /['"\\]/.test(raw) });
      return redirection;
    }
    return { fd, op: op as "<" | ">" | ">>" | ">|" | "<>", target, ...named };
  }

  private simple(line: number): Node {
    const assignments: Assignment[] = [];
    const words: Word[] = [];
    const declared: Assignment[] = [];
    const redirections: Redirection[] = [];
    const start = this.pos;
    for (;;) {
      const r = this.redirection();
      if (r) {
        redirections.push(r);
        continue;
      }
      this.blanks();
      const from = this.pos;
      const raw = this.rawWord();
      if (raw === null) break;

      if (words.length === 0) {
        const m = raw.match(/^([A-Za-z_]\w*)(?:\[([^\]]*)\])?(\+?)=/);
        if (m) {
          const rest = raw.slice(m[0].length);
          const value = rest === "" && this.src[this.pos] === "(" ? this.array() : makeWord(rest);
          assignments.push({ name: m[1], index: m[2] === undefined ? undefined : makeWord(m[2]), append: m[3] === "+", value });
          continue;
        }

        // An alias is replaced by its text, which may hold pipes and flags.
        this.expanding = this.expanding.filter((e) => from < e.end);
        const text = this.expanding.some((e) => e.name === raw) ? undefined : this.alias(raw);
        if (text !== undefined) {
          const added = text.length - raw.length;
          this.src = this.src.slice(0, from) + text + this.src.slice(this.pos);
          this.expanding = this.expanding.map((e) => ({ ...e, end: e.end + added }));
          this.expanding.push({ name: raw, end: from + text.length });
          this.pos = from;
          if (assignments.length === 0 && redirections.length === 0) {
            const node = this.compound(line);
            if (node) return node;
          }
          continue;
        }
      }
      const array = words.length > 0 && this.src[this.pos] === "(" && DECLARE.has(words[0].raw) && raw.match(/^([A-Za-z_]\w*)(\+?)=$/);
      if (array) {
        declared.push({ name: array[1], append: array[2] === "+", value: this.array() });
        words.push(makeWord(array[1]));
        continue;
      }
      const assigns = words.length > 0 && DECLARE.has(words[0].raw) && /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/.test(raw);
      words.push(...expandBraces(raw).map(makeWord).map((w) => (assigns ? { ...w, assigns } : w)));
    }
    if (words.length === 0 && assignments.length === 0 && redirections.length === 0) {
      throw this.pos >= this.src.length ? new Incomplete("syntax error: unexpected end of file") : unexpected(this.token());
    }
    return { kind: "simple", line, src: this.src.slice(start, this.pos).trim(), assignments, words, redirections, ...(declared.length > 0 ? { declared } : {}) };
  }

  /** The items of name=(...), up to the closing parenthesis. */
  private array(): Word[] {
    this.pos++;
    const items: Word[] = [];
    for (;;) {
      this.newlines();
      if (this.pos >= this.src.length) throw new Incomplete("unexpected EOF while looking for matching `)'");
      if (this.accept(")")) return items;
      const more = this.words();
      if (more.length === 0) throw unexpected(this.token());
      items.push(...more);
    }
  }
}

/** Parse shell source. Throws `Incomplete` or `SyntaxFailure`. */
export const parse = (src: string, alias: (name: string) => string | undefined = () => undefined, extended = false): List =>
  // A script that turns the option on uses it from there: it is read whole, so it is on from the start.
  new Parser(src, alias, extended || /\bshopt\s+-s\b[^\n;]*\bextglob\b/.test(src)).program();
