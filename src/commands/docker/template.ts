/** The part of Go's templates that --format uses: {{.Name}}, json, range, if and a few functions. */
import { DockerError, table } from "./util";

type Vars = Record<string, unknown>;
type Node = string | { expr: string } | { range: string; vars: string[]; body: Node[]; other: Node[] } | { test: string; body: Node[]; other: Node[] };

const wrong = (text: string): never => {
  throw new DockerError(`template parsing error: template: :1: ${text}`);
};

const parse = (source: string): Node[] => {
  const pieces = source.split(/(\{\{-?[\s\S]*?-?\}\})/);
  let at = 0;
  const block = (inside: boolean): { nodes: Node[]; end?: string } => {
    const nodes: Node[] = [];
    while (at < pieces.length) {
      let piece = pieces[at++];
      if (!/^\{\{[\s\S]*\}\}$/.test(piece)) {
        // {{- and -}} eat the spaces next to them.
        if (pieces[at - 2]?.endsWith("-}}")) piece = piece.trimStart();
        if (pieces[at]?.startsWith("{{-")) piece = piece.trimEnd();
        if (piece.includes("{{")) wrong("unclosed action");
        if (piece) nodes.push(piece);
        continue;
      }
      const code = piece.replace(/^\{\{-?\s*|\s*-?\}\}$/g, "");
      if (code === "end" || code === "else" || code.startsWith("else if ")) {
        if (!inside) wrong(`unexpected {{${code}}}`);
        return { nodes, end: code };
      }
      const m = code.match(/^(range|if)\s+(?:(\$\w+)(?:\s*,\s*(\$\w+))?\s*:=\s*)?([\s\S]+)$/);
      if (!m) {
        nodes.push({ expr: code });
        continue;
      }
      const body = block(true);
      let other: Node[] = [];
      if (body.end === "else") other = block(true).nodes;
      if (body.end === undefined) wrong("unexpected EOF");
      nodes.push(m[1] === "range" ? { range: m[4], vars: [m[2], m[3]].filter(Boolean), body: body.nodes, other } : { test: m[4], body: body.nodes, other });
    }
    if (inside) wrong("unexpected EOF");
    return { nodes };
  };
  return block(false).nodes;
};

const show = (v: unknown): string => {
  if (v === undefined) return "<no value>";
  if (Array.isArray(v)) return `[${v.map(show).join(" ")}]`;
  if (v !== null && typeof v === "object") return `map[${Object.entries(v).map(([k, x]) => `${k}:${show(x)}`).join(" ")}]`;
  return v === null ? "<nil>" : String(v);
};

const FUNCTIONS: Record<string, (...args: unknown[]) => unknown> = {
  json: (v) => JSON.stringify(v ?? null),
  len: (v) => (v && typeof v === "object" ? Object.keys(v).length : String(v ?? "").length),
  index: (v, ...keys) => keys.reduce<unknown>((x, k) => (x as Vars | undefined)?.[k as string], v),
  upper: (v) => String(v).toUpperCase(),
  lower: (v) => String(v).toLowerCase(),
  title: (v) => String(v).replace(/\b\w/g, (c) => c.toUpperCase()),
  join: (v, by) => (v as unknown[] ?? []).join(String(by)),
  split: (v, by) => String(v).split(String(by)),
  println: (...v) => v.map(show).join(" ") + "\n",
  print: (...v) => v.map(show).join(""),
  printf: (format, ...v) => String(format).replace(/%[-\d.]*[svdq]/g, (f) => (f.endsWith("q") ? JSON.stringify(show(v.shift())) : show(v.shift()).padEnd(Number(f.match(/-(\d+)/)?.[1] ?? 0)).padStart(Number(f.match(/%(\d+)/)?.[1] ?? 0)))),
  eq: (a, ...b) => b.includes(a),
  ne: (a, b) => a !== b,
  gt: (a, b) => Number(a) > Number(b),
  lt: (a, b) => Number(a) < Number(b),
  not: (v) => !truth(v),
  and: (...v) => v.find((x) => !truth(x)) ?? v[v.length - 1],
  or: (...v) => v.find(truth) ?? v[v.length - 1],
};

const truth = (v: unknown): boolean => (v && typeof v === "object" ? Object.keys(v).length > 0 : !!v);

const evaluate = (code: string, dot: unknown, vars: Vars): unknown => {
  const value = (word: string): unknown => {
    if (word.startsWith("(")) return evaluate(word.slice(1, -1), dot, vars);
    if (/^".*"$|^`.*`$/s.test(word)) return word.startsWith('"') ? JSON.parse(word) : word.slice(1, -1);
    if (/^-?\d+$/.test(word)) return Number(word);
    if (word === "true" || word === "false") return word === "true";
    const m = word.match(/^(\$\w*)?((?:\.[\w-]+)*)\.?$/);
    if (!m) return wrong(`function "${word}" not defined`);
    const from = m[1] === undefined ? dot : m[1] === "$" ? vars.$ : vars[m[1]];
    return m[2].split(".").filter(Boolean).reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Vars)[k] : undefined), from);
  };
  let piped: unknown[] = [];
  for (const stage of code.match(/(?:"(?:\\.|[^"\\])*"|`[^`]*`|\([^()]*\)|[^|"`(])+/g) ?? []) {
    const words = stage.match(/"(?:\\.|[^"\\])*"|`[^`]*`|\([^()]*\)(?:\.\w+)*|\S+/g) ?? [];
    const fn = Object.hasOwn(FUNCTIONS, words[0] ?? "") ? FUNCTIONS[words[0]] : undefined;
    // What comes through the pipe is the last argument.
    piped = [fn ? fn(...words.slice(1).map(value), ...piped) : value(words[0] ?? ".")];
  }
  return piped[0];
};

const render = (nodes: Node[], dot: unknown, vars: Vars): string =>
  nodes.map((n) => {
    if (typeof n === "string") return n;
    if ("expr" in n) return show(evaluate(n.expr, dot, vars));
    if ("test" in n) return render(truth(evaluate(n.test, dot, vars)) ? n.body : n.other, dot, vars);
    const list = evaluate(n.range, dot, vars);
    const entries: [unknown, unknown][] = Array.isArray(list) ? list.map((v, i) => [i, v]) : Object.entries((list ?? {}) as Vars);
    if (entries.length === 0) return render(n.other, dot, vars);
    return entries.map(([k, v]) => render(n.body, v, { ...vars, ...(n.vars.length === 2 ? { [n.vars[0]]: k, [n.vars[1]]: v } : n.vars.length === 1 ? { [n.vars[0]]: v } : {}) })).join("");
  }).join("");

export const applyFormat = (format: string, obj: unknown): string => render(parse(format.replace(/\\t/g, "\t").replace(/\\n/g, "\n")), obj, { $: obj });

/**
 * --format on a list (ps, images, stats...): one line per row, "json", or
 * "table {{.A}}\t{{.B}}" with a header.
 */
export const formatRows = (format: string, rows: Record<string, unknown>[], headers: Record<string, string>): string => {
  if (format === "json") return rows.map((r) => JSON.stringify(r)).join("\n");
  const body = format.replace(/^table\s+/, "");
  if (rows.length > 0) for (const m of body.matchAll(/\{\{\s*(?:\w+\s+)?\.(\w+)/g)) if (!(m[1] in rows[0])) wrong(`can't evaluate field ${m[1]}`);
  const lines = rows.map((r) => applyFormat(body, r));
  if (body === format) return lines.join("\n");
  const [head, ...rest] = [applyFormat(body, headers), ...lines].map((l) => l.split("\t"));
  return table(head, rest);
};
