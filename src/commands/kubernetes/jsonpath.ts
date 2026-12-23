/** The JSONPath of kubectl: {.items[*].metadata.name}, {range ...}{end}, filters. */
import type { Loose } from "@/lib/k8s/types";
import { KubectlError } from "./context";

type Step =
  | { kind: "field"; name: string }
  | { kind: "all" }
  | { kind: "deep" }
  | { kind: "slice"; from?: number; to?: number; step?: number; one?: boolean }
  | { kind: "names"; names: string[] }
  | { kind: "filter"; left: Step[]; op?: string; right?: unknown };
type Part = { text: string } | { path: Step[] } | { range: Step[]; body: Part[] };

const bad = (text: string, why: string): never => {
  throw new KubectlError(`error parsing jsonpath ${text}, ${why}`);
};

const unquote = (s: string) => s.slice(1, -1).replace(/\\(.)/g, (_, c: string) => ({ n: "\n", t: "\t", r: "\r" })[c] ?? c);

/** ".items[?(@.a==1)].b" -> its steps. */
const readPath = (text: string, whole: string): Step[] => {
  const steps: Step[] = [];
  let rest = text.trim().replace(/^[$@]/, "");
  while (rest) {
    let m: RegExpMatchArray | null;
    if (rest.startsWith("..")) {
      steps.push({ kind: "deep" });
      rest = /^\.\.[\w[]/.test(rest) ? (rest[2] === "[" ? rest.slice(2) : rest.slice(1)) : rest.slice(2);
    } else if (/^\.\*/.test(rest)) {
      steps.push({ kind: "all" });
      rest = rest.slice(2);
    } else if ((m = rest.match(/^\.?((?:\\.|[^.[\]\\\s'"(){}|=<>!,])+)/))) {
      steps.push({ kind: "field", name: m[1].replace(/\\(.)/g, "$1") });
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("[?(")) {
      const end = rest.indexOf(")]");
      if (end < 0) bad(whole, "unterminated filter");
      const inside = rest.slice(3, end);
      const parts = inside.match(/^(.*?)\s*(==|!=|<=|>=|<|>)\s*(.*)$/s);
      const value = parts?.[3].trim();
      steps.push({ kind: "filter", left: readPath(parts ? parts[1] : inside, whole), op: parts?.[2], right: value === undefined ? undefined : /^["']/.test(value) ? unquote(value) : /^(true|false)$/.test(value) ? value === "true" : value.startsWith("@") || value.startsWith("$") ? readPath(value, whole) : Number(value) });
      rest = rest.slice(end + 2);
    } else if ((m = rest.match(/^\[((?:'(?:\\.|[^'])*'|"(?:\\.|[^"])*"|[^\]])*)\]/))) {
      const inside = m[1].trim();
      if (inside === "*" || inside === "") steps.push({ kind: "all" });
      else if (/^['"]/.test(inside)) steps.push({ kind: "names", names: (inside.match(/'(?:\\.|[^'])*'|"(?:\\.|[^"])*"/g) ?? []).map(unquote) });
      else if (/^-?\d*(:-?\d*){0,2}$/.test(inside)) {
        const [from, to, step] = inside.split(":").map((n) => (n === "" ? undefined : Number(n)));
        steps.push(inside.includes(":") ? { kind: "slice", from, to, step } : { kind: "slice", from, one: true });
      } else if (/^-?\d+(,-?\d+)+$/.test(inside)) steps.push({ kind: "names", names: inside.split(",") });
      else bad(whole, `invalid array index ${inside}`);
      rest = rest.slice(m[0].length);
    } else if (rest === ".") rest = "";
    else bad(whole, `unrecognized character in action: U+${rest.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")} '${rest[0]}'`);
  }
  return steps;
};

const read = (template: string): Part[] => {
  const root: Part[] = [];
  const open: { range: Step[]; body: Part[] }[] = [];
  const add = (p: Part) => (open.length ? open[open.length - 1].body : root).push(p);
  for (let i = 0; i < template.length; ) {
    if (template[i] !== "{") {
      const end = template.indexOf("{", i);
      add({ text: template.slice(i, end < 0 ? undefined : end) });
      i = end < 0 ? template.length : end;
      continue;
    }
    let quote = "";
    let end = i + 1;
    for (; end < template.length && (quote || template[end] !== "}"); end++) {
      const c = template[end];
      if (c === "\\") end++;
      else if (quote) quote = c === quote ? "" : quote;
      else if (c === '"' || c === "'") quote = c;
    }
    if (end >= template.length) bad(template, "unclosed action");
    const inside = template.slice(i + 1, end).trim();
    i = end + 1;
    if (inside === "end") {
      if (!open.length) bad(template, "not in range, nothing to end");
      add2(open.pop()!, open, root);
    } else if (/^range\b/.test(inside)) open.push({ range: readPath(inside.slice(5), template), body: [] });
    else if (/^["']/.test(inside)) add({ text: unquote(inside) });
    else add({ path: readPath(inside, template) });
  }
  if (open.length) bad(template, "unterminated range");
  return root;
};
const add2 = (done: { range: Step[]; body: Part[] }, open: { body: Part[] }[], root: Part[]) => void (open.length ? open[open.length - 1].body : root).push(done);

const everything = (v: Loose): Loose[] => (v && typeof v === "object" ? [v, ...Object.values(v).flatMap(everything)] : [v]);

/** The values a path leads to. `strict` complains about a field that is not there. */
const walk = (values: Loose[], steps: Step[], root: Loose, strict = false): Loose[] => {
  for (const s of steps) {
    values = values.flatMap((v): Loose[] => {
      if (s.kind === "deep") return everything(v);
      if (v === null || typeof v !== "object") return [];
      switch (s.kind) {
        case "field":
          if (Object.hasOwn(v, s.name)) return [v[s.name]];
          if (strict && !Array.isArray(v)) throw new KubectlError(`error executing jsonpath "$": ${s.name} is not found`);
          return [];
        case "names": return s.names.filter((n) => v[n] !== undefined).map((n) => v[n]);
        case "all": return Object.values(v);
        case "slice": {
          if (!Array.isArray(v)) return [];
          const at = (n: number) => (n < 0 ? n + v.length : n);
          if (s.one) {
            const i = at(s.from!);
            if (i >= v.length || i < 0) throw new KubectlError(`error executing jsonpath "$": Error executing template: array index out of bounds: index ${i}, length ${v.length}`);
            return [v[i]];
          }
          return v.slice(s.from ?? 0, s.to).filter((_, i) => i % (s.step ?? 1) === 0);
        }
        case "filter": {
          const list = Array.isArray(v) ? v : Object.values(v);
          return list.filter((item: Loose) => {
            const [left] = walk([item], s.left, root);
            if (!s.op) return left !== undefined;
            const right = Array.isArray(s.right) ? walk([item], s.right as Step[], root)[0] : s.right;
            if (left === undefined) return s.op === "!=" && right !== undefined;
            switch (s.op) {
              case "==": return left === right;
              case "!=": return left !== right;
              case "<": return left < (right as Loose);
              case ">": return left > (right as Loose);
              case "<=": return left <= (right as Loose);
              default: return left >= (right as Loose);
            }
          });
        }
      }
    });
  }
  return values;
};

const show = (v: Loose) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Fill in a template with an object. */
export const jsonpath = (template: string, object: Loose, strict = false): string => {
  const print = (parts: Part[], at: Loose): string =>
    parts.map((p) => {
      if ("text" in p) return p.text;
      if ("path" in p) return walk([at], p.path, object, strict).map(show).join(" ");
      return walk([at], p.range, object).map((item) => print(p.body, item)).join("");
    }).join("");
  return print(read(template), object);
};

/** The values of one path, as `--sort-by` and `custom-columns` use it: ".metadata.name" or "{.metadata.name}". */
export const valuesAt = (path: string, object: Loose): Loose[] => {
  const plain = path.trim().replace(/^\{(.*)\}$/s, "$1");
  return walk([object], readPath(/^[.[$]/.test(plain) ? plain : `.${plain}`, path), object);
};
