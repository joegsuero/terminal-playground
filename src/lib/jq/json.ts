/** JSON as jq sees it: objects keep the order of their keys, numbers the way they were written. */

/** A number as it came in the input: 1.50 stays 1.50 until something is done with it. */
export class Literal {
  constructor(
    readonly text: string,
    readonly value: number
  ) {}
}
export type Obj = Map<string, Json>;
export type Json = null | boolean | number | Literal | string | Json[] | Obj;
export type Kind = "null" | "boolean" | "number" | "string" | "array" | "object";

export const kindOf = (v: Json): Kind =>
  v === null ? "null" : Array.isArray(v) ? "array" : v instanceof Map ? "object" : v instanceof Literal ? "number" : (typeof v as "boolean" | "number" | "string");

/** The value of a number, however it was written. */
export const plain = (v: Json): Exclude<Json, Literal> => (v instanceof Literal ? v.value : v);
export const truthy = (v: Json) => v !== null && v !== false;

// ---- Order ---------------------------------------------------------------------------

const RANK = (v: Json) => (v === null ? 0 : v === false ? 1 : v === true ? 2 : { number: 3, string: 4, array: 5, object: 6 }[kindOf(v) as "number"]);
const ordered = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const sortedKeys = (o: Obj) => [...o.keys()].sort(ordered);

export const compare = (x: Json, y: Json): number => {
  const [a, b] = [plain(x), plain(y)];
  const d = RANK(a) - RANK(b);
  if (d !== 0) return d;
  if (typeof a === "number") return Number.isNaN(a) ? -1 : a < (b as number) ? -1 : Number(a > (b as number));
  if (typeof a === "string") return ordered(a, b as string);
  if (Array.isArray(a)) {
    const other = b as Json[];
    for (let i = 0; i < Math.min(a.length, other.length); i++) {
      const item = compare(a[i], other[i]);
      if (item !== 0) return item;
    }
    return a.length - other.length;
  }
  if (a instanceof Map) {
    const other = b as Obj;
    const keys = sortedKeys(a);
    return compare(keys, sortedKeys(other)) || keys.map((k) => compare(a.get(k)!, other.get(k)!)).find((n) => n !== 0) || 0;
  }
  return 0;
};

// ---- Writing -------------------------------------------------------------------------

/** 17 digits at most, and an exponent when it is shorter: 1e+20, 1e-07. */
export const numberText = (n: number): string => {
  if (Number.isNaN(n)) return "null";
  if (!Number.isFinite(n)) return n > 0 ? "1.7976931348623157e+308" : "-1.7976931348623157e+308";
  if (Object.is(n, -0)) return "-0";
  const [mantissa, exponent] = n.toExponential().split("e");
  const digits = mantissa.replace(/[-.]/g, "").length;
  const point = Number(exponent) + 1;
  if (n === 0 || (point > -4 && point <= digits + 15)) return Math.abs(n) < 1e21 && !String(n).includes("e") ? String(n) : BigInt(n).toString();
  return `${mantissa}e${exponent[0]}${exponent.slice(1).padStart(2, "0")}`;
};

const SHORT: Record<string, string> = { '"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t" };
const hex = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
export const quote = (s: string, ascii = false): string => {
  // eslint-disable-next-line no-control-regex
  const escaped = s.replace(/["\\\x00-\x1f\x7f]/g, (c) => SHORT[c] ?? hex(c));
  // eslint-disable-next-line no-control-regex
  return `"${ascii ? escaped.replace(/[^\x00-\x7f]/g, hex) : escaped}"`;
};

export type Paint = "key" | "string" | "other";
export interface DumpOptions {
  /** What each level adds at the start of a line; nothing for a single line. */
  indent?: string;
  sortKeys?: boolean;
  ascii?: boolean;
}

/** Write a value as pieces of text, each with what it is, so that the screen can colour them. */
export const pieces = (value: Json, options: DumpOptions = {}): [text: string, paint: Paint][] => {
  const result: [string, Paint][] = [];
  const add = (text: string, paint: Paint = "other") => {
    const last = result[result.length - 1];
    if (last && last[1] === paint) last[0] += text;
    else result.push([text, paint]);
  };
  const { indent, sortKeys, ascii } = options;
  const gap = (level: number) => (indent === undefined ? "" : `\n${indent.repeat(level)}`);
  const write = (v: Json, level: number) => {
    if (v instanceof Literal) add(v.text);
    else if (typeof v === "number") add(numberText(v));
    else if (typeof v === "string") add(quote(v, ascii), "string");
    else if (Array.isArray(v)) {
      add("[");
      v.forEach((item, i) => {
        add((i > 0 ? "," : "") + gap(level + 1));
        write(item, level + 1);
      });
      add(`${v.length > 0 ? gap(level) : ""}]`);
    } else if (v instanceof Map) {
      add("{");
      (sortKeys ? sortedKeys(v) : [...v.keys()]).forEach((key, i) => {
        add((i > 0 ? "," : "") + gap(level + 1));
        add(quote(key, ascii), "key");
        add(indent === undefined ? ":" : ": ");
        write(v.get(key)!, level + 1);
      });
      add(`${v.size > 0 ? gap(level) : ""}}`);
    } else add(String(v));
  };
  write(value, 0);
  return result;
};
export const dump = (value: Json, options?: DumpOptions): string => pieces(value, options).map(([text]) => text).join("");

// ---- Reading -------------------------------------------------------------------------

export class JsonError extends Error {}

/** 1e3 is shown as 1E+3 and 1.50 as it is, when nothing touches them. */
export const literal = (text: string): Json => {
  const value = Number(text);
  const m = text.match(/^([-+]?)(\d*)\.?(\d*)(?:[eE]([-+]?\d+))?$/)!;
  const digits = (m[2] + m[3]).replace(/^0+(?=.)/, "");
  const exponent = Number(m[4] ?? 0) - m[3].length;
  const adjusted = exponent + digits.length - 1;
  const sign = m[1] === "-" ? "-" : "";
  const point = digits.length + exponent;
  const shown =
    exponent <= 0 && adjusted >= -6
      ? sign + (exponent === 0 ? digits : point > 0 ? `${digits.slice(0, point)}.${digits.slice(point)}` : `0.${"0".repeat(-point)}${digits}`)
      : `${sign}${digits[0]}${digits.length > 1 ? `.${digits.slice(1)}` : ""}E${adjusted < 0 ? "-" : "+"}${Math.abs(adjusted)}`;
  return shown === numberText(value) ? value : new Literal(shown, value);
};

const WORDS: Record<string, Json> = { true: true, false: false, null: null, nan: NaN };
const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const word = (text: string): Json => {
  if (Object.hasOwn(WORDS, text)) return WORDS[text];
  if (/^(t|f|nu?$|nul)/.test(text)) throw new JsonError("Invalid literal");
  if (!NUMBER.test(text)) throw new JsonError("Invalid numeric literal");
  return literal(text);
};

/**
 * Reads the values of a text one after another, with the words of jq for what
 * is wrong. A value is in one of these states: `next` was read and waits for
 * what comes after it; `stack` holds the open arrays, objects and keys.
 */
export class JsonReader {
  private at = 0;
  private lineNumber = 1;
  private column = 0;
  /** Line breaks read so far. */
  get lines(): number {
    return this.lineNumber - 1;
  }
  constructor(private readonly source: string) {}

  /** The next value, or undefined at the end. */
  read(): Json | undefined {
    const stack: (Json[] | Obj | string)[] = [];
    let next: Json | undefined;
    let token = "";
    const top = () => stack[stack.length - 1];
    const put = (v: Json) => {
      if (next !== undefined) throw new JsonError("Expected separator between values");
      next = v;
    };
    const finishWord = () => {
      const text = token;
      token = "";
      if (text !== "") put(word(text));
    };
    const settle = () => {
      const key = stack.pop() as string;
      (top() as Obj).set(key, next!);
      next = undefined;
    };
    const mark = (c: string) => {
      const inside = top();
      if (c === "[" || c === "{") {
        if (next !== undefined) throw new JsonError("Expected separator between values");
        stack.push(c === "[" ? [] : new Map());
      } else if (c === ":") {
        if (next === undefined) throw new JsonError("Expected string key before ':'");
        if (!(inside instanceof Map)) throw new JsonError("':' not as part of an object");
        if (typeof next !== "string") throw new JsonError("Object keys must be strings");
        stack.push(next);
        next = undefined;
      } else if (c === ",") {
        if (next === undefined) throw new JsonError("Expected value before ','");
        if (inside === undefined) throw new JsonError("',' not as part of an object or array");
        if (Array.isArray(inside)) {
          inside.push(next);
          next = undefined;
        } else if (typeof inside === "string") settle();
        else throw new JsonError("Objects must consist of key:value pairs");
      } else if (c === "]") {
        if (!Array.isArray(inside)) throw new JsonError("Unmatched ']'");
        if (next !== undefined) inside.push(next);
        else if (inside.length > 0) throw new JsonError("Expected another array element");
        next = stack.pop();
      } else {
        if (inside === undefined) throw new JsonError("Unmatched '}'");
        if (next !== undefined) {
          if (typeof inside !== "string") throw new JsonError("Objects must consist of key:value pairs");
          settle();
        } else {
          if (!(inside instanceof Map)) throw new JsonError("Unmatched '}'");
          if (inside.size > 0) throw new JsonError("Expected another key-value pair");
        }
        next = stack.pop();
      }
    };

    try {
      while (this.at < this.source.length) {
        const c = this.source[this.at++];
        this.column++;
        if (c === "\n") {
          this.lineNumber++;
          this.column = 0;
        }
        if (c === '"') {
          finishWord();
          put(this.string());
        } else if (/[\s[\]{}:,]/.test(c)) {
          finishWord();
          // A number is only over when something else comes: that belongs to what follows.
          if (stack.length === 0 && next !== undefined && !/\s/.test(c)) {
            this.at--;
            this.column--;
            return next;
          }
          if (!/\s/.test(c)) mark(c);
        } else token += c;
        if (stack.length === 0 && next !== undefined && token === "") {
          this.skipLine();
          return next;
        }
      }
      finishWord();
      if (stack.length > 0) throw new JsonError("Unfinished JSON term");
      return next;
    } catch (e) {
      if (!(e instanceof JsonError)) throw e;
      const end = this.at >= this.source.length && !/[\s"}\]:,]$/.test(this.source);
      const unfinished = /^Unfinished/.test(e.message);
      this.at = this.source.length;
      throw new JsonError(`${e.message} at ${end || unfinished ? "EOF at " : ""}line ${this.lineNumber}, column ${this.column}`);
    }
  }

  /** jq reads line by line: the break after a value counts as read. */
  private skipLine() {
    const rest = this.source.slice(this.at).match(/^[ \t\r]*\n/);
    if (!rest) return;
    this.at += rest[0].length;
    this.lineNumber++;
    this.column = 0;
  }

  private string(): string {
    let raw = "";
    for (;;) {
      if (this.at >= this.source.length) throw new JsonError("Unfinished string");
      const c = this.source[this.at++];
      this.column++;
      if (c === "\n") {
        this.lineNumber++;
        this.column = 0;
      }
      if (c === '"') break;
      raw += c;
      if (c === "\\" && this.at < this.source.length) {
        raw += this.source[this.at++];
        this.column++;
      }
    }
    if (/\\u(?![0-9a-fA-F]{4})/.test(raw)) throw new JsonError("Invalid escape");
    return raw.replace(/\\(?:u([0-9a-fA-F]{4})|([^]))/g, (_, code, c) => {
      if (code) return String.fromCharCode(parseInt(code, 16));
      const plainChar = ({ b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\", "/": "/" } as Record<string, string>)[c];
      if (plainChar === undefined) throw new JsonError("Invalid escape");
      return plainChar;
    });
  }
}

/** A text that holds one value: fromjson, tonumber, --argjson. */
export const parseJson = (text: string): Json => {
  const reader = new JsonReader(text);
  const value = reader.read();
  if (value === undefined) return null;
  if (reader.read() !== undefined) throw new JsonError("Unexpected extra JSON values");
  return value;
};
