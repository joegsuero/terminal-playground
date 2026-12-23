/** Runs jq programs. Every part of one takes a value and gives none, one or many. */
import { BASES, decodeBase, encodeBase, fromBytes, toBytes } from "@/lib/bytes";
import { strftime } from "@/lib/strftime";
import { compare, dump, Json, JsonError, kindOf, Obj, parseJson, plain, sortedKeys, truthy } from "./json";
import { Definition, Node, parseDefinitions, parseProgram, Pattern, ProgramError } from "./parser";
import { PRELUDE, PRIVATE } from "./prelude";

/** An error a program can catch. */
export class JqError extends Error {
  constructor(readonly value: Json) {
    super(typeof value === "string" ? value : dump(value));
  }
}
export class Halt {
  constructor(
    readonly code: number,
    readonly message?: Json
  ) {}
}
class Break {
  constructor(readonly label: object) {}
}

/** What a program reaches outside itself. */
export interface Outside {
  /** The next input, or undefined when there are no more. */
  next(): Json | undefined;
  stderr(text: string): void;
  env: Record<string, string>;
  file(): string | null;
  line(): number;
}

type Path = Json[];
/** While paths are being collected: where a value is, or null when it is not a part of the input. */
type Where = Path | null | undefined;
type Out = [value: Json, where: Where];

type Scope =
  | { var: string; value: Json; next: Scope }
  | { fn: string; def: Definition; next: Scope }
  | { arg: string; node: Node; scope: Scope; next: Scope }
  | { label: string; id: object; next: Scope }
  | null;

/** More steps than this and the page would freeze. */
const MOST_STEPS = 12_000_000;
const MOST_ITEMS = 10_000_000;

// ---- Words for errors -----------------------------------------------------------------

const short = (v: Json, most = 14) => {
  const text = dump(v);
  return text.length > most ? `${text.slice(0, most - 3)}...` : text;
};
const shown = (v: Json) => `${kindOf(v)} (${short(v)})`;
const fail = (message: string): never => {
  throw new JqError(message);
};

// ---- Parts of values --------------------------------------------------------------------

const toArray = (v: Json) => (Array.isArray(v) ? v : fail(`Cannot iterate over ${shown(v)}`)) as Json[];
const children = (v: Json): [key: Json, value: Json][] => {
  if (Array.isArray(v)) return v.map((item, i) => [i, item]);
  if (v instanceof Map) return [...v];
  return fail(`Cannot iterate over ${v === null ? "null" : shown(v)}`);
};

const isSlice = (key: Json): key is Obj => key instanceof Map;
const bounds = (key: Obj, length: number): [from: number, to: number] => {
  const at = (name: string, otherwise: number, round: (n: number) => number) => {
    const n = plain(key.get(name) ?? null);
    if (n === null) return otherwise;
    if (typeof n !== "number") return fail("Start and end indices of an array slice must be numbers") as number;
    return Math.max(0, Math.min(length, round(n < 0 ? n + length : n)));
  };
  const from = at("start", 0, Math.floor);
  return [from, Math.max(from, at("end", length, Math.ceil))];
};

const indicesOf = (list: Json[], wanted: Json[]): number[] =>
  wanted.length === 0 ? [] : list.flatMap((_, i) => (i + wanted.length <= list.length && wanted.every((w, k) => compare(list[i + k], w) === 0) ? [i] : []));

const get = (of: Json, k: Json): Json => {
  const key = plain(k);
  if (of instanceof Map && typeof key === "string") return of.get(key) ?? null;
  if (Array.isArray(of)) {
    if (typeof key === "number") return of[Math.floor(key) + (key < 0 ? of.length : 0)] ?? null;
    if (isSlice(key)) return of.slice(...bounds(key, of.length));
    if (Array.isArray(key)) return indicesOf(of, key);
  }
  if (of === null && (typeof key === "string" || typeof key === "number" || key === null || isSlice(key))) return null;
  if (typeof of === "string" && isSlice(key)) {
    const letters = [...of];
    return letters.slice(...bounds(key, letters.length)).join("");
  }
  return fail(`Cannot index ${kindOf(of)} with ${typeof key === "string" ? `string "${key}"` : kindOf(key)}`);
};

const set = (of: Json, k: Json, value: Json): Json => {
  const key = plain(k);
  if (typeof key === "string" && (of === null || of instanceof Map)) return new Map(of as Obj | null).set(key, value);
  if (typeof key === "number" && (of === null || Array.isArray(of))) {
    const list = [...((of as Json[] | null) ?? [])];
    const at = Math.floor(key) + (key < 0 ? list.length : 0);
    if (at < 0) fail("Out of bounds negative array index");
    if (at > MOST_ITEMS) fail("Array index too large");
    while (list.length < at) list.push(null);
    list[at] = value;
    return list;
  }
  if (isSlice(key) && (of === null || Array.isArray(of))) {
    if (!Array.isArray(value)) return fail("A slice of an array can only be assigned another array");
    const list = (of as Json[] | null) ?? [];
    const [from, to] = bounds(key, list.length);
    return [...list.slice(0, from), ...value, ...list.slice(to)];
  }
  return fail(`Cannot index ${kindOf(of)} with ${typeof key === "string" ? `string "${key}"` : kindOf(key)}`);
};

const getPath = (of: Json, path: Path): Json => path.reduce<Json>((v, key) => (v === null ? null : get(v, key)), of);
const setPath = (of: Json, path: Path, change: (old: Json) => Json): Json => (path.length === 0 ? change(of) : set(of, path[0], setPath(get(of, path[0]), path.slice(1), change)));
const deletePath = (of: Json, path: Path): Json => {
  if (of === null) return null;
  const key = plain(path[0]);
  if (path.length > 1) {
    const inner = get(of, key);
    return inner === null ? of : set(of, key, deletePath(inner, path.slice(1)));
  }
  if (of instanceof Map) {
    if (typeof key !== "string") return fail(`Cannot delete field at array index of object`);
    const rest = new Map(of);
    rest.delete(key);
    return rest;
  }
  if (Array.isArray(of)) {
    if (isSlice(key)) {
      const [from, to] = bounds(key, of.length);
      return [...of.slice(0, from), ...of.slice(to)];
    }
    if (typeof key !== "number") return fail(`Cannot delete field at object index of array`);
    const at = Math.floor(key) + (key < 0 ? of.length : 0);
    return of.filter((_, i) => i !== at);
  }
  return fail(`Cannot delete field at ${typeof key === "string" ? "object index of array" : "array index of object"}`);
};
/** From the last to the first, so that one does not move the others. */
const deletePaths = (of: Json, paths: Json[]): Json =>
  [...paths].sort(compare).reverse().reduce<Json>((v, path) => (Array.isArray(path) ? (path.length === 0 ? null : deletePath(v, path)) : fail("Path must be specified as an array")), of);

// ---- Arithmetic --------------------------------------------------------------------------

const merge = (a: Obj, b: Obj): Obj => {
  const result = new Map(a);
  for (const [k, v] of b) {
    const old = result.get(k);
    result.set(k, old instanceof Map && v instanceof Map ? merge(old, v) : v);
  }
  return result;
};
const remainder = (x: number, y: number) => {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  return (Math.trunc(x) % Math.abs(Math.trunc(y))) || 0;
};

const operate = (op: string, x: Json, y: Json): Json => {
  const [a, b] = [plain(x), plain(y)];
  const both = <T>(test: (v: Json) => boolean): [T, T] | null => (test(a) && test(b) ? [a as T, b as T] : null);
  const numbers = both<number>((v) => typeof v === "number");
  const strings = both<string>((v) => typeof v === "string");
  const lists = both<Json[]>(Array.isArray);
  const objects = both<Obj>((v) => v instanceof Map);
  switch (op) {
    case "==": return compare(a, b) === 0;
    case "!=": return compare(a, b) !== 0;
    case "<": return compare(a, b) < 0;
    case "<=": return compare(a, b) <= 0;
    case ">": return compare(a, b) > 0;
    case ">=": return compare(a, b) >= 0;
    case "+":
      if (a === null) return y;
      if (b === null) return x;
      if (numbers) return numbers[0] + numbers[1];
      if (strings) return strings[0] + strings[1];
      if (lists) return [...lists[0], ...lists[1]];
      if (objects) return new Map([...objects[0], ...objects[1]]);
      return fail(`${shown(x)} and ${shown(y)} cannot be added`);
    case "-":
      if (numbers) return numbers[0] - numbers[1];
      if (lists) return lists[0].filter((v) => !lists[1].some((w) => compare(v, w) === 0));
      return fail(`${shown(x)} and ${shown(y)} cannot be subtracted`);
    case "*": {
      if (numbers) return numbers[0] * numbers[1];
      if (objects) return merge(...objects);
      const [text, times] = typeof a === "string" ? [a, b] : [b, a];
      if (typeof text === "string" && typeof times === "number") return times < 0 ? null : text.repeat(times > 0 && times < 1 ? 1 : Math.floor(times));
      return fail(`${shown(x)} and ${shown(y)} cannot be multiplied`);
    }
    case "/":
      if (numbers) return numbers[1] === 0 ? fail(`${shown(x)} and ${shown(y)} cannot be divided because the divisor is zero`) : numbers[0] / numbers[1];
      if (strings) return strings[0] === "" ? [] : strings[0].split(strings[1]);
      return fail(`${shown(x)} and ${shown(y)} cannot be divided`);
    default:
      if (numbers) return Math.trunc(numbers[1]) === 0 ? fail(`${shown(x)} and ${shown(y)} cannot be divided (remainder) because the divisor is zero`) : remainder(...numbers);
      return fail(`${shown(x)} and ${shown(y)} cannot be divided (remainder)`);
  }
};

const contains = (a: Json, b: Json): boolean => {
  if (kindOf(a) !== kindOf(b)) return fail(`${shown(a)} and ${shown(b)} cannot have their containment checked`);
  if (a instanceof Map) return [...(b as Obj)].every(([k, v]) => a.has(k) && kindOf(a.get(k)!) === kindOf(v) && contains(a.get(k)!, v));
  if (Array.isArray(a)) return (b as Json[]).every((v) => a.some((w) => kindOf(w) === kindOf(v) && contains(w, v)));
  if (typeof a === "string") return a.includes(b as string);
  return compare(a, b) === 0;
};

// ---- Text ----------------------------------------------------------------------------------

export const textOf = (v: Json) => (typeof v === "string" ? v : dump(v));

const scalar = (v: Json, kind: string) => (Array.isArray(v) || v instanceof Map ? (fail(kind === "shell" ? `${shown(v)} can not be escaped for shell` : `${shown(v)} is not valid in a csv row`) as string) : v === null ? (kind === "shell" ? "null" : "") : textOf(v));
const row = (v: Json, kind: "csv" | "tsv") => (Array.isArray(v) ? v : (fail(`${shown(v)} cannot be ${kind}-formatted, only array`) as Json[]));
const FORMATS: Record<string, (v: Json) => string> = {
  text: textOf,
  json: (v) => dump(v),
  csv: (v) => row(v, "csv").map((c) => (typeof c === "string" ? `"${c.replace(/"/g, '""')}"` : scalar(c, "csv"))).join(","),
  tsv: (v) => row(v, "tsv").map((c) => scalar(c, "csv").replace(/[\\\t\n\r]/g, (x) => ({ "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r" })[x]!)).join("\t"),
  html: (v) => textOf(v).replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&#39;", '"': "&quot;" })[c]!),
  uri: (v) => encodeURIComponent(textOf(v)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
  sh: (v) => (Array.isArray(v) ? v : [v]).map((c) => (typeof c === "string" ? `'${c.replace(/'/g, "'\\''")}'` : scalar(c, "shell"))).join(" "),
  base64: (v) => encodeBase(BASES.base64, toBytes(textOf(v))),
  base64d: (v) => {
    const { bytes } = decodeBase(BASES.base64, textOf(v).replace(/=+$/, ""));
    return bytes.length === 0 && textOf(v) !== "" ? (fail(`${shown(v)} is not valid base64 data`) as string) : fromBytes(bytes);
  },
};
const formatted = (name: string, v: Json) => (Object.hasOwn(FORMATS, name) ? FORMATS[name](v) : (fail(`${name} is not a valid format`) as string));

/** What the regular expression library says, for the mistakes people make. Each browser has its own words for them. */
const regexTrouble = (message: string) =>
  /missing \)|unterminated (group|parenthetical)/i.test(message) ? "end pattern with unmatched parenthesis"
  : /unmatched/i.test(message) ? "unmatched close parenthesis"
  : /character class|missing terminating \]/i.test(message) ? "premature end of char-class"
  : /nothing to repeat/i.test(message) ? "target of repeat operator is not specified"
  : /\\ at end/i.test(message) ? "end pattern at escape"
  : message.replace(/^Invalid regular expression: /, "");

const matches = (input: Json, re: Json, flags: Json): { offset: number; length: number; string: string; captures: { offset: number; length: number; string: string | null; name: string | null }[]; index: number }[] => {
  if (Array.isArray(re)) return matches(input, re[0] ?? null, re[1] ?? null);
  if (typeof input !== "string") return fail(`${shown(input)} cannot be matched, as it is not a string`);
  if (typeof re !== "string") return fail(`${kindOf(re)} not a string or array`);
  if (flags !== null && typeof flags !== "string") return fail(`${shown(flags)} is not a string`);
  const wanted = (flags as string | null) ?? "";
  const bad = wanted.match(/[^gimnpslx]/);
  if (bad) return fail(`${wanted} is not a valid modifier string`);
  let regex: RegExp;
  try {
    const source = wanted.includes("x") ? re.replace(/\\[^]|\[(?:\\[^]|[^\]])*\]|\s+|#[^\n]*/g, (m) => (/^[\s#]/.test(m) ? "" : m)) : re;
    regex = new RegExp(source, `gd${wanted.includes("i") ? "i" : ""}${/[sp]/.test(wanted) ? "s" : ""}${/[^\x20-\x7e]/.test(source + input) ? "u" : ""}`);
  } catch (e) {
    return fail(`Regex failure: ${regexTrouble((e as Error).message)}`);
  }
  // Offsets count characters, not the halves JavaScript keeps them in.
  const count = (text: string) => [...text].length;
  const found = [...input.matchAll(regex)].filter((m) => !(wanted.includes("n") && m[0] === ""));
  return (wanted.includes("g") ? found : found.slice(0, 1)).map((m) => {
    const spans = (m as unknown as { indices: ([number, number] | undefined)[] }).indices;
    const names = new Map(Object.entries((m as unknown as { indices: { groups?: Record<string, [number, number]> } }).indices.groups ?? {}).map(([name]) => [name, true]));
    // Groups are numbered as they are written, so their names come in that order too.
    const named = [...re.matchAll(/\\[^]|\[(?:\\[^]|[^\]])*\]|\((?:\?<(\w+)>|(?!\?))/g)].filter((g) => g[0][0] === "(").map((g) => (g[1] && names.has(g[1]) ? g[1] : null));
    return {
      offset: count(input.slice(0, m.index)), length: count(m[0]), string: m[0], index: m.index!,
      captures: spans.slice(1).map((span, i) => ({ offset: span ? count(input.slice(0, span[0])) : -1, length: span ? count(m[i + 1]) : 0, string: span ? m[i + 1] : null, name: named[i] ?? null })),
    };
  });
};
type Match = ReturnType<typeof matches>[0];
const matchObject = (m: Match): Json =>
  new Map<string, Json>([["offset", m.offset], ["length", m.length], ["string", m.string], ["captures", m.captures.map((c) => new Map<string, Json>([["offset", c.offset], ["length", c.length], ["string", c.string], ["name", c.name]]))]]);

// ---- Dates ---------------------------------------------------------------------------------

/** Seconds since 1970, from a number or from what gmtime gives. */
const seconds = (v: Json, name: string): number => {
  const p = plain(v);
  if (typeof p === "number") return p;
  if (!Array.isArray(p) || p.length < 6 || p.some((n) => typeof plain(n) !== "number")) return fail(`${name} ${name === "mktime" ? "requires array inputs" : "requires parsed datetime inputs"}`);
  const [y, month, d, h, min, s] = p.map((n) => plain(n) as number);
  return Date.UTC(y, month, d, h, min, 0) / 1000 + s;
};
const broken = (t: number): Json[] => {
  const d = new Date(t * 1000);
  return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds() + (t - Math.floor(t)), d.getUTCDay(), Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000)];
};
const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const strptime = (text: string, format: string): Json[] => {
  const full = format.replace(/%T/g, "%H:%M:%S").replace(/%F/g, "%Y-%m-%d").replace(/%R/g, "%H:%M").replace(/%D/g, "%m/%d/%y");
  const letters: string[] = [];
  const SHAPES: Record<string, string> = { Y: "(\\d{4})", y: "(\\d\\d)", m: "(\\d\\d?)", d: "\\s*(\\d\\d?)", e: "\\s*(\\d\\d?)", H: "(\\d\\d?)", I: "(\\d\\d?)", M: "(\\d\\d?)", S: "(\\d\\d?)", j: "(\\d{1,3})", Z: "([A-Za-z]+)", z: "(Z|[-+]\\d\\d:?\\d\\d)", a: "([A-Za-z]{3,9})", A: "([A-Za-z]{3,9})", b: "([A-Za-z]{3,9})", B: "([A-Za-z]{3,9})", h: "([A-Za-z]{3,9})", p: "([AaPp][Mm])", s: "(\\d+)", n: "\\s+", t: "\\s+", "%": "%" };
  const source = full.replace(/%([A-Za-z%])|([^])/g, (_, c, other) => {
    if (other !== undefined) return /\s/.test(other) ? "\\s*" : other.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    if (SHAPES[c]?.includes("(")) letters.push(c);
    return SHAPES[c] ?? "";
  });
  const m = text.match(new RegExp(`^${source}$`));
  if (!m) return fail(`date "${text}" does not match format "${format}"`) as unknown as Json[];
  const v = Object.fromEntries(letters.map((c, i) => [c, m[i + 1]]));
  if (v.s) return broken(Number(v.s));
  const month = v.b ?? v.B ?? v.h;
  const hour = Number(v.H ?? (v.I ? (Number(v.I) % 12) + (/^p/i.test(v.p ?? "") ? 12 : 0) : 0));
  const year = v.Y ? Number(v.Y) : v.y ? Number(v.y) + (Number(v.y) < 69 ? 2000 : 1900) : 1900;
  return broken(Date.UTC(year, month ? MONTH_NAMES.indexOf(month.slice(0, 3).toLowerCase()) : v.m ? Number(v.m) - 1 : 0, v.j ? Number(v.j) : Number(v.d ?? v.e ?? 1), hour, Number(v.M ?? 0), Number(v.S ?? 0)) / 1000);
};

// ---- Functions that take values ---------------------------------------------------------------

const sorted = (v: Json) => (Array.isArray(v) ? [...v].sort(compare) : (fail(`${shown(v)} cannot be sorted, as it is not an array`) as Json[]));
const byKeys = (v: Json, keys: Json): [item: Json, key: Json][] => toArray(v).map((item, i) => [item, (keys as Json[])[i]] as [Json, Json]).sort((a, b) => compare(a[1], b[1]));
const number = (v: Json) => (typeof plain(v) === "number" ? (plain(v) as number) : (fail(`${shown(v)} number required`) as number));
const parsed = (text: string) => {
  try {
    return parseJson(text);
  } catch (e) {
    if (e instanceof JsonError) return fail(`${e.message} (while parsing '${text}')`);
    throw e;
  }
};
const flat = (v: Json[], depth: number): Json[] => v.flatMap((x) => (Array.isArray(x) && depth > 0 ? flat(x, depth - 1) : [x]));
const lengthOf = (v: Json): Json => {
  const p = plain(v);
  if (p === null) return 0;
  if (typeof p === "number") return Math.abs(p);
  if (typeof p === "boolean") return fail(`${shown(v)} has no length`);
  return typeof p === "string" ? [...p].length : p instanceof Map ? p.size : p.length;
};
const trimmed = (v: Json, end: boolean, text: Json) => (typeof v !== "string" || typeof text !== "string" || text === "" || !(end ? v.endsWith(text) : v.startsWith(text)) ? v : end ? v.slice(0, -text.length) : v.slice(text.length));
const affix = (v: Json, text: Json, name: "startswith" | "endswith") => (typeof v === "string" && typeof text === "string" ? (name === "startswith" ? v.startsWith(text) : v.endsWith(text)) : fail(`${name}() requires string inputs`));
const positions = (v: Json, wanted: Json): Json => {
  if (v === null) return null;
  if (typeof v === "string" && typeof wanted === "string") return indicesOf([...v], [...wanted]);
  if (Array.isArray(v)) return indicesOf(v, Array.isArray(wanted) ? wanted : [wanted]);
  return get(v, wanted);
};
const extremes = (v: Json, keys: Json, least: boolean): Json => {
  let best = -1;
  toArray(v).forEach((_, i) => {
    const d = best < 0 ? 0 : compare((keys as Json[])[i], (keys as Json[])[best]);
    if (best < 0 || (least ? d < 0 : d >= 0)) best = i;
  });
  return best < 0 ? null : (v as Json[])[best];
};

const MATHS: Record<string, (x: number) => number> = {
  floor: Math.floor, ceil: Math.ceil, round: (x) => Math.sign(x) * Math.round(Math.abs(x)), trunc: Math.trunc, rint: Math.round, sqrt: Math.sqrt, cbrt: Math.cbrt, fabs: Math.abs,
  exp: Math.exp, exp2: (x) => 2 ** x, exp10: (x) => 10 ** x, log: Math.log, log2: Math.log2, log10: Math.log10, log1p: Math.log1p, expm1: Math.expm1,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
  significand: (x) => (x === 0 ? 0 : x / 2 ** Math.floor(Math.log2(Math.abs(x)))), logb: (x) => Math.floor(Math.log2(Math.abs(x))),
};

type Native = (v: Json, ...args: Json[]) => Json;
const NATIVES: Record<string, Native> = {
  ...Object.fromEntries(Object.entries(MATHS).map(([name, f]) => [`${name}/0`, (v: Json) => f(number(v))])),
  "pow/2": (_, x, y) => number(x) ** number(y),
  "atan2/2": (_, y, x) => Math.atan2(number(y), number(x)),
  "fmin/2": (_, x, y) => Math.min(number(x), number(y)),
  "fmax/2": (_, x, y) => Math.max(number(x), number(y)),
  "abs/0": (v) => (typeof plain(v) === "number" ? Math.abs(plain(v) as number) : fail(`${shown(v)} has no absolute value`)),
  "infinite/0": () => Infinity,
  "nan/0": () => NaN,
  "isinfinite/0": (v) => Math.abs(number(v)) === Infinity,
  "isnan/0": (v) => Number.isNaN(number(v)),
  "isnormal/0": (v) => Number.isFinite(number(v)) && Math.abs(number(v)) >= 2.2250738585072014e-308,
  "now/0": () => Date.now() / 1000,
  "not/0": (v) => !truthy(v),
  "length/0": lengthOf,
  "utf8bytelength/0": (v) => (typeof v === "string" ? toBytes(v).length : fail(`${shown(v)} only strings have UTF-8 byte length`)),
  "type/0": (v) => kindOf(v),
  "keys/0": (v) => (v instanceof Map ? sortedKeys(v) : Array.isArray(v) ? v.map((_, i) => i) : fail(`${shown(v)} has no keys`)),
  "keys_unsorted/0": (v) => (v instanceof Map ? [...v.keys()] : Array.isArray(v) ? v.map((_, i) => i) : fail(`${shown(v)} has no keys`)),
  "has/1": (v, k) => {
    const key = plain(k);
    if (v instanceof Map && typeof key === "string") return v.has(key);
    if (Array.isArray(v) && typeof key === "number") return key >= 0 && key < v.length;
    return fail(`Cannot check whether ${kindOf(v)} has a ${typeof key === "string" ? "string" : kindOf(key)} key`);
  },
  "contains/1": contains,
  "add/0": (v) => children(v).reduce<Json>((sum, [, x]) => operate("+", sum, x), null),
  "flatten/1": (v, depth) => (number(depth) < 0 ? fail("flatten depth must not be negative") : flat(children(v).map(([, x]) => x), number(depth))),
  "reverse/0": (v) => (typeof v === "string" ? [...v].reverse().join("") : v === null ? [] : Array.isArray(v) ? [...v].reverse() : fail(`Cannot reverse ${shown(v)}`)),
  "transpose/0": (v) => Array.from({ length: Math.max(0, ...toArray(v).map((r) => toArray(r).length)) }, (_, i) => (v as Json[][]).map((r) => r[i] ?? null)),
  "sort/0": sorted,
  "min/0": (v) => extremes(v, v, true),
  "max/0": (v) => extremes(v, v, false),
  "extreme/2": (v, keys, least) => extremes(v, keys, least as boolean),
  "ordered_by/1": (v, keys) => byKeys(v, keys).map(([item]) => item),
  "grouped_by/1": (v, keys) => {
    const groups: { key: Json; items: Json[] }[] = [];
    for (const [item, key] of byKeys(v, keys)) {
      const last = groups[groups.length - 1];
      if (last && compare(last.key, key) === 0) last.items.push(item);
      else groups.push({ key, items: [item] });
    }
    return groups.map((g) => g.items);
  },
  "tostring/0": textOf,
  "tonumber/0": (v) => {
    if (typeof v !== "string") return typeof plain(v) === "number" ? v : fail(`${shown(v)} cannot be parsed as a number`);
    const n = parsed(v);
    return typeof plain(n) === "number" ? plain(n) : fail(`${shown(v)} cannot be parsed as a number`);
  },
  "tojson/0": (v) => dump(v),
  "fromjson/0": (v) => (typeof v === "string" ? parsed(v) : fail(`${shown(v)} only strings can be parsed`)),
  "startswith/1": (v, text) => affix(v, text, "startswith"),
  "endswith/1": (v, text) => affix(v, text, "endswith"),
  "ltrimstr/1": (v, text) => trimmed(v, false, text),
  "rtrimstr/1": (v, text) => trimmed(v, true, text),
  ...Object.fromEntries((["trim", "ltrim", "rtrim"] as const).map((name) => [`${name}/0`, (v: Json) => (typeof v === "string" ? v[{ trim: "trim", ltrim: "trimStart", rtrim: "trimEnd" }[name] as "trim"]() : fail(`${shown(v)} cannot be trimmed`))])),
  "explode/0": (v) => (typeof v === "string" ? [...v].map((c) => c.codePointAt(0)!) : fail("explode input must be a string")),
  "implode/0": (v) => (Array.isArray(v) ? v.map((n) => String.fromCodePoint(number(n))).join("") : fail("implode input must be an array")),
  "split/1": (v, by) => (typeof v === "string" && typeof by === "string" ? operate("/", v, by) : fail("split input and separator must be strings")),
  "split/2": (v, re, flags) => {
    let at = 0;
    const parts = matches(v, re, `g${flags ?? ""}`).map((m) => {
      const part = (v as string).slice(at, m.index);
      at = m.index + m.string.length;
      return part;
    });
    return [...parts, (v as string).slice(at)];
  },
  "joined/1": (v, glue) => {
    const items = children(v).map(([, x]) => x);
    if (items.length === 0) return "";
    return items.reduce<Json>((text, x, i) => operate("+", i === 0 ? "" : operate("+", text, glue), x === null ? "" : typeof x === "boolean" || typeof plain(x) === "number" ? dump(x) : x), "");
  },
  "indices/1": positions,
  "index/1": (v, x) => ((positions(v, x) as Json[] | null) ?? [])[0] ?? null,
  "rindex/1": (v, x) => ((positions(v, x) as Json[] | null) ?? []).slice(-1)[0] ?? null,
  "test/2": (v, re, flags) => matches(v, re, flags).length > 0,
  "setpath/2": (v, path, value) => (Array.isArray(path) ? setPath(v, path, () => value) : fail("Path must be specified as an array")),
  "delpaths/1": (v, paths) => (Array.isArray(paths) ? deletePaths(v, paths) : fail("Paths must be specified as an array")),
  "gmtime/0": (v) => broken(number(v)),
  "localtime/0": (v) => broken(number(v) - new Date(number(v) * 1000).getTimezoneOffset() * 60),
  "mktime/0": (v) => (Array.isArray(v) ? Math.floor(seconds(v, "mktime")) : fail("mktime requires array inputs")),
  "strftime/1": (v, format) => (typeof format === "string" ? strftime(format, new Date(seconds(v, "strftime/1") * 1000), true) : fail("strftime/1 requires a string format")),
  "strflocaltime/1": (v, format) => (typeof format === "string" ? strftime(format, new Date(seconds(v, "strflocaltime/1") * 1000)) : fail("strflocaltime/1 requires a string format")),
  "strptime/1": (v, format) => (typeof v === "string" ? strptime(v, String(format)) : fail(`strptime/1 requires string inputs and arguments`)),
};

/** Functions that need the program, not only values: how many arguments each takes. */
const SPECIAL = ["empty/0", "error/0", "error/1", "path/1", "getpath/1", "recurse/1", "range/1", "range/2", "range/3", "until/2", "while/2", "repeat/1", "input/0", "inputs/0", "debug/0", "stderr/0", "input_filename/0", "input_line_number/0", "env/0", "halt/0", "halt_error/1", "match/2", "sub/3", "builtins/0", "get_search_list/0"];

let prelude: Map<string, Definition> | undefined;
const library = () => (prelude ??= new Map(parseDefinitions(PRELUDE).map((d) => [`${d.name}/${d.params.length}`, d])));

// ---- Checking names before running ---------------------------------------------------------------

const boundBy = (p: Pattern): string[] => ("var" in p ? [p.var] : "array" in p ? p.array.flatMap(boundBy) : p.object.flatMap((e) => [...(e.bind ? [e.bind] : []), ...(e.value ? boundBy(e.value) : [])]));

/** Names a program uses that nobody defined. */
const unknownNames = (node: Node, given: string[]): string[] => {
  const problems: string[] = [];
  const visit = (n: Node | undefined, names: Set<string>): void => {
    if (!n) return;
    const inside = (...more: string[]) => new Set([...names, ...more]);
    switch (n.t) {
      case "var":
        if (!names.has(`$${n.name}`) && n.name !== "ENV") problems.push(`$${n.name} is not defined`);
        return;
      case "break":
        if (!names.has(`*${n.name}`)) problems.push(`$*label-${n.name} is not defined`);
        return;
      case "call": {
        const key = `${n.name}/${n.args.length}`;
        if (!names.has(key) && !(library().has(key) && !PRIVATE.has(key)) && !(Object.hasOwn(NATIVES, key) && !PRIVATE.has(key)) && !SPECIAL.includes(key)) problems.push(`${key} is not defined`);
        n.args.forEach((a) => visit(a, names));
        return;
      }
      case "def": {
        const { name, params, body } = n.def;
        const own = `${name}/${params.length}`;
        visit(body, inside(own, ...params.flatMap((p) => (p.startsWith("$") ? [p, `${p.slice(1)}/0`] : [`${p}/0`]))));
        visit(n.rest, inside(own));
        return;
      }
      case "as": {
        visit(n.source, names);
        visit(n.body, inside(...n.patterns.flatMap(boundBy).map((v) => `$${v}`)));
        return;
      }
      case "label":
        visit(n.body, inside(`*${n.name}`));
        return;
      case "reduce":
      case "foreach": {
        const more = inside(...boundBy(n.pattern).map((v) => `$${v}`));
        visit(n.source, names);
        visit(n.start, names);
        visit(n.update, more);
        if (n.t === "foreach") visit(n.extract, more);
        return;
      }
      case "string":
        n.parts.forEach((p) => typeof p !== "string" && visit(p, names));
        return;
      case "object":
        n.entries.forEach((e) => (visit(e.key, names), visit(e.value, names)));
        return;
      default:
        for (const child of Object.values(n)) if (child && typeof child === "object" && "t" in child) visit(child as Node, names);
    }
  };
  visit(node, new Set(given.map((v) => `$${v}`)));
  return problems;
};

// ---- Running ---------------------------------------------------------------------------------------

class Runner {
  private steps = 0;
  constructor(private readonly outside: Outside) {}

  /** Every result of a node, with the place it comes from while `where` is not undefined. */
  *run(n: Node, v: Json, where: Where, scope: Scope): Generator<Out, void, undefined> {
    if (++this.steps > MOST_STEPS) throw new ProgramError("the playground stops programs that go on for this long");
    /** Results that are not a part of the input have no place. */
    const nowhere: Where = where === undefined ? undefined : null;
    switch (n.t) {
      case "dot": return yield [v, where];
      case "literal": return yield [n.value, nowhere];
      case "recurse": return yield* this.recurse({ t: "try", body: { t: "each", of: { t: "dot" } } }, v, where, scope);
      case "empty": return;
      case "index":
        for (const [of, at] of this.run(n.of, v, where, scope)) for (const key of this.values(n.key, v, scope)) yield this.step(of, at, key);
        return;
      case "slice":
        for (const [of, at] of this.run(n.of, v, where, scope))
          for (const to of n.to ? this.values(n.to, v, scope) : [null])
            for (const from of n.from ? this.values(n.from, v, scope) : [null]) yield this.step(of, at, new Map<string, Json>([["start", from], ["end", to]]));
        return;
      case "each":
        for (const [of, at] of this.run(n.of, v, where, scope)) {
          if (at === null) fail(`Invalid path expression with result ${short(of, 29)}`);
          for (const [key, value] of children(of)) yield [value, at && [...at, key]];
        }
        return;
      case "neg":
        for (const x of this.values(n.of!, v, scope)) yield [typeof plain(x) === "number" ? -(plain(x) as number) : fail(`${shown(x)} cannot be negated`), nowhere];
        return;
      case "array": return yield [n.of ? [...this.values(n.of, v, scope)] : [], nowhere];
      case "object":
        for (const o of this.object(n.entries, 0, new Map(), v, scope)) yield [o, nowhere];
        return;
      case "string":
        for (const s of this.string(n.parts, n.format ?? "text", v, scope)) yield [s, nowhere];
        return;
      case "format": return yield [formatted(n.name, v), nowhere];
      case "pipe":
        for (const [x, at] of this.run(n.a, v, where, scope)) yield* this.run(n.b, x, at, scope);
        return;
      case "comma":
        yield* this.run(n.a, v, where, scope);
        yield* this.run(n.b, v, where, scope);
        return;
      case "and":
      case "or":
        for (const a of this.values(n.a, v, scope)) {
          if (truthy(a) === (n.t === "or")) yield [n.t === "or", nowhere];
          else for (const b of this.values(n.b, v, scope)) yield [truthy(b), nowhere];
        }
        return;
      case "alt": {
        let any = false;
        try {
          for (const out of this.run(n.a, v, where, scope)) if (truthy(out[0])) {
            any = true;
            yield out;
          }
        } catch (e) {
          if (!(e instanceof JqError)) throw e;
        }
        if (!any) yield* this.run(n.b, v, where, scope);
        return;
      }
      case "op":
        // The right side goes round more slowly.
        for (const b of this.values(n.b, v, scope)) for (const a of this.values(n.a, v, scope)) yield [operate(n.op, a, b), nowhere];
        return;
      case "assign":
        for (const x of this.assign(n.op, n.a, n.b, v, scope)) yield [x, nowhere];
        return;
      case "if":
        for (const test of this.values(n.test, v, scope)) {
          if (truthy(test)) yield* this.run(n.then, v, where, scope);
          else if (n.else) yield* this.run(n.else, v, where, scope);
          else yield [v, where];
        }
        return;
      case "try":
        try {
          yield* this.run(n.body, v, where, scope);
        } catch (e) {
          if (!(e instanceof JqError)) throw e;
          if (n.handler) yield* this.run(n.handler, e.value, nowhere, scope);
        }
        return;
      case "reduce":
        for (const [start, at] of this.run(n.start, v, where, scope)) {
          let state: Out = [start, at];
          for (const x of this.values(n.source, v, scope)) for (const s of this.bind(n.pattern, x, scope, scope, x)) {
            let last: Out = [null, nowhere];
            for (const out of this.run(n.update, state[0], state[1], s)) last = out;
            state = last;
          }
          yield state;
        }
        return;
      case "foreach":
        for (const [start, at] of this.run(n.start, v, where, scope)) {
          let state: Out = [start, at];
          for (const x of this.values(n.source, v, scope)) for (const s of this.bind(n.pattern, x, scope, scope, x)) {
            for (const out of this.run(n.update, state[0], state[1], s)) {
              state = out;
              if (n.extract) yield* this.run(n.extract, out[0], out[1], s);
              else yield out;
            }
          }
        }
        return;
      case "def": return yield* this.run(n.rest, v, where, { fn: `${n.def.name}/${n.def.params.length}`, def: n.def, next: scope });
      case "as": return yield* this.as(n, v, where, scope);
      case "var": return yield [this.variable(n.name, scope), nowhere];
      case "label": {
        const id = {};
        try {
          yield* this.run(n.body, v, where, { label: n.name, id, next: scope });
        } catch (e) {
          if (!(e instanceof Break) || e.label !== id) throw e;
        }
        return;
      }
      case "break": {
        let s = scope;
        while (s && !("label" in s && s.label === n.name)) s = s.next;
        throw new Break((s as { id: object }).id);
      }
      case "call": return yield* this.call(n.name, n.args, v, where, scope);
    }
  }

  *values(n: Node, v: Json, scope: Scope): Generator<Json, void, undefined> {
    for (const [x] of this.run(n, v, undefined, scope)) yield x;
  }

  private step(of: Json, at: Where, key: Json): Out {
    if (at === null) fail(`Invalid path expression with result ${short(of, 29)}`);
    return [get(of, key), at && [...at, key]];
  }

  private *paths(n: Node, v: Json, scope: Scope): Generator<Path, void, undefined> {
    for (const [x, at] of this.run(n, v, [], scope)) yield at ?? (fail(`Invalid path expression with result ${short(x, 29)}`) as unknown as Path);
  }

  private *object(entries: { key: Node; value: Node }[], i: number, made: Obj, v: Json, scope: Scope): Generator<Obj, void, undefined> {
    if (i === entries.length) return yield made;
    for (const key of this.values(entries[i].key, v, scope)) {
      if (typeof key !== "string") fail("Object keys must be strings");
      for (const value of this.values(entries[i].value, v, scope)) yield* this.object(entries, i + 1, new Map(made).set(key as string, value), v, scope);
    }
  }

  /** The last interpolation goes round more slowly. */
  private *string(parts: (string | Node)[], format: string, v: Json, scope: Scope): Generator<string, void, undefined> {
    if (parts.length === 0) return yield "";
    const last = parts[parts.length - 1];
    for (const end of typeof last === "string" ? [last] : this.values(last, v, scope))
      for (const start of this.string(parts.slice(0, -1), format, v, scope)) yield start + (typeof last === "string" ? (end as string) : formatted(format, end));
  }

  private *assign(op: string, target: Node, source: Node, v: Json, scope: Scope): Generator<Json, void, undefined> {
    if (op === "|=") {
      const gone: Json[] = [];
      let result = v;
      for (const path of [...this.paths(target, v, scope)]) {
        let next: Json | undefined;
        for (const x of this.values(source, getPath(result, path), scope)) {
          next = x;
          break;
        }
        if (next === undefined) gone.push(path);
        else result = setPath(result, path, () => next!);
      }
      return yield gone.length > 0 ? deletePaths(result, gone) : result;
    }
    for (const x of this.values(source, v, scope)) {
      let result = v;
      for (const path of [...this.paths(target, v, scope)]) result = setPath(result, path, (old) => (op === "=" ? x : op === "//=" ? (truthy(old) ? old : x) : operate(op[0], old, x)));
      yield result;
    }
  }

  // ---- Names ----

  private variable(name: string, scope: Scope): Json {
    for (let s = scope; s; s = s.next) if ("var" in s && s.var === name) return s.value;
    if (name === "ENV") return this.environment();
    throw new ProgramError(`$${name} is not defined`);
  }
  private environment(): Json {
    return new Map(Object.entries(this.outside.env));
  }

  /** The scopes a pattern gives: one for each way its keys can be worked out. */
  private *bind(p: Pattern, x: Json, scope: Scope, outer: Scope, dot: Json): Generator<Scope, void, undefined> {
    if ("var" in p) return yield { var: p.var, value: x, next: scope };
    if ("array" in p) return yield* this.each(p.array.map((item, i) => ({ item, of: () => (Array.isArray(x) || x === null ? get(x, i) : (fail(`Cannot index ${kindOf(x)} with number`) as Json)) })), scope, outer, dot);
    const go = function* (this: Runner, i: number, s: Scope): Generator<Scope, void, undefined> {
      if (i === p.object.length) return yield s;
      const { key, bind, value } = p.object[i];
      for (const k of typeof key === "string" ? [key] : this.values(key, dot, s)) {
        if (typeof k !== "string") fail(`Cannot index ${kindOf(x)} with ${kindOf(k)}`);
        const found = get(x, k);
        const next: Scope = bind ? { var: bind, value: found, next: s } : s;
        if (!value) yield* go.call(this, i + 1, next);
        else for (const inner of this.bind(value, found, next, outer, dot)) yield* go.call(this, i + 1, inner);
      }
    };
    yield* go.call(this, 0, scope);
  }
  private *each(items: { item: Pattern; of: () => Json }[], scope: Scope, outer: Scope, dot: Json): Generator<Scope, void, undefined> {
    if (items.length === 0) return yield scope;
    for (const s of this.bind(items[0].item, items[0].of(), scope, outer, dot)) yield* this.each(items.slice(1), s, outer, dot);
  }

  private *as(n: Node & { t: "as" }, v: Json, where: Where, scope: Scope): Generator<Out, void, undefined> {
    const names = n.patterns.length > 1 ? n.patterns.flatMap(boundBy) : [];
    // With several patterns, the variables of the others are null.
    const base = names.reduce<Scope>((s, name) => ({ var: name, value: null, next: s }), scope);
    for (const x of this.values(n.source, v, scope)) {
      for (const [i, pattern] of n.patterns.entries()) {
        try {
          for (const s of this.bind(pattern, x, base, scope, v)) yield* this.run(n.body, v, where, s);
          break;
        } catch (e) {
          if (!(e instanceof JqError) || i === n.patterns.length - 1) throw e;
        }
      }
    }
  }

  private *call(name: string, args: Node[], v: Json, where: Where, scope: Scope): Generator<Out, void, undefined> {
    const key = `${name}/${args.length}`;
    for (let s = scope; s; s = s.next) {
      if ("arg" in s && args.length === 0 && s.arg === name) return yield* this.run(s.node, v, where, s.scope);
      if ("fn" in s && s.fn === key) return yield* this.enter(s.def, args, v, where, scope, s);
    }
    const defined = library().get(key);
    if (defined) return yield* this.enter(defined, args, v, where, scope, null);
    if (Object.hasOwn(NATIVES, key)) {
      const nowhere: Where = where === undefined ? undefined : null;
      const go = function* (this: Runner, left: Node[], ready: Json[]): Generator<Out, void, undefined> {
        if (left.length === 0) return yield [NATIVES[key](v, ...ready), nowhere];
        for (const x of this.values(left[left.length - 1], v, scope)) yield* go.call(this, left.slice(0, -1), [x, ...ready]);
      };
      return yield* go.call(this, args, []);
    }
    yield* this.special(key, args, v, where, scope);
  }

  /** Run a function: its arguments are programs that keep the names of where they were written. */
  private *enter(def: Definition, args: Node[], v: Json, where: Where, outer: Scope, home: Scope): Generator<Out, void, undefined> {
    const go = function* (this: Runner, i: number, s: Scope): Generator<Out, void, undefined> {
      if (i === args.length) return yield* this.run(def.body, v, where, s);
      const param = def.params[i];
      if (!param.startsWith("$")) return yield* go.call(this, i + 1, { arg: param, node: args[i], scope: outer, next: s });
      const name = param.slice(1);
      for (const x of this.values(args[i], v, outer)) {
        const bound: Scope = { var: name, value: x, next: s };
        yield* go.call(this, i + 1, { arg: name, node: { t: "var", name }, scope: bound, next: bound });
      }
    };
    yield* go.call(this, 0, home);
  }

  private *recurse(f: Node, v: Json, where: Where, scope: Scope): Generator<Out, void, undefined> {
    yield [v, where];
    for (const [x, at] of this.run(f, v, where, scope)) yield* this.recurse(f, x, at, scope);
  }

  private *special(key: string, args: Node[], v: Json, where: Where, scope: Scope): Generator<Out, void, undefined> {
    const nowhere: Where = where === undefined ? undefined : null;
    const [a, b, c] = args;
    switch (key) {
      case "empty/0": return;
      case "error/0": throw new JqError(v);
      case "error/1":
        for (const x of this.values(a, v, scope)) throw new JqError(x);
        return;
      case "path/1":
        for (const path of this.paths(a, v, scope)) yield [path, nowhere];
        return;
      case "getpath/1":
        for (const path of this.values(a, v, scope)) {
          if (!Array.isArray(path)) return void fail("Path must be specified as an array");
          yield [getPath(v, path), where && [...where, ...path]];
        }
        return;
      case "recurse/1": return yield* this.recurse(a, v, where, scope);
      case "range/1":
      case "range/2":
      case "range/3":
        for (const from of b ? this.values(a, v, scope) : [0]) for (const to of this.values(b ?? a, v, scope)) for (const by of c ? this.values(c, v, scope) : [1]) {
          const [start, end, step] = [from, to, by].map((x) => (typeof plain(x) === "number" ? (plain(x) as number) : (fail("Range bounds must be numeric") as number)));
          if (step === 0) continue;
          for (let i = start; step > 0 ? i < end : i > end; i += step) {
            if (++this.steps > MOST_STEPS) throw new ProgramError("the playground stops programs that go on for this long");
            yield [i, nowhere];
          }
        }
        return;
      case "until/2":
      case "while/2":
      case "repeat/1": {
        // Loops, not calls: they can go round many times.
        const go = function* (this: Runner, x: Json, at: Where): Generator<Out, void, undefined> {
          if (key === "repeat/1") {
            yield [x, at];
            for (const [y, next] of this.run(a, x, at, scope)) yield* go.call(this, y, next);
            return;
          }
          let state: Out = [x, at];
          for (;;) {
            const [stop] = this.values(a, state[0], scope);
            if (truthy(stop ?? null) === (key === "until/2")) {
              if (key === "until/2") yield state;
              return;
            }
            if (key === "while/2") yield state;
            const nexts = [...this.run(b, state[0], state[1], scope)];
            if (nexts.length !== 1) {
              for (const [y, next] of nexts) yield* go.call(this, y, next);
              return;
            }
            state = nexts[0];
          }
        };
        return yield* go.call(this, v, where);
      }
      case "input/0": {
        const next = this.outside.next();
        return yield [next === undefined ? fail("No more inputs") : next, nowhere];
      }
      case "inputs/0":
        for (let next = this.outside.next(); next !== undefined; next = this.outside.next()) yield [next, nowhere];
        return;
      case "debug/0":
        this.outside.stderr(`["DEBUG:",${dump(v)}]\n`);
        return yield [v, where];
      case "stderr/0":
        this.outside.stderr(textOf(v));
        return yield [v, where];
      case "input_filename/0": return yield [this.outside.file(), nowhere];
      case "input_line_number/0": return yield [this.outside.line(), nowhere];
      case "env/0": return yield [this.environment(), nowhere];
      case "halt/0": throw new Halt(0);
      case "halt_error/1":
        for (const code of this.values(a, v, scope)) throw typeof plain(code) === "number" ? new Halt(plain(code) as number, v) : new JqError(`${shown(v)} halt_error/1: number required`);
        return;
      case "match/2":
        for (const flags of this.values(b, v, scope)) for (const re of this.values(a, v, scope)) for (const m of matches(v, re, flags)) yield [matchObject(m), nowhere];
        return;
      case "sub/3":
        for (const flags of this.values(c, v, scope)) for (const re of this.values(a, v, scope)) {
          const found = matches(v, re, flags);
          // One text for each way the replacements can be worked out.
          let results: { text: string; at: number }[] = [{ text: "", at: 0 }];
          for (const m of found) {
            const named: Json = new Map(m.captures.filter((x) => x.name !== null).map((x) => [x.name!, x.string]));
            const replacements = [...this.values(b, named, scope)];
            results = replacements.flatMap((r) => results.map(({ text, at }) => ({ text: text + (v as string).slice(at, m.index) + (typeof r === "string" ? r : (fail(`${shown(named)} cannot be added to a string`) as string)), at: m.index + m.string.length })));
          }
          for (const { text, at } of results) yield [text + (v as string).slice(at), nowhere];
        }
        return;
      case "builtins/0": return yield [[...library().keys(), ...Object.keys(NATIVES), ...SPECIAL].filter((k) => !PRIVATE.has(k)), nowhere];
      default: return yield [[], nowhere];
    }
  }
}

export interface Compiled {
  run(input: Json, outside: Outside): Generator<Json, void, undefined>;
}
/** Read a program. Throws ProgramError; `problems` has one entry for each thing that is wrong. */
export const compile = (source: string, variables: Record<string, Json> = {}): Compiled => {
  const tree = parseProgram(source);
  const problems = unknownNames(tree, Object.keys(variables));
  if (problems.length > 0) throw Object.assign(new ProgramError(problems[0]), { problems });
  const scope = Object.entries(variables).reduce<Scope>((next, [name, value]) => ({ var: name, value, next }), null);
  return { run: (input, outside) => new Runner(outside).values(tree, input, scope) };
};
