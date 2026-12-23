/**
 * A small SQL engine for the databases of the playground: tables, rows, joins,
 * groups and the constraints people meet first. `postgres.ts` and `mysql.ts`
 * say how each one writes its results and its mistakes.
 */

export type Value = string | number | boolean | null;

export interface Column {
  name: string;
  /** In capitals and with its size: VARCHAR(20). */
  type: string;
  notNull?: boolean;
  primary?: boolean;
  unique?: boolean;
  /** SERIAL or AUTO_INCREMENT: the next number it gives. */
  next?: number;
  default?: string;
  references?: { table: string; column: string };
}

export interface Table {
  columns: Column[];
  rows: Value[][];
}

export type Database = Record<string, Table>;

export type Dialect = "postgres" | "mysql";

/** What went wrong, for each database to say in its own words. `at` is where in the statement. */
export class SqlError extends Error {
  constructor(
    readonly kind:
      | "syntax" | "noTable" | "tableExists" | "noColumn" | "null" | "duplicate" | "badValue" | "tooLong" | "count" | "ambiguous" | "noFunction" | "grouping" | "unsupported" | "division" | "foreign" | "stillReferenced",
    readonly info: { name?: string; table?: string; value?: string; at?: number; columns?: string[] } = {}
  ) {
    super(kind);
  }
}

export interface Result {
  /** Names of the columns, when it gives rows. */
  columns?: string[];
  rows?: Value[][];
  /** Whether each column is a number, to align it. */
  numeric?: boolean[];
  /** Whether each column may be NULL. */
  nullable?: boolean[];
  /** "INSERT 0 2", "CREATE TABLE". */
  tag: string;
  /** Rows changed, and rows it looked at. */
  affected: number;
  matched?: number;
  /** It already existed, or there was nothing to remove. */
  notice?: string;
}

// ---- Reading ------------------------------------------------------------------------

interface Token {
  kind: "word" | "quoted" | "text" | "number" | "sign" | "end";
  text: string;
  at: number;
}

const read = (sql: string, dialect: Dialect): Token[] => {
  const tokens: Token[] = [];
  const pattern = /\s+|--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\]|''|\\[\s\S])*'|"(?:[^"]|"")*"|`[^`]*`|\d+(?:\.\d+)?(?:e[+-]?\d+)?|[A-Za-z_][\w$]*|<>|!=|<=|>=|\|\||::|->>|->|[^\s]/gy;
  for (const m of sql.matchAll(pattern)) {
    const [text] = m;
    const at = m.index!;
    if (/^(\s|--|\/\*)/.test(text) || (text[0] === "#" && dialect === "mysql")) continue;
    if (text[0] === "'" && text.length > 1) tokens.push({ kind: "text", text: text.slice(1, -1).replace(/''/g, "'").replace(/\\(.)/g, dialect === "mysql" ? "$1" : "\\$1"), at });
    else if (text[0] === '"' && text.length > 1) tokens.push({ kind: dialect === "mysql" ? "text" : "quoted", text: text.slice(1, -1).replace(/""/g, '"'), at });
    else if (text[0] === "`" && text.length > 1) tokens.push({ kind: "quoted", text: text.slice(1, -1), at });
    else if (/^\d/.test(text)) tokens.push({ kind: "number", text, at });
    else if (/^[A-Za-z_]/.test(text)) tokens.push({ kind: "word", text, at });
    else tokens.push({ kind: "sign", text, at });
  }
  tokens.push({ kind: "end", text: "", at: sql.length });
  return tokens;
};

type Expr =
  | { do: "value"; value: Value }
  | { do: "column"; table?: string; name: string; at: number }
  | { do: "star"; table?: string }
  | { do: "call"; name: string; args: Expr[]; distinct: boolean; at: number }
  | { do: "op"; op: string; args: Expr[]; at: number }
  | { do: "in"; what: Expr; list: Expr[]; not: boolean }
  | { do: "case"; what?: Expr; when: [Expr, Expr][]; other?: Expr }
  | { do: "cast"; what: Expr; type: string; at: number };

interface Source {
  table: string;
  alias: string;
  at: number;
  /** For the ones that are joined. */
  on?: Expr;
  left?: boolean;
}

interface Select {
  items: { expr: Expr; name?: string; source: string }[];
  distinct: boolean;
  from: Source[];
  where?: Expr;
  group: Expr[];
  having?: Expr;
  order: { expr: Expr; down: boolean }[];
  limit?: Expr;
  offset?: Expr;
}

/** Words that cannot be the name of an alias, because something else begins there. */
const RESERVED = new Set("WHERE GROUP ORDER HAVING LIMIT OFFSET JOIN LEFT RIGHT INNER CROSS FULL ON SET VALUES FROM AS AND OR NOT UNION RETURNING USING SELECT INTO WHEN THEN ELSE END ASC DESC IS IN LIKE BETWEEN".split(" "));
const AGGREGATES = new Set(["count", "sum", "avg", "min", "max", "string_agg", "group_concat"]);

class Parser {
  private at = 0;
  constructor(
    readonly tokens: Token[],
    readonly dialect: Dialect,
    private readonly sql: string
  ) {}

  get now(): Token {
    return this.tokens[this.at];
  }
  wrong(t = this.now): never {
    throw new SqlError("syntax", { name: t.text, at: t.at });
  }
  is(...words: string[]): boolean {
    return words.every((w, i) => {
      const t = this.tokens[this.at + i];
      return t && (t.kind === "word" ? t.text.toUpperCase() === w : t.kind === "sign" && t.text === w);
    });
  }
  take(...words: string[]): boolean {
    if (!this.is(...words)) return false;
    this.at += words.length;
    return true;
  }
  need(...words: string[]) {
    for (const w of words) if (!this.take(w)) this.wrong();
  }
  next(): Token {
    return this.tokens[this.at++];
  }
  /** The name of a table or a column. Postgres makes it small unless it is in quotes. */
  name(): string {
    const t = this.next();
    if (t.kind === "quoted") return t.text;
    if (t.kind !== "word") this.wrong(t);
    return this.dialect === "postgres" ? t.text.toLowerCase() : t.text;
  }
  /** "public.users", "app.users": the last part. */
  tableName(): string {
    const first = this.name();
    return this.take(".") ? this.name() : first;
  }
  list<T>(one: () => T): T[] {
    const all = [one()];
    while (this.take(",")) all.push(one());
    return all;
  }
  finish() {
    this.take(";");
    if (this.now.kind !== "end") this.wrong();
  }

  // From the operators that join least to those that join most.
  expr(): Expr {
    return this.binary(["OR"], () => this.binary(["AND"], () => this.not()));
  }
  private binary(ops: string[], inner: () => Expr): Expr {
    let left = inner();
    for (;;) {
      const op = ops.find((o) => this.is(o));
      if (!op) return left;
      const { at } = this.next();
      left = { do: "op", op, args: [left, inner()], at };
    }
  }
  private not(): Expr {
    const { at } = this.now;
    return this.take("NOT") ? { do: "op", op: "NOT", args: [this.not()], at } : this.comparison();
  }
  private comparison(): Expr {
    let left = this.sum();
    for (;;) {
      const { at } = this.now;
      const op = ["=", "<>", "!=", "<=", ">=", "<", ">"].find((o) => this.is(o));
      if (op) {
        this.next();
        left = { do: "op", op: op === "!=" ? "<>" : op, args: [left, this.sum()], at };
      } else if (this.take("IS")) {
        const not = this.take("NOT");
        const value = this.take("NULL") ? null : this.take("TRUE") ? true : this.take("FALSE") ? false : this.wrong();
        const test: Expr = { do: "op", op: "IS", args: [left, { do: "value", value }], at };
        left = not ? { do: "op", op: "NOT", args: [test], at } : test;
      } else {
        const not = this.is("NOT", "LIKE") || this.is("NOT", "ILIKE") || this.is("NOT", "IN") || this.is("NOT", "BETWEEN");
        if (not) this.next();
        const flip = (e: Expr): Expr => (not ? { do: "op", op: "NOT", args: [e], at } : e);
        if (this.take("LIKE")) left = flip({ do: "op", op: "LIKE", args: [left, this.sum()], at });
        else if (this.take("ILIKE")) left = flip({ do: "op", op: "ILIKE", args: [left, this.sum()], at });
        else if (this.take("BETWEEN")) {
          const low = this.sum();
          this.need("AND");
          left = flip({ do: "op", op: "AND", args: [{ do: "op", op: ">=", args: [left, low], at }, { do: "op", op: "<=", args: [left, this.sum()], at }], at });
        } else if (this.take("IN")) {
          this.need("(");
          if (this.is("SELECT")) throw new SqlError("unsupported", { name: "subqueries" });
          left = { do: "in", what: left, list: this.list(() => this.expr()), not };
          this.need(")");
        } else return left;
      }
    }
  }
  private sum(): Expr {
    return this.binary(["+", "-", "||"], () => this.binary(["*", "/", "%"], () => this.unary()));
  }
  private unary(): Expr {
    const { at } = this.now;
    if (this.take("-")) return { do: "op", op: "NEG", args: [this.unary()], at };
    let value = this.primary();
    while (this.take("::")) value = { do: "cast", what: value, type: this.type(), at };
    return value;
  }
  private primary(): Expr {
    const t = this.next();
    if (t.kind === "number") return { do: "value", value: Number(t.text) };
    if (t.kind === "text") return { do: "value", value: t.text };
    if (t.kind === "sign" && t.text === "(") {
      if (this.is("SELECT")) throw new SqlError("unsupported", { name: "subqueries" });
      const e = this.expr();
      this.need(")");
      return e;
    }
    if (t.kind === "sign" && t.text === "*") return { do: "star" };
    if (t.kind !== "word" && t.kind !== "quoted") this.wrong(t);
    const word = t.kind === "word" ? t.text.toUpperCase() : "";
    if (word === "NULL") return { do: "value", value: null };
    if (word === "TRUE" || word === "FALSE") return { do: "value", value: this.dialect === "mysql" ? Number(word === "TRUE") : word === "TRUE" };
    if (["CURRENT_TIMESTAMP", "CURRENT_DATE", "CURRENT_USER", "SESSION_USER", "LOCALTIME"].includes(word)) {
      if (this.take("(")) this.need(")");
      return { do: "call", name: word.toLowerCase(), args: [], distinct: false, at: t.at };
    }
    if (word === "CASE") return this.cases();
    if (word === "CAST" && this.take("(")) {
      const what = this.expr();
      this.need("AS");
      const type = this.type();
      this.need(")");
      return { do: "cast", what, type, at: t.at };
    }
    if (word === "INTERVAL") throw new SqlError("unsupported", { name: "INTERVAL" });
    if (t.kind === "word" && this.take("(")) {
      const distinct = this.take("DISTINCT");
      const args = this.is(")") ? [] : this.list(() => this.expr());
      this.need(")");
      return { do: "call", name: t.text.toLowerCase(), args, distinct, at: t.at };
    }
    if (RESERVED.has(word)) this.wrong(t);
    this.at--;
    const first = this.name();
    if (!this.take(".")) return { do: "column", name: first, at: t.at };
    if (this.take("*")) return { do: "star", table: first };
    return { do: "column", table: first, name: this.name(), at: t.at };
  }
  private cases(): Expr {
    const what = this.is("WHEN") ? undefined : this.expr();
    const when: [Expr, Expr][] = [];
    while (this.take("WHEN")) {
      const test = this.expr();
      this.need("THEN");
      when.push([test, this.expr()]);
    }
    const other = this.take("ELSE") ? this.expr() : undefined;
    this.need("END");
    return { do: "case", what, when, other };
  }

  /** VARCHAR(20), DOUBLE PRECISION, TIMESTAMP WITH TIME ZONE. */
  type(): string {
    const t = this.next();
    if (t.kind !== "word") this.wrong(t);
    let type = t.text.toUpperCase();
    if (this.take("PRECISION")) type += " PRECISION";
    if (type === "CHARACTER" && this.take("VARYING")) type = "VARCHAR";
    if (this.take("(")) {
      type += `(${this.list(() => this.next().text).join(",")})`;
      this.need(")");
    }
    if (this.take("WITH", "TIME", "ZONE")) type += "TZ";
    this.take("WITHOUT", "TIME", "ZONE");
    this.take("UNSIGNED");
    return type;
  }

  select(): Select {
    const distinct = this.take("DISTINCT");
    const items = this.list(() => {
      const start = this.now.at;
      const expr = this.expr();
      const source = this.sql.slice(start, this.now.at).trim();
      if (this.take("AS")) return { expr, source, name: this.now.kind === "text" ? this.next().text : this.name() };
      const { kind, text } = this.now;
      return kind === "quoted" || (kind === "word" && !RESERVED.has(text.toUpperCase())) ? { expr, source, name: this.name() } : { expr, source };
    });
    const from: Source[] = [];
    const source = (): Source => {
      if (this.is("(")) throw new SqlError("unsupported", { name: "subqueries" });
      const { at } = this.now;
      const table = this.tableName();
      const { kind, text } = this.now;
      const named = this.take("AS") || kind === "quoted" || (kind === "word" && !RESERVED.has(text.toUpperCase()));
      return { table, alias: named ? this.name() : table, at };
    };
    if (this.take("FROM")) {
      from.push(...this.list(source));
      for (;;) {
        const left = this.take("LEFT");
        if (left) this.take("OUTER");
        if (this.is("RIGHT") || this.is("FULL")) throw new SqlError("unsupported", { name: `${this.now.text.toUpperCase()} JOIN` });
        const cross = !left && this.take("CROSS");
        if (!left && !cross) this.take("INNER");
        if (!this.take("JOIN")) {
          if (left || cross) this.wrong();
          break;
        }
        const s = source();
        if (this.take("ON")) s.on = this.expr();
        else if (this.take("USING")) {
          this.need("(");
          const { at } = this.now;
          const column = this.name();
          this.need(")");
          s.on = { do: "op", op: "=", args: [{ do: "column", table: from[0].alias, name: column, at }, { do: "column", table: s.alias, name: column, at }], at };
        } else if (!cross) this.wrong();
        from.push({ ...s, left });
      }
    }
    const where = this.take("WHERE") ? this.expr() : undefined;
    const group = this.take("GROUP", "BY") ? this.list(() => this.expr()) : [];
    const having = this.take("HAVING") ? this.expr() : undefined;
    const order = this.take("ORDER", "BY") ? this.list(() => {
      const expr = this.expr();
      const down = this.take("DESC");
      if (!down) this.take("ASC");
      if (this.take("NULLS")) this.next();
      return { expr, down };
    }) : [];
    let limit = this.take("LIMIT") ? this.expr() : undefined;
    let offset = this.take("OFFSET") ? this.expr() : undefined;
    // MySQL's LIMIT skip, count.
    if (limit && this.take(",")) [offset, limit] = [limit, this.expr()];
    if (this.is("UNION")) throw new SqlError("unsupported", { name: "UNION" });
    return { items, distinct, from, where, group, having, order, limit, offset };
  }
}

// ---- Values ---------------------------------------------------------------------------

export const isNumber = (type: string) => /^(SMALL|BIG|TINY|MEDIUM)?(INT|INTEGER|SERIAL)\b|^INT[248]?\b|^(NUMERIC|DECIMAL|REAL|DOUBLE|FLOAT|MONEY)/.test(type);
/** Digits after the point: 2 for NUMERIC(10,2). */
const scaleOf = (type: string): number | undefined => {
  const size = type.match(/^(?:NUMERIC|DECIMAL)\s*\(\s*\d+\s*(?:,\s*(\d+)\s*)?\)/);
  return size ? Number(size[1] ?? 0) : undefined;
};
/** A number with all its digits. Averages are fractions, and a third has more digits than a number here keeps. */
const digits = (n: number, scale: number): string => {
  if (scale <= 6) return n.toFixed(scale);
  for (let q = 1; q <= 2000; q++) {
    const p = n * q * 100;
    if (Math.abs(p - Math.round(p)) > 1e-7 * Math.max(1, Math.abs(n))) continue;
    const [top, bottom] = [BigInt(Math.round(Math.abs(p))) * 10n ** BigInt(scale), BigInt(q * 100)];
    const text = String((top * 2n + bottom) / (bottom * 2n)).padStart(scale + 1, "0");
    return `${n < 0 ? "-" : ""}${text.slice(0, -scale)}.${text.slice(-scale)}`;
  }
  return n.toFixed(scale);
};
/** The rows of a table as they are shown: 9.5 in a NUMERIC(10,2) is 9.50. */
export const written = ({ columns, rows }: Table): Value[][] => {
  const scales = columns.map((c) => scaleOf(c.type));
  return rows.map((r) => r.map((v, i) => (typeof v === "number" && scales[i] !== undefined ? digits(v, scales[i]!) : v)));
};
const isWhole = (type: string) => /INT|SERIAL/.test(type);
const isBoolean = (type: string) => /^BOOL/.test(type);

/** Seconds, or whole days for a DATE. */
const stamp = (d: Date, type = "TIMESTAMP") => {
  const text = d.toISOString();
  return /^DATE$/.test(type) ? text.slice(0, 10) : `${text.slice(0, 10)} ${text.slice(11, 19)}`;
};

/** A value as a column keeps it. */
const fit = (value: Value, type: string, dialect: Dialect, column = ""): Value => {
  if (value === null) return null;
  const bad = () => {
    throw new SqlError("badValue", { name: column, value: String(value), table: type });
  };
  if (isBoolean(type)) {
    if (dialect === "mysql") return Number(value === true || Number(value) !== 0);
    if (typeof value === "boolean") return value;
    return /^(t|true|yes|on|1)$/i.test(String(value)) ? true : /^(f|false|no|off|0)$/i.test(String(value)) ? false : bad();
  }
  if (isNumber(type)) {
    const n = typeof value === "boolean" ? Number(value) : Number(String(value).trim() || NaN);
    if (Number.isNaN(n)) bad();
    const digits = type.match(/\(\d+,(\d+)\)/)?.[1];
    return isWhole(type) ? Math.round(n) : digits ? Number(n.toFixed(Number(digits))) : n;
  }
  if (/^(DATE|TIMESTAMP|DATETIME)/.test(type)) {
    const at = new Date(/^\d{4}-\d\d-\d\d/.test(String(value)) ? `${String(value).replace(" ", "T").replace(/^(\d{4}-\d\d-\d\d)$/, "$1T00:00:00").replace(/Z?$/, "Z")}` : NaN);
    return Number.isNaN(at.getTime()) ? bad() : stamp(at, type);
  }
  const text = typeof value === "boolean" ? (value ? "true" : "false") : String(value);
  const size = Number(type.match(/^(?:VAR)?CHAR\((\d+)\)/)?.[1] ?? Infinity);
  if (text.length > size) throw new SqlError("tooLong", { name: column, value: String(size) });
  return text;
};

const same = (a: Value, b: Value) => (typeof a === typeof b ? a === b : String(a) === String(b));
const compare = (a: Value, b: Value): number => {
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : Number(a > b);
  return Number(a) - Number(b) || (Number.isNaN(Number(a)) || Number.isNaN(Number(b)) ? String(a).localeCompare(String(b)) : 0);
};

/** What a session knows, for current_user and the like. */
export interface Who {
  user: string;
  database: string;
  version: string;
}

/** The rows a name can come from: each source, with its place in the joined row. */
interface Scope {
  sources: { alias: string; columns: Column[]; from: number }[];
}

const locate = (scope: Scope, e: Extract<Expr, { do: "column" }>, dialect: Dialect): { index: number; column: Column } => {
  const equal = (a: string, b: string) => (dialect === "mysql" ? a.toLowerCase() === b.toLowerCase() : a === b);
  const found = scope.sources.filter((s) => e.table === undefined || equal(s.alias, e.table)).flatMap((s) => s.columns.map((column, i) => ({ index: s.from + i, column }))).filter((x) => equal(x.column.name, e.name));
  if (found.length > 1) throw new SqlError("ambiguous", { name: e.name, at: e.at });
  if (found.length === 0) throw new SqlError("noColumn", { name: e.table ? `${e.table}.${e.name}` : e.name, at: e.at });
  return found[0];
};

class Evaluator {
  constructor(
    private readonly scope: Scope,
    private readonly dialect: Dialect,
    private readonly who: Who
  ) {}

  /** @param rows the group, when there is one: what count and sum look at. */
  value(e: Expr, row: Value[], rows?: Value[][]): Value {
    switch (e.do) {
      case "value":
        return e.value;
      case "star":
        return null;
      case "column":
        return row[locate(this.scope, e, this.dialect).index] ?? null;
      case "in": {
        const what = this.value(e.what, row, rows);
        if (what === null) return null;
        return e.list.some((x) => same(what, this.value(x, row, rows))) !== e.not;
      }
      case "case": {
        const what = e.what && this.value(e.what, row, rows);
        const hit = e.when.find(([test]) => (e.what ? same(this.value(test, row, rows), what!) : this.value(test, row, rows) === true || this.value(test, row, rows) === 1));
        return hit ? this.value(hit[1], row, rows) : e.other ? this.value(e.other, row, rows) : null;
      }
      case "cast":
        try {
          return fit(this.value(e.what, row, rows), e.type, this.dialect);
        } catch (x) {
          throw x instanceof SqlError ? new SqlError(x.kind, { ...x.info, at: e.at }) : x;
        }
      case "call":
        return AGGREGATES.has(e.name) ? this.aggregate(e, rows ?? [row]) : this.call(e, row, rows);
      case "op":
        return this.operate(e, row, rows);
    }
  }

  private operate({ op, args, at }: Extract<Expr, { do: "op" }>, row: Value[], rows?: Value[][]): Value {
    const [a, b] = args.map((x) => this.value(x, row, rows));
    const yes = (v: Value) => v === true || (typeof v === "number" && v !== 0);
    switch (op) {
      case "AND":
        return (a !== null && !yes(a)) || (b !== null && !yes(b)) ? false : a === null || b === null ? null : true;
      case "OR":
        return yes(a) || yes(b) ? true : a === null || b === null ? null : false;
      case "NOT":
        return a === null ? null : !yes(a);
      case "IS":
        return a === b;
    }
    if (a === null || (args.length > 1 && b === null)) return null;
    switch (op) {
      case "NEG":
        return -Number(a);
      case "+":
        return Number(a) + Number(b);
      case "-":
        return Number(a) - Number(b);
      case "*":
        return Number(a) * Number(b);
      case "/":
        if (Number(b) === 0) {
          if (this.dialect === "mysql") return null;
          throw new SqlError("division", { at });
        }
        // Postgres divides whole numbers into whole numbers.
        return this.dialect === "postgres" && Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(Number(a) / Number(b)) : Number(a) / Number(b);
      case "%":
        return Number(a) % Number(b);
      case "||":
        return this.dialect === "mysql" ? yes(a) || yes(b!) : `${a}${b}`;
      case "LIKE":
      case "ILIKE": {
        const pattern = String(b).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, "[\\s\\S]*").replace(/_/g, "[\\s\\S]");
        return new RegExp(`^${pattern}$`, op === "ILIKE" || this.dialect === "mysql" ? "i" : "").test(String(a));
      }
      case "=":
        return this.dialect === "mysql" && typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : same(a, b);
      case "<>":
        return !same(a, b);
      case "<":
        return compare(a, b) < 0;
      case ">":
        return compare(a, b) > 0;
      case "<=":
        return compare(a, b) <= 0;
      default:
        return compare(a, b) >= 0;
    }
  }

  private aggregate({ name, args, distinct }: Extract<Expr, { do: "call" }>, rows: Value[][]): Value {
    if (name === "count" && args[0]?.do === "star") return rows.length;
    let values = rows.map((r) => this.value(args[0], r)).filter((v) => v !== null);
    if (distinct) values = [...new Set(values)];
    if (name === "count") return values.length;
    if (values.length === 0) return null;
    const total = () => values.reduce<number>((n, v) => n + Number(v), 0);
    if (name === "sum") return Number(total().toFixed(6));
    if (name === "avg") return Number((total() / values.length).toFixed(this.dialect === "mysql" ? 4 : 16));
    if (name === "min" || name === "max") return values.reduce((best, v) => (compare(v, best) * (name === "min" ? 1 : -1) < 0 ? v : best));
    return values.join(args[1] ? String(this.value(args[1], rows[0])) : ",");
  }

  private call({ name, args, at }: Extract<Expr, { do: "call" }>, row: Value[], rows?: Value[][]): Value {
    const v = args.map((x) => this.value(x, row, rows));
    const text = (n: number) => String(v[n] ?? "");
    const known: Record<string, () => Value> = {
      upper: () => (v[0] === null ? null : text(0).toUpperCase()),
      lower: () => (v[0] === null ? null : text(0).toLowerCase()),
      length: () => (v[0] === null ? null : text(0).length),
      trim: () => (v[0] === null ? null : text(0).trim()),
      concat: () => v.map((x) => x ?? "").join(""),
      substring: () => text(0).substr(Number(v[1] ?? 1) - 1, v[2] === undefined ? undefined : Number(v[2])),
      replace: () => text(0).split(text(1)).join(text(2)),
      coalesce: () => v.find((x) => x !== null) ?? null,
      ifnull: () => v[0] ?? v[1],
      nullif: () => (same(v[0], v[1]) ? null : v[0]),
      round: () => (v[0] === null ? null : Number(Number(v[0]).toFixed(Number(v[1] ?? 0)))),
      abs: () => (v[0] === null ? null : Math.abs(Number(v[0]))),
      floor: () => Math.floor(Number(v[0])),
      ceil: () => Math.ceil(Number(v[0])),
      random: () => Math.random(),
      now: () => stamp(new Date()),
      current_timestamp: () => stamp(new Date()),
      current_date: () => stamp(new Date(), "DATE"),
      current_user: () => this.who.user,
      session_user: () => this.who.user,
      user: () => this.who.user,
      current_database: () => this.who.database,
      database: () => this.who.database || null,
      version: () => this.who.version,
      pg_sleep: () => "",
      sleep: () => 0,
      gen_random_uuid: () => crypto.randomUUID(),
      uuid: () => crypto.randomUUID(),
    };
    if (!Object.hasOwn(known, name)) throw new SqlError("noFunction", { name: `${name}(${v.map((x) => (typeof x === "number" ? "integer" : "unknown")).join(", ")})`, at });
    return known[name]();
  }
}

const hasAggregate = (e: Expr): boolean =>
  e.do === "call" ? AGGREGATES.has(e.name) || e.args.some(hasAggregate) : e.do === "op" ? e.args.some(hasAggregate) : e.do === "cast" ? hasAggregate(e.what) : e.do === "case" ? e.when.some(([a, b]) => hasAggregate(a) || hasAggregate(b)) : false;

// ---- Doing ----------------------------------------------------------------------------

const KNOWN = new Set("SELECT INSERT UPDATE DELETE CREATE DROP ALTER TRUNCATE".split(" "));
/** Real statements that are left out, to tell them from what is badly written. */
const REAL = new Set("WITH GRANT REVOKE EXPLAIN ANALYZE VACUUM COPY MERGE CALL DO LOCK COMMENT REINDEX CLUSTER PREPARE EXECUTE LISTEN NOTIFY FLUSH LOAD REPLACE OPTIMIZE KILL".split(" "));

/** What a statement may be written with that this engine cannot read. */
const LEFT_OUT: [name: string, pattern: RegExp][] = [
  ["CREATE TABLE ... AS", /^\s*CREATE\s+(TEMP\w*\s+)?TABLE\s+(IF\s+NOT\s+EXISTS\s+)?\S+\s+AS\b/i],
  ["window functions", /\)\s*OVER\s*[(\w]/i],
  ["EXTRACT", /\bEXTRACT\s*\(/i],
  ["ON CONFLICT", /\bON\s+CONFLICT\b/i],
  ["ON DUPLICATE KEY", /\bON\s+DUPLICATE\s+KEY\b/i],
  ["FILTER", /\)\s*FILTER\s*\(/i],
  ["INTERSECT and EXCEPT", /\b(INTERSECT|EXCEPT)\b/i],
  ["subqueries", /\(\s*SELECT\b/i],
  ["arrays", /\bARRAY\s*\[/i],
];

/** Run one statement. The database changes in place, and only when nothing was wrong. */
export const execute = (db: Database, sql: string, dialect: Dialect, who: Who): Result => {
  try {
    return perform(db, sql, dialect, who);
  } catch (e) {
    // It is not badly written: do not let anyone look for a mistake there is not.
    const found = e instanceof SqlError && e.kind === "syntax" && LEFT_OUT.find(([, pattern]) => pattern.test(sql.replace(/'(?:[^']|'')*'/g, "''")));
    if (found) throw new SqlError("unsupported", { name: found[0] });
    throw e;
  }
};

const perform = (db: Database, sql: string, dialect: Dialect, who: Who): Result => {
  const p = new Parser(read(sql, dialect), dialect, sql);
  const first = p.now.text.toUpperCase();
  if (!KNOWN.has(first)) {
    if (REAL.has(first)) throw new SqlError("unsupported", { name: first });
    p.wrong();
  }
  p.next();
  const run = new Statement(db, p, dialect, who);
  switch (first) {
    case "SELECT":
      return run.select();
    case "INSERT":
      return run.insert();
    case "UPDATE":
      return run.update();
    case "DELETE":
      return run.remove();
    case "TRUNCATE":
      return run.truncate();
    case "CREATE":
      return run.create();
    case "DROP":
      return run.drop();
    default:
      return run.alter();
  }
};

class Statement {
  constructor(
    private readonly db: Database,
    private readonly p: Parser,
    private readonly dialect: Dialect,
    private readonly who: Who
  ) {}

  private table(name: string, at: number): Table {
    const found = Object.hasOwn(this.db, name) ? this.db[name] : undefined;
    if (!found) throw new SqlError("noTable", { name, at });
    return found;
  }

  private evaluator(...sources: Scope["sources"]) {
    return new Evaluator({ sources }, this.dialect, this.who);
  }

  // ---- SELECT ----

  select(): Result {
    const q = this.p.select();
    this.p.finish();
    return this.query(q);
  }

  private query(q: Select): Result {
    const scope: Scope = { sources: [] };
    let width = 0;
    let rows: Value[][] = [[]];
    const look = new Evaluator(scope, this.dialect, this.who);
    for (const s of q.from) {
      const { columns, rows: own } = this.table(s.table, s.at);
      scope.sources.push({ alias: s.alias, columns, from: width });
      width += columns.length;
      const { on } = s;
      rows = rows.flatMap((left) => {
        const joined = own.map((r) => [...left, ...r]).filter((r) => !on || look.value(on, r) === true || look.value(on, r) === 1);
        return joined.length === 0 && s.left ? [[...left, ...columns.map(() => null)]] : joined;
      });
    }
    const yes = (e: Expr, row: Value[], group?: Value[][]) => [true, 1].includes(look.value(e, row, group) as true);
    this.check(q, look, width);
    if (q.where) rows = rows.filter((r) => yes(q.where!, r));

    // * becomes every column.
    const items = q.items.flatMap(({ expr, name, source }): { expr: Expr; name: string }[] => {
      if (expr.do !== "star") return [{ expr, name: name ?? (this.dialect === "mysql" && expr.do !== "column" ? source.replace(/^'(.*)'$/, "$1") : this.title(expr)) }];
      const wanted = scope.sources.filter((s) => expr.table === undefined || s.alias === expr.table);
      if (wanted.length === 0) throw new SqlError(q.from.length === 0 ? "syntax" : "noTable", { name: expr.table ?? "*", at: 0 });
      return wanted.flatMap((s) => s.columns.map((c) => ({ expr: { do: "column", table: s.alias, name: c.name, at: 0 }, name: c.name })));
    });
    /** ORDER BY and GROUP BY may use the number or the new name of a column. */
    const resolve = (e: Expr): Expr => {
      if (e.do === "value" && typeof e.value === "number") return items[e.value - 1]?.expr ?? e;
      return (e.do === "column" && !e.table && items.find((i) => i.name === e.name)?.expr) || e;
    };

    const group = q.group.map(resolve);
    const grouped = group.length > 0 || items.some((i) => hasAggregate(i.expr)) || !!q.having;
    let sets: { row: Value[]; rows?: Value[][] }[];
    if (grouped) {
      const loose = items.map((i) => i.expr).find((e) => e.do === "column" && !group.some((g) => g.do === "column" && g.name === e.name));
      if (loose && loose.do === "column" && this.dialect === "postgres") throw new SqlError("grouping", { name: `${loose.table ?? scope.sources[0].alias}.${loose.name}`, at: loose.at });
      const found = new Map<string, Value[][]>();
      for (const r of rows) {
        const key = JSON.stringify(group.map((g) => look.value(g, r)));
        found.set(key, [...(found.get(key) ?? []), r]);
      }
      if (group.length === 0 && found.size === 0) found.set("", []);
      sets = [...found.values()].map((list) => ({ row: list[0] ?? Array(width).fill(null), rows: list }));
      if (q.having) sets = sets.filter((s) => yes(q.having!, s.row, s.rows));
    } else sets = rows.map((row) => ({ row }));

    const order = q.order.map((o) => ({ ...o, expr: resolve(o.expr) }));
    if (order.length > 0) {
      const keys = new Map(sets.map((s) => [s, order.map((o) => look.value(o.expr, s.row, s.rows))]));
      // Where the ones without a value go: Postgres puts them last, MySQL first.
      const nothing = this.dialect === "postgres" ? 1 : -1;
      sets.sort((a, b) => {
        for (const [i, o] of order.entries()) {
          const [x, y] = [keys.get(a)![i], keys.get(b)![i]];
          const by = x === null || y === null ? (x === y ? 0 : x === null ? nothing : -nothing) : compare(x, y);
          if (by !== 0) return o.down ? -by : by;
        }
        return 0;
      });
    }
    let result = sets.map((s) => items.map((i) => look.value(i.expr, s.row, s.rows)));
    if (q.distinct) result = [...new Map(result.map((r) => [JSON.stringify(r), r])).values()];
    const from = q.offset ? Number(look.value(q.offset, [])) : 0;
    result = result.slice(from, q.limit ? from + Number(look.value(q.limit, [])) : undefined);
    const scales = items.map((i) => this.scale(scope, i.expr));
    const numeric = items.map((i, n) => (i.expr.do === "column" ? isNumber(locate(scope, i.expr, this.dialect).column.type) : result.some((r) => typeof r[n] === "number")));
    const nullable = items.map(({ expr: e }) => {
      if (e.do !== "column") return e.do !== "value" && !(e.do === "call" && e.name === "count");
      const { column } = locate(scope, e, this.dialect);
      return !column.notNull && !column.primary;
    });
    return { columns: items.map((i) => i.name), nullable, rows: result.map((r) => r.map((v, n) => (typeof v === "number" && scales[n] !== undefined ? digits(v, scales[n]!) : v))), numeric, tag: `SELECT ${result.length}`, affected: result.length };
  }

  /** How many digits after the point an expression shows, when that does not depend on its value. */
  private scale(scope: Scope, e: Expr): number | undefined {
    const most = (list: Expr[]) => {
      const known = list.map((x) => this.scale(scope, x)).filter((n) => n !== undefined);
      return known.length ? Math.max(...known) : undefined;
    };
    if (e.do === "column") return scaleOf(locate(scope, e, this.dialect).column.type);
    if (e.do === "cast") return scaleOf(e.type);
    if (e.do === "op" && ["+", "-", "*"].includes(e.op)) return most(e.args);
    if (e.do !== "call") return undefined;
    if (e.name === "avg") return this.dialect === "postgres" ? 16 : (most(e.args) ?? 0) + 4;
    if (e.name === "round") return e.args[1]?.do === "value" ? Number(e.args[1].value) : undefined;
    return ["sum", "min", "max", "coalesce", "ifnull", "abs"].includes(e.name) ? most(e.args) : undefined;
  }

  /** Find the names that do not exist also when there are no rows. */
  private check(q: Select, look: Evaluator, width: number) {
    const empty = Array<Value>(width).fill(null);
    for (const e of [...q.items.map((i) => i.expr), ...(q.where ? [q.where] : [])]) if (e.do !== "star" && !hasAggregate(e)) look.value(e, empty);
  }

  private title(e: Expr): string {
    if (e.do === "column") return e.name;
    return e.do === "call" ? e.name : e.do === "case" ? "case" : e.do === "cast" ? this.title(e.what) : "?column?";
  }

  private returning(name: string, rows: Value[][]): Pick<Result, "columns" | "rows" | "numeric"> {
    if (!this.p.take("RETURNING")) return {};
    const { items } = this.p.select();
    const { columns } = this.db[name];
    const chosen = items.flatMap((i) => (i.expr.do === "star" ? columns.map((c) => c.name) : [this.title(i.expr)]));
    const at = chosen.map((c) => columns.findIndex((x) => x.name === c));
    return { columns: chosen, rows: written({ columns, rows }).map((r) => at.map((i) => r[i] ?? null)), numeric: at.map((i) => isNumber(columns[i]?.type ?? "")) };
  }

  // ---- Changing rows ----

  /** Whether a row may be in a table. `self` is the row it takes the place of. */
  private verify(name: string, { columns, rows }: Table, row: Value[], self?: Value[]) {
    columns.forEach((c, i) => {
      if (row[i] === null) {
        if (c.notNull || c.primary) throw new SqlError("null", { name: c.name, table: name, value: row.map((v) => (v === null ? "null" : typeof v === "boolean" ? (v ? "t" : "f") : v)).join(", ") });
        return;
      }
      if ((c.primary || c.unique) && rows.some((r) => r !== self && same(r[i], row[i]))) throw new SqlError("duplicate", { name: c.name, table: name, value: String(row[i]), columns: [c.primary ? "primary" : "unique"] });
      const other = c.references && this.db[c.references.table];
      if (c.references && other) {
        const at = other.columns.findIndex((x) => x.name === c.references!.column);
        if (!other.rows.some((r) => same(r[at], row[i]))) throw new SqlError("foreign", { name: c.name, table: name, value: String(row[i]), columns: [c.references.table, c.references.column] });
      }
    });
  }

  /** Rows of other tables that point to one that goes. */
  private pointed(name: string, table: Table, gone: Value[][]) {
    for (const [other, t] of Object.entries(this.db)) {
      t.columns.forEach((c, i) => {
        if (c.references?.table !== name) return;
        const at = table.columns.findIndex((x) => x.name === c.references!.column);
        const hit = gone.find((g) => t.rows.some((r) => r[i] !== null && same(r[i], g[at])));
        if (hit) throw new SqlError("stillReferenced", { name: c.name, table: name, value: String(hit[at]), columns: [other, c.references!.column] });
      });
    }
  }

  private default(c: Column): Value {
    if (c.next !== undefined) return c.next++;
    if (c.default === undefined) return null;
    const p = new Parser(read(c.default, this.dialect), this.dialect, c.default);
    return fit(this.evaluator().value(p.expr(), []), c.type, this.dialect, c.name);
  }

  insert(): Result {
    const { p } = this;
    const ignore = p.take("IGNORE");
    p.need("INTO");
    const { at } = p.now;
    const name = p.tableName();
    const table = this.table(name, at);
    let into = table.columns.map((_, i) => i);
    if (p.take("(")) {
      into = p.list(() => {
        const t = p.now;
        const column = p.name();
        const i = table.columns.findIndex((c) => (this.dialect === "mysql" ? c.name.toLowerCase() === column.toLowerCase() : c.name === column));
        if (i < 0) throw new SqlError("noColumn", { name: column, table: name, at: t.at });
        return i;
      });
      p.need(")");
    }
    const look = this.evaluator();
    let given: (Value | undefined)[][];
    const saved = table.columns.map((c) => c.next);
    if (p.take("SELECT")) given = this.query(p.select()).rows!;
    else if (p.take("DEFAULT", "VALUES")) given = [[]];
    else {
      if (!p.take("VALUES")) p.wrong();
      given = p.list(() => {
        p.need("(");
        const row = p.list(() => (p.take("DEFAULT") ? undefined : { at: p.now.at, value: look.value(p.expr(), []) }));
        p.need(")");
        if (row.length > into.length || (row.length < into.length && (this.dialect === "mysql" || into.length !== table.columns.length))) throw new SqlError("count", { name: row.length > into.length ? "expressions" : "columns", at: row[into.length]?.at ?? at });
        return row.map((x, i) => {
          if (x === undefined) return undefined;
          try {
            return fit(x.value, table.columns[into[i]].type, this.dialect, table.columns[into[i]].name);
          } catch (e) {
            throw e instanceof SqlError ? new SqlError(e.kind, { ...e.info, at: x.at }) : e;
          }
        });
      });
    }
    const quiet = ignore || (p.take("ON", "CONFLICT") && (p.take("(") ? (p.name(), p.need(")"), true) : true) && (p.need("DO", "NOTHING"), true));
    const added: Value[][] = [];
    try {
      for (const values of given) {
        const row = table.columns.map((c, i) => {
          const n = into.indexOf(i);
          const value = n < 0 || n >= values.length ? undefined : values[n];
          // AUTO_INCREMENT also takes NULL to mean "the next one".
          if (value === undefined || (value === null && c.next !== undefined && this.dialect === "mysql")) return this.default(c);
          if (c.next !== undefined && this.dialect === "mysql" && Number(value) >= c.next) c.next = Number(value) + 1;
          return value;
        });
        try {
          this.verify(name, { ...table, rows: [...table.rows, ...added] }, row);
        } catch (e) {
          if (quiet && e instanceof SqlError && e.kind === "duplicate") continue;
          throw e;
        }
        added.push(row);
      }
      const back = this.returning(name, added);
      p.finish();
      table.rows.push(...added);
      return { ...back, tag: `INSERT 0 ${added.length}`, affected: added.length };
    } catch (e) {
      // Postgres does not give back the numbers of a sequence; what was badly written took none.
      if (e instanceof SqlError && e.kind === "syntax") table.columns.forEach((c, i) => (c.next = saved[i]));
      throw e;
    }
  }

  update(): Result {
    const { p } = this;
    const { at } = p.now;
    const name = p.tableName();
    const table = this.table(name, at);
    p.need("SET");
    const changes = p.list(() => {
      const t = p.now;
      const column = p.name();
      const i = table.columns.findIndex((c) => c.name === column);
      if (i < 0) throw new SqlError("noColumn", { name: column, table: name, at: t.at });
      p.need("=");
      return { i, expr: p.expr() };
    });
    const look = this.evaluator({ alias: name, columns: table.columns, from: 0 });
    const where = p.take("WHERE") ? p.expr() : undefined;
    const hit = table.rows.filter((r) => !where || [true, 1].includes(look.value(where, r) as true));
    if (where) look.value(where, table.columns.map(() => null));
    const now = new Map(hit.map((r) => [r, r.map((v, i) => {
      const change = changes.find((c) => c.i === i);
      return change ? fit(look.value(change.expr, r), table.columns[i].type, this.dialect, table.columns[i].name) : v;
    })]));
    const next = table.rows.map((r) => now.get(r) ?? r);
    for (const r of now.values()) this.verify(name, { ...table, rows: next }, r, r);
    const back = this.returning(name, [...now.values()]);
    p.finish();
    const changed = hit.filter((r) => JSON.stringify(r) !== JSON.stringify(now.get(r))).length;
    table.rows = next;
    return { ...back, tag: `UPDATE ${hit.length}`, affected: changed, matched: hit.length };
  }

  remove(): Result {
    const { p } = this;
    p.need("FROM");
    const { at } = p.now;
    const name = p.tableName();
    const table = this.table(name, at);
    const look = this.evaluator({ alias: name, columns: table.columns, from: 0 });
    const where = p.take("WHERE") ? p.expr() : undefined;
    if (where) look.value(where, table.columns.map(() => null));
    const gone = table.rows.filter((r) => !where || [true, 1].includes(look.value(where, r) as true));
    this.pointed(name, table, gone);
    const back = this.returning(name, gone);
    p.finish();
    table.rows = table.rows.filter((r) => !gone.includes(r));
    return { ...back, tag: `DELETE ${gone.length}`, affected: gone.length };
  }

  truncate(): Result {
    this.p.take("TABLE");
    const { at } = this.p.now;
    const table = this.table(this.p.tableName(), at);
    this.p.take("RESTART", "IDENTITY");
    this.p.take("CASCADE");
    this.p.finish();
    table.rows = [];
    if (this.dialect === "mysql") for (const c of table.columns) if (c.next !== undefined) c.next = 1;
    return { tag: "TRUNCATE TABLE", affected: 0 };
  }

  // ---- Tables ----

  private column(): Column {
    const { p } = this;
    const c: Column = { name: p.name(), type: p.type() };
    if (/SERIAL/.test(c.type)) Object.assign(c, { type: c.type.replace("SERIAL", "INTEGER").replace("BIGINTEGER", "BIGINT"), next: 1, notNull: true });
    for (;;) {
      if (p.take("PRIMARY", "KEY")) c.primary = true;
      else if (p.take("NOT", "NULL")) c.notNull = true;
      else if (p.take("NULL")) c.notNull = undefined;
      else if (p.take("UNIQUE")) c.unique = true;
      else if (p.take("AUTO_INCREMENT")) c.next = 1;
      else if (p.take("GENERATED")) {
        if (!p.take("ALWAYS")) p.need("BY", "DEFAULT");
        p.need("AS", "IDENTITY");
        Object.assign(c, { next: 1, notNull: true });
      } else if (p.take("DEFAULT")) {
        const from = p.now.at;
        p.expr();
        c.default = this.text(from);
      } else if (p.take("REFERENCES")) c.references = this.reference();
      else if (p.take("ON", "UPDATE")) p.expr();
      else if (p.is("CHECK") || p.is("COLLATE")) throw new SqlError("unsupported", { name: p.now.text.toUpperCase() });
      else return c;
    }
  }
  /** What was written from there to here. */
  private text(from: number): string {
    const inside = this.p.tokens.filter((t) => t.at >= from && t.at < this.p.now.at);
    return inside.map((t) => (t.kind === "text" ? `'${t.text.replace(/'/g, "''")}'` : t.text)).join(" ").replace(/ \( ?/g, "(").replace(/ \)/g, ")");
  }
  private reference(): NonNullable<Column["references"]> {
    const { p } = this;
    const { at } = p.now;
    const table = p.tableName();
    this.table(table, at);
    let column = this.db[table].columns.find((c) => c.primary)?.name ?? "id";
    if (p.take("(")) {
      column = p.name();
      p.need(")");
    }
    while (p.take("ON")) {
      p.next();
      if (!p.take("SET", "NULL") && !p.take("NO", "ACTION")) p.next();
    }
    return { table, column };
  }

  create(): Result {
    const { p } = this;
    p.take("TEMPORARY");
    if (!p.is("TABLE") && !p.is("UNIQUE") && !p.is("INDEX")) {
      const real = /^(VIEW|FUNCTION|TRIGGER|TYPE|EXTENSION|SCHEMA|SEQUENCE|PROCEDURE|MATERIALIZED|OR|EVENT)$/i.test(p.now.text);
      if (!real) p.wrong();
      throw new SqlError("unsupported", { name: `CREATE ${p.now.text.toUpperCase()}` });
    }
    if (!p.take("TABLE")) return this.index();
    const quiet = p.take("IF", "NOT", "EXISTS");
    const name = p.tableName();
    p.need("(");
    const columns: Column[] = [];
    const many = (mark: (c: Column) => void) => {
      p.need("(");
      const { at } = p.now;
      const names = p.list(() => p.name());
      p.need(")");
      // A key of several columns is kept, but only a single one is watched.
      for (const n of names) {
        const c = columns.find((x) => x.name === n);
        if (!c) throw new SqlError("noColumn", { name: n, at });
        if (names.length === 1) mark(c);
        else c.notNull = true;
      }
      return names;
    };
    p.list(() => {
      if (p.take("CONSTRAINT")) p.name();
      if (p.take("PRIMARY", "KEY")) many((c) => (c.primary = true));
      else if (p.take("UNIQUE")) {
        p.take("KEY");
        if (!p.is("(")) p.name();
        many((c) => (c.unique = true));
      } else if (p.take("FOREIGN", "KEY")) {
        const [own] = many(() => {});
        p.need("REFERENCES");
        columns.find((c) => c.name === own)!.references = this.reference();
      } else if (p.take("INDEX") || p.take("KEY")) {
        if (!p.is("(")) p.name();
        many(() => {});
      } else if (p.is("CHECK")) throw new SqlError("unsupported", { name: "CHECK" });
      else columns.push(this.column());
    });
    p.need(")");
    // ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    if (this.dialect === "mysql") while (p.now.kind !== "end" && !p.is(";")) p.next();
    p.finish();
    if (Object.hasOwn(this.db, name)) {
      if (!quiet) throw new SqlError("tableExists", { name });
      return { tag: "CREATE TABLE", affected: 0, notice: `relation "${name}" already exists, skipping` };
    }
    this.db[name] = { columns, rows: [] };
    return { tag: "CREATE TABLE", affected: 0 };
  }

  /** An index changes how fast it is, not what it answers. */
  private index(): Result {
    const { p } = this;
    const unique = p.take("UNIQUE");
    p.need("INDEX");
    p.take("IF", "NOT", "EXISTS");
    if (!p.is("ON")) p.name();
    p.need("ON");
    const { at } = p.now;
    const table = this.table(p.tableName(), at);
    p.need("(");
    const names = p.list(() => {
      const t = p.now;
      const n = p.name();
      if (!p.take("DESC")) p.take("ASC");
      const c = table.columns.find((x) => x.name === n);
      if (!c) throw new SqlError("noColumn", { name: n, at: t.at });
      return c;
    });
    p.need(")");
    p.finish();
    if (unique && names.length === 1) names[0].unique = true;
    return { tag: "CREATE INDEX", affected: 0 };
  }

  drop(): Result {
    const { p } = this;
    if (!p.take("TABLE")) throw new SqlError("unsupported", { name: `DROP ${p.now.text.toUpperCase()}` });
    const quiet = p.take("IF", "EXISTS");
    const names = p.list(() => ({ at: p.now.at, name: p.tableName() }));
    p.take("CASCADE");
    p.finish();
    const missing = names.find((n) => !Object.hasOwn(this.db, n.name));
    if (missing && !quiet) throw new SqlError("noTable", { name: missing.name, value: "table" });
    for (const n of names) delete this.db[n.name];
    return { tag: "DROP TABLE", affected: 0, ...(missing && { notice: `table "${missing.name}" does not exist, skipping` }) };
  }

  alter(): Result {
    const { p } = this;
    p.need("TABLE");
    const { at } = p.now;
    const name = p.tableName();
    const table = this.table(name, at);
    const find = () => {
      const t = p.now;
      const column = p.name();
      const i = table.columns.findIndex((c) => c.name === column);
      if (i < 0) throw new SqlError("noColumn", { name: column, table: name, at: t.at });
      return i;
    };
    if (p.take("ADD")) {
      if (p.is("CONSTRAINT")) throw new SqlError("unsupported", { name: "ADD CONSTRAINT" });
      p.take("COLUMN");
      const c = this.column();
      p.finish();
      if (c.notNull && c.default === undefined && c.next === undefined && table.rows.length > 0) throw new SqlError("null", { name: c.name, table: name });
      table.rows = table.rows.map((r) => [...r, this.default(c)]);
      table.columns.push(c);
    } else if (p.take("DROP")) {
      p.take("COLUMN");
      const i = find();
      p.finish();
      table.columns.splice(i, 1);
      table.rows = table.rows.map((r) => r.filter((_, n) => n !== i));
    } else if (p.take("RENAME", "TO")) {
      const next = p.name();
      p.finish();
      this.db[next] = table;
      delete this.db[name];
    } else if (p.take("RENAME")) {
      p.take("COLUMN");
      const i = find();
      p.need("TO");
      table.columns[i].name = p.name();
      p.finish();
    } else throw new SqlError("unsupported", { name: `ALTER TABLE ... ${p.now.text.toUpperCase()}` });
    return { tag: "ALTER TABLE", affected: 0 };
  }
}

/** Split a script into statements, each with its semicolon. What is left without one comes last, with `open`. */
export const splitStatements = (script: string): { text: string; open: boolean }[] => {
  const list: { text: string; open: boolean }[] = [];
  let from = 0;
  for (const m of script.matchAll(/'(?:[^'\\]|''|\\[\s\S])*'|"(?:[^"]|"")*"|`[^`]*`|--[^\n]*|\/\*[\s\S]*?\*\/|\$\$[\s\S]*?\$\$|;/g)) {
    if (m[0] !== ";") continue;
    list.push({ text: script.slice(from, m.index! + 1), open: false });
    from = m.index! + 1;
  }
  if (script.slice(from).replace(/--[^\n]*/g, "").trim()) list.push({ text: script.slice(from), open: true });
  return list.map((s) => ({ ...s, text: s.text.replace(/^\s+/, "") })).filter((s) => s.text !== ";");
};
