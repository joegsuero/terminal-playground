/** What mongosh does with a line: documents, and the methods of a collection. */

export class ObjectId {
  constructor(readonly hex: string) {}
}
export type Doc = { [field: string]: Json };
export type Json = null | boolean | number | string | Date | ObjectId | RegExp | Json[] | Doc | undefined;
/** Collections by name. */
export type Collections = Record<string, Doc[]>;

/** An error of the shell or of the server: its name and what it says. */
export class MongoError extends Error {
  constructor(
    readonly kind: string,
    text: string
  ) {
    super(text);
  }
}
/** Something real that this playground does not do. */
export class NotHere extends Error {}

let counter = Math.floor(Math.random() * 0xffffff);
const newId = () => new ObjectId(`${Math.floor(Date.now() / 1000).toString(16)}7f3a1c9b2d${(counter = (counter + 1) & 0xffffff).toString(16).padStart(6, "0")}`);

const isDoc = (v: Json): v is Doc => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof ObjectId) && !(v instanceof RegExp);

// ---- Keeping them in a file ---------------------------------------------------------------------

/** As MongoDB writes what JSON has no word for. */
export const pack = (v: Json): unknown =>
  v instanceof ObjectId ? { $oid: v.hex } : v instanceof Date ? { $date: v.toISOString() } : Array.isArray(v) ? v.map(pack) : isDoc(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pack(x)])) : v;
export const unpack = (v: unknown): Json => {
  if (Array.isArray(v)) return v.map(unpack);
  if (typeof v !== "object" || v === null) return v as Json;
  if ("$oid" in v) return new ObjectId(String(v.$oid));
  if ("$date" in v) return new Date(String(v.$date));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unpack(x)]));
};

// ---- Showing them ---------------------------------------------------------------------------------

const quote = (s: string) => (s.includes("'") && !s.includes('"') ? `"${s}"` : `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`);
const WIDTH = 80;
/** A list of more than six things goes in columns, as Node puts them. */
const inColumns = (parts: string[], indent: number, numbers: boolean): string[] => {
  const longest = Math.max(...parts.map((p) => p.length)) + 2;
  const total = parts.reduce((n, p) => n + p.length + 2, 0);
  if (longest * 3 + indent >= WIDTH || !(total / longest > 5 || longest <= 8)) return parts;
  const biased = Math.max(longest - 3 - Math.sqrt(longest - total / parts.length), 1);
  const columns = Math.min(Math.round(Math.sqrt(2.5 * biased * parts.length) / biased), Math.floor((WIDTH - indent) / longest), 12);
  if (columns <= 1) return parts;
  const widths = Array.from({ length: columns }, (_, c) => Math.max(...parts.filter((_p, i) => i % columns === c).map((p) => p.length)) + 2);
  const rows: string[] = [];
  for (let i = 0; i < parts.length; i += columns) {
    const row = parts.slice(i, i + columns);
    rows.push(row.map((p, c) => (numbers ? `${p}${c < row.length - 1 ? ", " : ""}`.padStart(widths[c] - (c < row.length - 1 ? 0 : 2)) : c < row.length - 1 ? `${p}, `.padEnd(widths[c]) : p)).join(""));
  }
  return rows;
};

/** Values as Node shows them: up to three levels share a line, while they fit in it. */
export const show = (value: Json): string => {
  /** How deep the last list or document that was shown is. */
  let deepest = 0;
  const go = (v: Json, indent: number, level: number): string => {
    if (typeof v === "string") return quote(v);
    if (v instanceof ObjectId) return `ObjectId('${v.hex}')`;
    if (v instanceof Date) return `ISODate('${v.toISOString()}')`;
    if (typeof v !== "object" || v === null || v instanceof RegExp) return String(v);
    const list = Array.isArray(v);
    if (Object.keys(v).length === 0) return list ? "[]" : "{}";
    deepest = level;
    const all = list ? v.map((x) => go(x, indent + 2, level + 1)) : Object.entries(v).map(([k, x]) => `${/^[A-Za-z_][\w]*$/.test(k) ? k : quote(k)}: ${go(x, indent + 2, level + 1)}`);
    const [open, close] = list ? ["[", "]"] : ["{", "}"];
    const parts = list && all.length > 6 ? inColumns(all, indent, v.every((x) => typeof x === "number")) : all;
    const length = parts.reduce((n, p) => n + p.length, 0) + 2 * parts.length + indent + 11;
    if (deepest - level < 3 && parts.length === all.length && length <= WIDTH && !parts.some((p) => p.includes("\n"))) return `${open} ${parts.join(", ")} ${close}`;
    const pad = " ".repeat(indent + 2);
    return `${open}\n${pad}${parts.join(`,\n${pad}`)}\n${" ".repeat(indent)}${close}`;
  };
  return go(value, 0, 0);
};

// ---- Reading what is typed ------------------------------------------------------------------------

/** One step of `db.users.find({}).limit(2)`: a name, and what it is called with. */
export interface Step {
  name: string;
  args?: Json[];
}

/** Read the part of JavaScript that people type here: a chain of calls with literals. */
class Reader {
  private at = 0;
  constructor(private readonly text: string) {}

  private skip() {
    this.at += this.text.slice(this.at).match(/^(\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/)![0].length;
  }
  private take(pattern: RegExp): string | null {
    this.skip();
    const m = this.text.slice(this.at).match(pattern);
    if (!m || m.index !== 0) return null;
    this.at += m[0].length;
    return m[0];
  }
  private wrong(): never {
    this.skip();
    const line = this.text.slice(0, this.at).split("\n").length;
    const column = this.at - (this.text.lastIndexOf("\n", this.at - 1) + 1);
    const why = this.at >= this.text.length ? "Unexpected token" : /^[\w'"]/.test(this.text.slice(this.at)) ? "Missing semicolon." : "Unexpected token";
    throw new MongoError("SyntaxError", `${why} (${line}:${column})\n\n> ${line} | ${this.text.split("\n")[line - 1]}\n    | ${" ".repeat(column)}^`);
  }
  private need(pattern: RegExp) {
    return this.take(pattern) ?? this.wrong();
  }

  /** Every statement: each is a chain that begins with a name. */
  statements(): Step[][] {
    const list: Step[][] = [];
    for (this.skip(); this.at < this.text.length; this.skip()) {
      if (this.take(/^;/)) continue;
      const before = this.at;
      if (/^(const|let|var|function|for|if|while|async|try|class|import)\b/.test(this.text.slice(this.at))) throw new NotHere();
      const chain = this.chain();
      // db = db.getSiblingDB("shop"): the only variable there is.
      if (this.take(/^=(?!=)/)) {
        if (chain.length > 1 || chain[0].name !== "db") throw new NotHere();
        list.push([{ name: "db =" }, ...this.chain().slice(1)]);
      } else list.push(chain);
      this.skip();
      // Two statements in one line need a semicolon between them.
      if (this.at < this.text.length && !/^;/.test(this.text.slice(this.at)) && !this.text.slice(before, this.at).includes("\n")) this.wrong();
    }
    return list;
  }

  private chain(): Step[] {
    const steps: Step[] = [{ name: this.need(/^[A-Za-z_$][\w$]*/) }];
    for (;;) {
      if (this.take(/^\(/)) steps[steps.length - 1].args = this.list(/^\)/);
      else if (this.take(/^\./)) steps.push({ name: this.need(/^[A-Za-z_$][\w$]*/) });
      else if (this.take(/^\[/)) {
        steps.push({ name: String(this.value()) });
        this.need(/^\]/);
      } else return steps;
    }
  }

  private list(end: RegExp): Json[] {
    const items: Json[] = [];
    while (!this.take(end)) {
      items.push(this.value());
      if (!this.take(/^,/)) {
        this.need(end);
        break;
      }
    }
    return items;
  }

  private value(): Json {
    const text = this.take(/^("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)/);
    if (text) return text.slice(1, -1).replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\(.)/g, "$1");
    const number = this.take(/^-?\d+(\.\d+)?(e[+-]?\d+)?/i);
    if (number) return Number(number);
    const pattern = this.take(/^\/(?:\\.|[^/\\\n])+\/[a-z]*/);
    if (pattern) return new RegExp(pattern.slice(1, pattern.lastIndexOf("/")), pattern.slice(pattern.lastIndexOf("/") + 1));
    if (this.take(/^\[/)) return this.list(/^\]/);
    if (this.take(/^\{/)) return this.object();
    if (/^\s*(\w+\s*=>|\([\w\s,]*\)\s*=>|function\b)/.test(this.text.slice(this.at))) throw new NotHere();
    const word = this.take(/^(new\s+)?[A-Za-z_$][\w$]*/)?.replace(/^new\s+/, "");
    if (!word) return this.wrong();
    const known: Record<string, Json> = { true: true, false: false, null: null, undefined: undefined };
    if (Object.hasOwn(known, word)) return known[word];
    const args = this.take(/^\(/) ? this.list(/^\)/) : null;
    if (args && word === "ObjectId") return args[0] === undefined ? newId() : /^[0-9a-f]{24}$/i.test(String(args[0])) ? new ObjectId(String(args[0])) : this.refuse("BSONError", "input must be a 24 character hex string, 12 byte Uint8Array, or an integer");
    if (args && (word === "ISODate" || word === "Date")) return args[0] === undefined ? new Date() : new Date(args[0] as string);
    if (args && /^(Number(Int|Long|Decimal)|Int32|Long|Double|Decimal128)$/.test(word)) return Number(args[0]);
    return this.refuse("ReferenceError", `${word} is not defined`);
  }
  private refuse(kind: string, text: string): never {
    throw new MongoError(kind, text);
  }

  private object(): Doc {
    const doc: Doc = {};
    while (!this.take(/^\}/)) {
      const key = this.take(/^[\w$]+/) ?? this.need(/^("[^"\n]*"|'[^'\n]*')/).slice(1, -1);
      this.need(/^:/);
      doc[key] = this.value();
      if (!this.take(/^,/)) {
        this.need(/^\}/);
        break;
      }
    }
    return doc;
  }
}

export const readScript = (text: string) => new Reader(text).statements();

/** Whether a line goes on in the next one: something it opened is not closed. */
export const isOpen = (text: string) => {
  const bare = text.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "");
  return (bare.match(/[([{]/g)?.length ?? 0) > (bare.match(/[)\]}]/g)?.length ?? 0);
};

// ---- Finding and changing ------------------------------------------------------------------------------

const key = (v: Json): string => JSON.stringify(pack(v)) ?? "undefined";
const same = (a: Json, b: Json) => key(a) === key(b);
/** null, numbers, texts, documents, lists, ids, booleans, dates: the order MongoDB sorts in. */
const order = (v: Json) => (v === undefined || v === null ? 0 : typeof v === "number" ? 1 : typeof v === "string" ? 2 : isDoc(v) ? 3 : Array.isArray(v) ? 4 : v instanceof ObjectId ? 5 : typeof v === "boolean" ? 6 : 7);
const compare = (a: Json, b: Json): number => {
  if (order(a) !== order(b)) return order(a) - order(b);
  const plain = (v: Json) => (v instanceof ObjectId ? v.hex : v instanceof Date ? v.getTime() : v) as string | number;
  return plain(a) === plain(b) ? 0 : plain(a) < plain(b) ? -1 : 1;
};

/** "address.city" goes into the documents, and into the lists of them. */
const at = (v: Json, path: string): Json => {
  let here = v;
  for (const [i, name] of path.split(".").entries()) {
    if (Array.isArray(here) && !/^\d+$/.test(name)) return here.map((x) => at(x, path.split(".").slice(i).join("."))).filter((x) => x !== undefined);
    here = typeof here === "object" && here !== null && Object.hasOwn(here, name) ? (here as Doc)[name] : undefined;
  }
  return here;
};
const put = (doc: Doc, path: string, value: Json) => {
  const names = path.split(".");
  const last = names.pop()!;
  let here = doc;
  for (const n of names) here = (isDoc(here[n]) || Array.isArray(here[n]) ? here[n] : (here[n] = {})) as Doc;
  if (value === undefined) delete here[last];
  else here[last] = value;
};

const bad = (text: string) => new MongoError("MongoServerError", text);

const operator = (name: string, found: Json, wanted: Json): boolean => {
  const each = (test: (v: Json) => boolean) => test(found) || (Array.isArray(found) && found.some(test));
  const near = (test: (n: number) => boolean) => each((v) => v !== undefined && order(v) === order(wanted) && test(compare(v, wanted)));
  switch (name) {
    case "$eq":
      return each((v) => fits(v, wanted));
    case "$ne":
      return !each((v) => fits(v, wanted));
    case "$gt":
      return near((n) => n > 0);
    case "$gte":
      return near((n) => n >= 0);
    case "$lt":
      return near((n) => n < 0);
    case "$lte":
      return near((n) => n <= 0);
    case "$in":
    case "$nin": {
      if (!Array.isArray(wanted)) throw bad(`${name} needs an array`);
      return each((v) => wanted.some((w) => fits(v, w))) === (name === "$in");
    }
    case "$exists":
      return (found !== undefined) === !!wanted;
    case "$regex":
      return each((v) => typeof v === "string" && (wanted instanceof RegExp ? wanted : new RegExp(String(wanted))).test(v));
    case "$options":
      return true;
    case "$not":
      return !matchesField(found, wanted);
    case "$size":
      return Array.isArray(found) && found.length === wanted;
    case "$all":
      return Array.isArray(found) && Array.isArray(wanted) && wanted.every((w) => found.some((v) => same(v, w)));
    case "$elemMatch":
      return Array.isArray(found) && found.some((v) => matches(v as Doc, wanted as Doc));
    default:
      throw bad(`unknown operator: ${name}`);
  }
};
/** A null in a filter also finds what is not there. */
const fits = (v: Json, wanted: Json) => (wanted instanceof RegExp ? typeof v === "string" && wanted.test(v) : wanted === null ? v === null || v === undefined : same(v, wanted));
const matchesField = (found: Json, wanted: Json): boolean => {
  if (!isDoc(wanted) || !Object.keys(wanted).some((k) => k.startsWith("$"))) return operator("$eq", found, wanted);
  if (typeof wanted.$regex === "string") return operator("$regex", found, new RegExp(wanted.$regex, String(wanted.$options ?? "")));
  return Object.entries(wanted).every(([name, v]) => operator(name, found, v));
};
export const matches = (doc: Doc, filter: Doc = {}): boolean =>
  Object.entries(filter).every(([field, wanted]) => {
    if (["$and", "$or", "$nor"].includes(field)) {
      if (!Array.isArray(wanted) || wanted.length === 0) throw bad(`${field} must be a nonempty array`);
      const list = wanted.map((f) => matches(doc, f as Doc));
      return field === "$and" ? list.every(Boolean) : list.some(Boolean) === (field === "$or");
    }
    if (field.startsWith("$")) throw bad(`unknown top level operator: ${field}. If you have a field name that starts with a '$' symbol, consider using $getField or $setField.`);
    return matchesField(at(doc, field), wanted);
  });

const list = (v: Json) => (isDoc(v) && Array.isArray(v.$each) ? v.$each : [v]);
/** The document an update leaves. */
const updated = (doc: Doc, change: Doc, fresh: boolean): Doc => {
  const next = unpack(pack(doc)) as Doc;
  for (const [name, fields] of Object.entries(change)) {
    for (const [field, v] of Object.entries(fields as Doc)) {
      const now = at(next, field);
      const array = () => {
        if (now !== undefined && !Array.isArray(now)) throw bad(`The field '${field}' must be an array but is of type ${typeof now} in document {_id: ${show(doc._id)}}`);
        return (now as Json[] | undefined) ?? [];
      };
      if (field === "_id" && !(fresh && name === "$setOnInsert") && !same(v, doc._id)) throw bad("Performing an update on the path '_id' would modify the immutable field '_id'");
      switch (name) {
        case "$set":
          put(next, field, v);
          break;
        case "$setOnInsert":
          if (fresh) put(next, field, v);
          break;
        case "$unset":
          put(next, field, undefined);
          break;
        case "$inc":
        case "$mul":
          if (now !== undefined && typeof now !== "number") throw bad(`Cannot apply ${name} to a value of non-numeric type. {_id: ${show(doc._id)}} has the field '${field.split(".").pop()}' of non-numeric type ${typeof now}`);
          put(next, field, name === "$inc" ? Number(now ?? 0) + Number(v) : Number(now ?? 0) * Number(v));
          break;
        case "$min":
        case "$max":
          if (now === undefined || compare(v, now) * (name === "$min" ? 1 : -1) < 0) put(next, field, v);
          break;
        case "$push":
          put(next, field, [...array(), ...list(v)]);
          break;
        case "$addToSet":
          put(next, field, [...array(), ...list(v).filter((x) => !array().some((y) => same(x, y)))]);
          break;
        case "$pull":
          put(next, field, array().filter((x) => !(isDoc(v) && isDoc(x) ? matches(x, v) : matchesField(x, v))));
          break;
        case "$pop":
          put(next, field, Number(v) < 0 ? array().slice(1) : array().slice(0, -1));
          break;
        case "$rename":
          put(next, field, undefined);
          if (now !== undefined) put(next, String(v), now);
          break;
        case "$currentDate":
          put(next, field, new Date());
          break;
        default:
          throw bad(`Unknown modifier: ${name}. Expected a valid update modifier or pipeline-style update specified as an array`);
      }
    }
  }
  return next;
};

const project = (doc: Doc, fields: Doc): Doc => {
  const names = Object.entries(fields).filter(([k]) => k !== "_id");
  if (names.length === 0 && fields._id === undefined) return doc;
  const keeps = names.some(([, v]) => v);
  const result: Doc = keeps ? {} : (unpack(pack(doc)) as Doc);
  if (keeps && (fields._id === undefined || fields._id)) result._id = doc._id;
  if (!keeps && fields._id !== undefined && !fields._id) delete result._id;
  for (const [k, v] of names) {
    if (keeps && !v) throw bad(`Cannot do exclusion on field ${k} in inclusion projection`);
    if (keeps) {
      const value = at(doc, k);
      if (value !== undefined) put(result, k, value);
    } else put(result, k, undefined);
  }
  return result;
};

const sorted = (docs: Doc[], by: Doc) => [...docs].sort((a, b) => Object.entries(by).reduce((n, [field, way]) => n || compare(at(a, field), at(b, field)) * Number(way), 0));

// ---- A collection ------------------------------------------------------------------------------------------

/** What a chain gives: a value to show, documents of a cursor, or nothing. */
export type Answer = { value: Json } | { cursor: Doc[] };

const needDoc = (v: Json, what: string): Doc => {
  if (isDoc(v)) return v;
  throw new MongoError("MongoshInvalidInputError", `[COMMON-10001] ${what}`);
};

/** $match, $group, $sort... */
const aggregate = (docs: Doc[], stages: Doc[]): Doc[] => {
  const value = (doc: Doc, e: Json): Json => (typeof e === "string" && e.startsWith("$") ? at(doc, e.slice(1)) : isDoc(e) && !Object.keys(e).some((k) => k.startsWith("$")) ? Object.fromEntries(Object.entries(e).map(([k, x]) => [k, value(doc, x)])) : isDoc(e) ? unknown(Object.keys(e)[0]) : e);
  const unknown = (name: string): never => {
    throw new NotHere(name);
  };
  return stages.reduce<Doc[]>((now, stage) => {
    const [name, what] = Object.entries(stage)[0] ?? [];
    switch (name) {
      case "$match":
        return now.filter((d) => matches(d, what as Doc));
      case "$sort":
        return sorted(now, what as Doc);
      case "$limit":
        return now.slice(0, Number(what));
      case "$skip":
        return now.slice(Number(what));
      case "$count":
        return now.length > 0 ? [{ [String(what)]: now.length }] : [];
      case "$project":
        return Object.values(what as Doc).every((v) => typeof v === "number" || typeof v === "boolean") ? now.map((d) => project(d, what as Doc)) : now.map((d) => ({ _id: d._id, ...Object.fromEntries(Object.entries(what as Doc).map(([k, v]) => [k, v === 1 ? at(d, k) : value(d, v)])) }));
      case "$unwind": {
        const field = String(isDoc(what) ? what.path : what).slice(1);
        return now.flatMap((d) => {
          const v = at(d, field);
          return (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).map((x) => {
            const next = unpack(pack(d)) as Doc;
            put(next, field, x);
            return next;
          });
        });
      }
      case "$group": {
        const { _id, ...rest } = what as Doc;
        const groups = new Map<string, { id: Json; docs: Doc[] }>();
        for (const d of now) {
          const id = value(d, _id) ?? null;
          groups.set(key(id), { id, docs: [...(groups.get(key(id))?.docs ?? []), d] });
        }
        return [...groups.values()].map(({ id, docs: own }) => ({
          _id: id,
          ...Object.fromEntries(
            Object.entries(rest).map(([field, how]) => {
              const [op, of] = Object.entries(how as Doc)[0];
              const values = own.map((d) => value(d, of));
              const numbers = values.filter((v) => typeof v === "number");
              const total = numbers.reduce((n, v) => n + v, 0);
              const known: Record<string, () => Json> = {
                $sum: () => total, $count: () => own.length, $avg: () => (numbers.length ? total / numbers.length : null), $first: () => values[0], $last: () => values[values.length - 1], $push: () => values,
                $min: () => [...values].sort(compare)[0], $max: () => [...values].sort(compare).pop(), $addToSet: () => values.filter((v, i) => values.findIndex((x) => same(x, v)) === i),
              };
              return [field, Object.hasOwn(known, op) ? known[op]() : unknown(op)];
            })
          ),
        }));
      }
      default:
        return unknown(name ?? "");
    }
  }, docs);
};

// ---- Indexes ------------------------------------------------------------------------------------------

/** They are kept beside the collections, in one nobody is shown. */
const INDEXES = "system.indexes";
/** The names of the collections people made. */
export const namesOf = (all: Collections) => Object.keys(all).filter((n) => n !== INDEXES).sort();

const indexesOf = (all: Collections, name: string): Doc[] => (all[INDEXES] ?? []).filter((i) => i.on === name).map((i) => i.index as Doc);
const keepIndexes = (all: Collections, name: string, list: Doc[]) => {
  const kept = [...(all[INDEXES] ?? []).filter((i) => i.on !== name), ...list.map((index) => ({ on: name, index }))];
  if (kept.length > 0) all[INDEXES] = kept;
  else delete all[INDEXES];
};

/** A unique index says no when another document has the same values. A field that is not there counts as null. */
const checkUnique = (all: Collections, name: string, index: Doc, docs: Doc[], doc: Doc) => {
  const fields = Object.keys(index.key as Doc);
  if (!index.unique || (index.sparse && fields.every((f) => at(doc, f) === undefined))) return;
  // Of a list, each of its elements counts.
  const values = (d: Doc, f: string) => [at(d, f) ?? null].flat();
  const shared = (d: Doc) => fields.map((f) => values(doc, f).find((v) => values(d, f).some((w) => same(v ?? null, w ?? null))));
  const other = docs.filter((d) => d !== doc).map(shared).find((s) => s.every((v) => v !== undefined));
  if (other) throw duplicate(name, String(index.name), Object.fromEntries(fields.map((f, i) => [f, other[i]])));
};
const duplicate = (collection: string, index: string, keys: Doc) =>
  bad(`E11000 duplicate key error collection: {db}.${collection} index: ${index} dup key: { ${Object.entries(keys).map(([k, v]) => `${k}: ${typeof v === "string" ? JSON.stringify(v) : show(v)}`).join(", ")} }`);

const createIndex = (all: Collections, name: string, given: Json, options: Json): string => {
  const key = needDoc(given, "Expected a document");
  const { name: called, unique, sparse, ...others } = isDoc(options) ? options : {};
  delete others.background;
  const other = Object.keys(others)[0];
  if (other) throw new NotHere(`the option ${other} of createIndex()`);
  if (Object.values(key).some((v) => typeof v !== "number")) throw new NotHere("text, hashed or geographic indexes");
  const index: Doc = { v: 2, key, name: String(called ?? Object.entries(key).map(([k, v]) => `${k}_${v}`).join("_")), ...(unique === true && { unique }), ...(sparse === true && { sparse }) };
  const list = indexesOf(all, name);
  const before = list.find((i) => i.name === index.name);
  if (before && !same(before, index)) throw bad(`An existing index has the same name as the requested index. When index names are not specified, they are auto generated and can cause conflicts. Please specify the index name and try again. Requested index: ${show(index)}, existing index: ${show(before)}`);
  if (before || index.name === "_id_") return String(index.name);
  const docs = (all[name] ??= []);
  try {
    for (const d of docs) checkUnique(all, name, index, docs, d);
  } catch (e) {
    const id = () => crypto.randomUUID();
    throw e instanceof MongoError ? bad(`Index build failed: ${id()}: Collection {db}.${name} ( ${id()} ) :: caused by :: ${e.message}`) : e;
  }
  keepIndexes(all, name, [...list, index]);
  return String(index.name);
};

const dropIndex = (all: Collections, name: string, which: Json): Doc => {
  const list = indexesOf(all, name);
  if (which === "_id_") throw bad("cannot drop _id index");
  const gone = list.find((i) => (typeof which === "string" ? i.name === which : same(i.key, which)));
  if (!gone) throw bad(typeof which === "string" ? `index not found with name [${which}]` : `can't find index with key: ${show(which)}`);
  keepIndexes(all, name, list.filter((i) => i !== gone));
  return { nIndexesWas: list.length + 1, ok: 1 };
};

/** Methods of a collection. They change `all` in place. */
export const onCollection = (all: Collections, name: string, { name: method, args = [] }: Step): Answer => {
  const docs = Object.hasOwn(all, name) ? all[name] : [];
  const [first, second, third] = args;
  const filter = () => (first === undefined ? {} : needDoc(first, "Expected a document as the filter"));
  const insert = (given: Json) => {
    const d = needDoc(given, "Expected a document");
    const made: Doc = "_id" in d ? d : { _id: newId(), ...d };
    if ((all[name] ??= []).some((x) => same(x._id, made._id))) throw duplicate(name, "_id_", { _id: made._id });
    for (const index of indexesOf(all, name)) checkUnique(all, name, index, all[name], made);
    all[name].push(made);
    return made._id;
  };
  const update = (many: boolean, replace = false): Answer => {
    const change = needDoc(second, "Missing required argument at position 1");
    const operators = Object.keys(change).some((k) => k.startsWith("$"));
    if (operators === replace) throw new MongoError("MongoInvalidArgumentError", replace ? "Replacement document must not contain atomic operators" : "Update document requires atomic operators");
    const make = (d: Doc, fresh: boolean) => (replace ? { _id: d._id, ...change } : updated(d, change, fresh));
    const hits = docs.filter((d) => matches(d, filter())).slice(0, many ? undefined : 1);
    let modified = 0;
    let made: Json = null;
    for (const d of hits) {
      const next = make(d, false);
      if (same(next, d)) continue;
      for (const index of indexesOf(all, name)) checkUnique(all, name, index, docs.filter((x) => x !== d), next);
      docs[docs.indexOf(d)] = next;
      modified++;
    }
    if (hits.length === 0 && isDoc(third) && third.upsert) made = insert(make({ _id: newId(), ...Object.fromEntries(Object.entries(filter()).filter(([k, v]) => !k.startsWith("$") && !isDoc(v))) }, true));
    return { value: { acknowledged: true, insertedId: made, matchedCount: hits.length, modifiedCount: modified, upsertedCount: made === null ? 0 : 1 } };
  };
  const remove = (many: boolean): Answer => {
    if (first === undefined) throw new MongoError("MongoshInvalidInputError", "[COMMON-10001] Missing required argument at position 0");
    const gone = docs.filter((d) => matches(d, filter())).slice(0, many ? undefined : 1);
    if (gone.length > 0) all[name] = docs.filter((d) => !gone.includes(d));
    return { value: { acknowledged: true, deletedCount: gone.length } };
  };
  switch (method) {
    case "insertOne":
      return { value: { acknowledged: true, insertedId: insert(first) } };
    case "insertMany": {
      if (!Array.isArray(first)) throw new MongoError("MongoInvalidArgumentError", 'Argument "docs" must be an array of documents');
      const ids = first.map(insert);
      return { value: { acknowledged: true, insertedIds: Object.fromEntries(ids.map((id, i) => [String(i), id])) } };
    }
    case "find":
      return { cursor: docs.filter((d) => matches(d, filter())).map((d) => (isDoc(second) ? project(d, second) : d)) };
    case "findOne": {
      const d = docs.find((x) => matches(x, filter()));
      return { value: d ? (isDoc(second) ? project(d, second) : d) : null };
    }
    case "countDocuments":
    case "estimatedDocumentCount":
    case "count":
      return { value: docs.filter((d) => matches(d, filter())).length };
    case "distinct": {
      const values = docs.filter((d) => matches(d, isDoc(second) ? second : {})).flatMap((d) => at(d, String(first)) ?? []);
      return { value: values.filter((v, i) => values.findIndex((x) => same(x, v)) === i).sort(compare) };
    }
    case "updateOne":
      return update(false);
    case "updateMany":
      return update(true);
    case "replaceOne":
      return update(false, true);
    case "deleteOne":
      return remove(false);
    case "deleteMany":
      return remove(true);
    case "aggregate":
      return { cursor: aggregate(docs, (Array.isArray(first) ? first : args) as Doc[]) };
    case "drop": {
      const had = Object.hasOwn(all, name);
      delete all[name];
      keepIndexes(all, name, []);
      return { value: had };
    }
    case "createIndex":
      return { value: createIndex(all, name, first, second) };
    case "getIndexes":
      if (!Object.hasOwn(all, name)) throw bad(`ns does not exist: {db}.${name}`);
      return { value: [{ v: 2, key: { _id: 1 }, name: "_id_" }, ...indexesOf(all, name)] };
    case "dropIndex":
      return { value: dropIndex(all, name, first) };
    default:
      if (/^(findOneAndUpdate|findOneAndDelete|findOneAndReplace|bulkWrite|watch|mapReduce|explain|stats|renameCollection|dropIndexes|validate|createIndexes)$/.test(method)) throw new NotHere(`${method}()`);
      throw new MongoError("TypeError", `db.${name}.${method} is not a function`);
  }
};

/** What comes after find(): sort, limit... */
export const onCursor = (docs: Doc[], { name, args = [] }: Step): Answer => {
  switch (name) {
    case "sort":
      return { cursor: sorted(docs, needDoc(args[0], "Expected a document")) };
    case "limit":
      return { cursor: args[0] === 0 ? docs : docs.slice(0, Number(args[0])) };
    case "skip":
      return { cursor: docs.slice(Number(args[0])) };
    case "pretty":
      return { cursor: docs };
    case "toArray":
      return { value: docs };
    case "count":
    case "itcount":
      return { value: docs.length };
    case "next":
      return { value: docs[0] ?? null };
    case "hasNext":
      return { value: docs.length > 0 };
    default:
      if (/^(forEach|map|project|explain|batchSize)$/.test(name)) throw new NotHere(`${name}()`);
      throw new MongoError("TypeError", `db.collection.find(...).${name} is not a function`);
  }
};
