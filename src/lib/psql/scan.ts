/**
 * How psql reads what is typed: where a statement ends, what a backslash
 * command is given, and the variables in both. After psqlscan.l and
 * psqlscanslash.l of PostgreSQL.
 */

/** The value of a variable, or undefined when it is not set. */
export type Lookup = (name: string) => string | undefined;

/** A value as a string of SQL. */
export const quoteLiteral = (text: string) => {
  const quoted = `'${text.replace(/'/g, "''").replace(/\\/g, "\\\\")}'`;
  return text.includes("\\") ? ` E${quoted}` : quoted;
};
export const quoteName = (text: string) => `"${text.replace(/"/g, '""')}"`;

const VARIABLE = /^:(?:\{\?([\w\u0080-\uffff]+)\}|(['"]?)([\w\u0080-\uffff]+)\2)/;

/** The variable written at the start of a text, and what it becomes. Null when there is none, or it is not set. */
const variable = (text: string, lookup: Lookup): { name: string; length: number; value: string; quoted: boolean } | null => {
  const m = text.match(VARIABLE);
  if (!m) return null;
  const [whole, asked, quote, name] = m;
  if (asked) return { name: asked, length: whole.length, value: lookup(asked) === undefined ? "FALSE" : "TRUE", quoted: false };
  const value = lookup(name);
  if (value === undefined) return null;
  return { name, length: whole.length, value: quote === "'" ? quoteLiteral(value) : quote ? quoteName(value) : value, quoted: quote !== "" };
};

type State = "sql" | "'" | "e'" | '"' | "$" | "*";
export type Stop = "semicolon" | "backslash" | "end";

const WORD = /^[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/;
const DOLLAR = /^\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/;

/** Reads SQL line by line, and remembers what is open. */
export class SqlScanner {
  private state: State = "sql";
  private tag = "";
  private depth = 0;
  parens = 0;
  private begins = 0;
  private words: string[] = [];

  reset(): void {
    this.state = "sql";
    this.parens = this.begins = this.depth = 0;
    this.words = [];
  }

  get inQuote(): boolean {
    return this.state !== "sql";
  }

  /** What the prompt shows for what is open: a quote, a parenthesis, a comment... */
  prompt(empty: boolean): string {
    if (this.state !== "sql") return this.state === "e'" ? "'" : this.state;
    return this.parens > 0 ? "(" : this.begins > 0 || !empty ? "-" : "=";
  }

  /**
   * Add to `buffer` what belongs to the statement, until it ends, a backslash
   * command starts or the line is over. Variables change the line: go on with
   * the one returned.
   */
  scan(line: string, from: number, buffer: { text: string }, lookup: Lookup): { stop: Stop; at: number; line: string } {
    let at = from;
    let own: { name: string; left: number } | undefined;
    const take = (n: number) => {
      buffer.text += line.slice(at, at + n);
      at += n;
    };
    while (at < line.length) {
      const rest = line.slice(at);
      if (this.state === "*") {
        const next = rest.search(/\/\*|\*\//);
        if (next === -1) take(rest.length);
        else {
          this.depth += rest[next] === "/" ? 1 : -1;
          take(next + 2);
          if (this.depth === 0) this.state = "sql";
        }
        continue;
      }
      if (this.state === "$") {
        const end = rest.indexOf(this.tag);
        take(end === -1 ? rest.length : end + this.tag.length);
        if (end !== -1) this.state = "sql";
        continue;
      }
      if (this.state !== "sql") {
        const inside = this.state === '"' ? /^(?:[^"]|"")*/ : this.state === "'" ? /^(?:[^']|'')*/ : /^(?:[^'\\]|''|\\[^]|\\$)*/;
        take(rest.match(inside)![0].length);
        if (at < line.length) {
          take(1);
          this.state = "sql";
        }
        continue;
      }
      const c = rest[0];
      const space = rest.match(/^(?:\s+|--.*)/)?.[0];
      if (space) {
        // Nothing is sent before the first word.
        if (buffer.text) take(space.length);
        else at += space.length;
      } else if (rest.startsWith("/*")) {
        this.state = "*";
        this.depth = 1;
        take(2);
      } else if (c === "'" || c === '"') {
        const escapes = c === "'" && /(?:^|[^\w$])[eE]$/.test(buffer.text);
        this.state = escapes ? "e'" : c;
        take(1);
      } else if (c === "$" && DOLLAR.test(rest)) {
        this.tag = rest.match(DOLLAR)![0];
        this.state = "$";
        take(this.tag.length);
      } else if (c === "(" || c === ")") {
        this.parens = Math.max(0, this.parens + (c === "(" ? 1 : -1));
        take(1);
      } else if (c === ";" && this.parens === 0 && this.begins === 0) {
        this.words = [];
        take(1);
        return { stop: "semicolon", at, line };
      } else if (c === "\\") {
        // \; and \: are the character itself.
        if (rest[1] !== ";" && rest[1] !== ":") return { stop: "backslash", at: at + 1, line };
        buffer.text += rest[1];
        at += 2;
      } else if (rest.startsWith("::") || rest.startsWith(":=")) take(2);
      else if (c === ":") {
        // Inside its own value a name is only text.
        const found = variable(rest, (name) => (own?.name === name && line.length - at > own.left ? undefined : lookup(name)));
        if (!found) take(rest.match(VARIABLE)?.[0].length ?? 1);
        else {
          if (found.quoted) {
            buffer.text += found.value;
            at += found.length;
          } else {
            // It is read as if it had been typed: it may even end the statement.
            line = line.slice(0, at) + found.value + line.slice(at + found.length);
            own = { name: found.name, left: line.length - at - found.value.length };
          }
        }
      } else {
        const word = rest.match(WORD)?.[0];
        if (word) this.countWord(word.toLowerCase());
        take(word?.length ?? rest.match(/^(?:\d[\w.]*|[^])/)![0].length);
      }
    }
    return { stop: "end", at, line };
  }

  /** The body of CREATE FUNCTION ... BEGIN ATOMIC ... END has semicolons that do not end it. */
  private countWord(word: string): void {
    this.words.push(word);
    const [a, b, c, d] = this.words;
    const routine = (w: string) => w === "function" || w === "procedure";
    if (a !== "create" || !(routine(b) || (b === "or" && c === "replace" && routine(d))) || this.parens > 0) return;
    if (word === "begin") this.begins++;
    else if (word === "case" && this.begins > 0) this.begins++;
    else if (word === "end" && this.begins > 0) this.begins--;
  }
}

/** The name of a backslash command, and where its arguments start. */
export const commandName = (line: string, at: number): { name: string; at: number } => {
  const name = line.slice(at).match(/^[^\s\\]*/)![0];
  return { name, at: at + name.length };
};

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", b: "\b", r: "\r", f: "\f" };
const unescape = (text: string) =>
  text.replace(/''|\\(?:([0-7]{1,3})|x([0-9A-Fa-f]{1,2})|([^]))/g, (whole, octal, hex, c) => (whole === "''" ? "'" : octal ? String.fromCharCode(parseInt(octal, 8)) : hex ? String.fromCharCode(parseInt(hex, 16)) : ESCAPES[c] ?? c));

export interface Argument {
  text: string;
  /** Some of it was in quotes, of the kind that keeps upper case. */
  quoted: boolean;
}

/** How an argument is read: as a name (`Orders` is orders), a pattern that keeps its quotes, or as it is. */
export type ArgumentKind = "plain" | "name" | "pattern";

/** Reads the arguments of a backslash command. */
export class Arguments {
  /** One of them could not be read. */
  broken = false;

  /**
   * @param shell runs what is between backquotes.
   * @param complain is told of an argument that cannot be read.
   */
  constructor(
    private readonly line: string,
    public at: number,
    private readonly lookup: Lookup,
    private readonly shell: (command: string) => string,
    private readonly complain: (problem: string) => void
  ) {}

  private skipSpace(): void {
    while (/\s/.test(this.line[this.at] ?? "")) this.at++;
  }

  next(kind: ArgumentKind = "plain"): Argument | null {
    this.skipSpace();
    if (this.at >= this.line.length || this.line[this.at] === "\\") return null;
    let text = "";
    let quoted = false;
    while (this.at < this.line.length) {
      const rest = this.line.slice(this.at);
      const c = rest[0];
      if (/[\s\\]/.test(c)) break;
      if (c === "'" || c === "`") {
        const m = rest.match(c === "'" ? /^'((?:[^'\\]|''|\\[^])*)'/ : /^`([^`]*)`/);
        if (!m) return this.unterminated();
        text += c === "'" ? unescape(m[1]) : this.shell(this.variables(m[1])).replace(/\n$/, "");
        quoted = true;
        this.at += m[0].length;
      } else if (c === '"') {
        const m = rest.match(/^"((?:[^"]|"")*)"/);
        if (!m) return this.unterminated();
        text += kind === "name" ? m[1].replace(/""/g, '"') : m[0];
        quoted = true;
        this.at += m[0].length;
      } else if (c === ":") {
        const found = variable(rest, this.lookup);
        const length = found?.length ?? rest.match(VARIABLE)?.[0].length ?? 1;
        text += found ? found.value : rest.slice(0, length);
        this.at += length;
      } else {
        const run = rest.match(/^[^\s\\'"`:]+/)![0];
        text += kind === "name" ? run.toLowerCase() : run;
        this.at += run.length;
      }
    }
    return { text, quoted };
  }

  private unterminated(): null {
    this.broken = true;
    this.complain("unterminated quoted string");
    this.at = this.line.length;
    return null;
  }

  private variables(text: string): string {
    return text.replace(/:(?:'[\w]+'|"[\w]+"|[\w]+)/g, (m) => variable(m, this.lookup)?.value ?? m);
  }

  text(kind: ArgumentKind = "plain"): string | undefined {
    return this.next(kind)?.text;
  }

  /** Every argument that is left. */
  all(kind: ArgumentKind = "plain"): string[] {
    const list: string[] = [];
    for (let a = this.text(kind); a !== undefined; a = this.text(kind)) list.push(a);
    return list;
  }

  /** The rest of the line as it is written, for \! and \copy. */
  whole(expand = false): string {
    this.skipSpace();
    const text = this.line.slice(this.at).trimEnd();
    this.at = this.line.length;
    return expand ? this.variables(text) : text;
  }

  /** A file, or a command when it starts with |, which takes the rest of the line. */
  file(): string | undefined {
    this.skipSpace();
    return this.line[this.at] === "|" ? this.whole() : this.text();
  }

  /** What was not used, for the warning; then the place after `\\`, if that ends the command. */
  finish(): string[] {
    const extra = this.all();
    if (this.line.startsWith("\\\\", this.at)) this.at += 2;
    return extra;
  }
}
