/** Small tools for the cluster: amounts, labels, names, times. */
import type { KObject, Labels, LabelSelector, PodSpec, Quantities, Requirement } from "./types";

// ---- Objects ------------------------------------------------------------------

export const copy = <T>(value: T): T => structuredClone(value);

/** Same content, whatever the order of the keys. */
export const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = (o: object) => Object.keys(o).filter((k) => (o as Labels)[k] !== undefined);
  const mine = keys(a);
  return mine.length === keys(b).length && mine.every((k) => same((a as Labels)[k], (b as Labels)[k]));
};

/** JSON with its keys in order, so that equal objects give equal text. */
export const stable = (value: unknown): string =>
  JSON.stringify(value, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

// ---- Names ----------------------------------------------------------------------

/** The letters Kubernetes uses in names: no vowels, so that they spell nothing. */
const LETTERS = "bcdfghjklmnpqrstvwxz2456789";

export const suffix = (length = 5) => Array.from({ length }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join("");

/** The pod-template-hash of a template: a number of ten digits, written with these letters. The same template always gets the same one. */
export const templateHash = (template: unknown): string => {
  const text = stable(template);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return [...String(1_000_000_000 + ((hash >>> 0) % 3_294_967_296))].map((d) => "456789bcdf"[Number(d)]).join("");
};

const HEX = "0123456789abcdef";
export const hex = (length: number) => Array.from({ length }, () => HEX[Math.floor(Math.random() * 16)]).join("");
export const newUid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;

// ---- Amounts --------------------------------------------------------------------

const UNITS: Record<string, number> = { n: 1e-9, u: 1e-6, m: 1e-3, "": 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18, Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60 };

/** "100m" -> 0.1, "128Mi" -> 134217728. */
export const amount = (q: string | number | undefined): number => {
  if (q === undefined || q === null) return 0;
  const m = String(q).match(/^([+-]?[\d.]+(?:[eE][+-]?\d+)?)([a-zA-Z]*)$/);
  return m && m[2] in UNITS ? Number(m[1]) * UNITS[m[2]] : NaN;
};

/** A sum as Kubernetes writes it: 0.95 -> "950m"; memory in the largest unit that fits exactly. */
export const quantity = (value: number, resource: string): string => {
  if (/memory|storage/.test(resource)) {
    for (const unit of ["Gi", "Mi", "Ki"]) if (value >= UNITS[unit] && value % UNITS[unit] === 0) return `${value / UNITS[unit]}${unit}`;
    return String(Math.round(value));
  }
  const milli = Math.round(value * 1000);
  return milli % 1000 === 0 ? String(milli / 1000) : `${milli}m`;
};

export const requestsOf = (spec: PodSpec, what: "requests" | "limits" = "requests"): Record<string, number> => {
  const total: Record<string, number> = {};
  const add = (into: Record<string, number>, from: Quantities = {}) => {
    for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + amount(v);
  };
  spec.containers.forEach((c) => add(total, c.resources?.[what]));
  for (const c of spec.initContainers ?? []) {
    if (c.restartPolicy === "Always") add(total, c.resources?.[what]);
    // The others run before the rest and on their own: only the largest one counts.
    else for (const [k, v] of Object.entries(c.resources?.[what] ?? {})) total[k] = Math.max(total[k] ?? 0, amount(v));
  }
  return total;
};

// ---- Labels -----------------------------------------------------------------------

const meets = (labels: Labels, { key, operator, values = [] }: Requirement): boolean => {
  const has = Object.hasOwn(labels, key);
  switch (operator) {
    case "In": return has && values.includes(labels[key]);
    case "NotIn": return !has || !values.includes(labels[key]);
    case "Exists": return has;
    case "DoesNotExist": return !has;
    case "Gt": return has && Number(labels[key]) > Number(values[0]);
    case "Lt": return has && Number(labels[key]) < Number(values[0]);
    default: return false;
  }
};

/** Whether the labels fit. No selector fits nothing; an empty one fits everything. */
export const matches = (selector: LabelSelector | undefined, labels: Labels = {}): boolean =>
  !!selector &&
  Object.entries(selector.matchLabels ?? {}).every(([k, v]) => labels[k] === v) &&
  (selector.matchExpressions ?? []).every((r) => meets(labels, r));

/** "app=web,tier!=cache,env in (a,b),!old" -> requirements, or null when it cannot be read. */
export const parseSelector = (text: string): Requirement[] | null => {
  const parts = text.match(/(?:[^,(]|\([^)]*\))+/g) ?? [];
  const all: Requirement[] = [];
  for (const part of parts.map((p) => p.trim()).filter(Boolean)) {
    const set = part.match(/^([\w./-]+)\s+(in|notin)\s+\(([^)]*)\)$/);
    const equal = part.match(/^([\w./-]+)\s*(==|=|!=)\s*([\w.-]*)$/);
    const alone = part.match(/^(!?)\s*([\w./-]+)$/);
    if (set) all.push({ key: set[1], operator: set[2] === "in" ? "In" : "NotIn", values: set[3].split(",").map((v) => v.trim()) });
    else if (equal) all.push({ key: equal[1], operator: equal[2] === "!=" ? "NotIn" : "In", values: [equal[3]] });
    else if (alone) all.push({ key: alone[2], operator: alone[1] ? "DoesNotExist" : "Exists" });
    else return null;
  }
  return all;
};

/** A selector as tables and descriptions show it: "app=web,tier in (a,b)". */
export const selectorText = (selector: LabelSelector | undefined, none = "<none>"): string => {
  const words = [
    ...Object.entries(selector?.matchLabels ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`),
    ...(selector?.matchExpressions ?? []).map(({ key, operator, values = [] }) => (operator === "Exists" ? key : operator === "DoesNotExist" ? `!${key}` : `${key} ${operator.toLowerCase()} (${[...values].sort().join(",")})`)),
  ];
  return words.join(",") || none;
};

export const labelText = (labels: Labels | undefined, none = "<none>") => Object.entries(labels ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join(",") || none;

// ---- Times ------------------------------------------------------------------------

/** Times of the API have no fractions of a second. */
export const stamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

/** How long something took, or how old it is: 5s, 2m10s, 3h, 4d2h. */
export const duration = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  if (s < -1) return "<invalid>";
  if (s < 0) return "0s";
  if (s < 120) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 10) return s % 60 ? `${m}m${s % 60}s` : `${m}m`;
  if (m < 180) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 8) return m % 60 ? `${h}h${m % 60}m` : `${h}h`;
  if (h < 48) return `${h}h`;
  const d = Math.floor(h / 24);
  if (h < 24 * 8) return h % 24 ? `${d}d${h % 24}h` : `${d}d`;
  if (d < 365 * 2) return `${d}d`;
  return `${Math.floor(d / 365)}y`;
};

// ---- Owners -----------------------------------------------------------------------

export const ownerOf = (o: KObject) => o.metadata.ownerReferences?.find((r) => r.controller);
export const isOwnedBy = (o: KObject, owner: KObject) => ownerOf(o)?.uid === owner.metadata.uid;
export const asOwner = (o: KObject) => ({ apiVersion: o.apiVersion, kind: o.kind, name: o.metadata.name, uid: o.metadata.uid!, controller: true, blockOwnerDeletion: true });
