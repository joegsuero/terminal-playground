/** The part of Go's templates that --format uses: {{.Name}}, json, range, if, with, variables and the usual functions. */
import { DockerError, table } from "./util";

type Vars = Record<string, unknown>;
interface Code {
  text: string;
  /** Where it starts in the format, as Go counts it. */
  at: number;
}
type Node =
  | string
  | { expr: Code }
  | { set: string; expr: Code }
  | { range: Code; vars: string[]; body: Node[]; other: Node[] }
  | { test: Code; with: boolean; body: Node[]; other: Node[] };

/** A mistake in the template itself. */
const wrong = (text: string): never => {
  throw new DockerError(`template parsing error: template: :1: ${text}`);
};

const parse = (source: string): Node[] => {
  const pieces = source.split(/(\{\{(?:"(?:\\.|[^"\\])*"|`[^`]*`|[^"`])*?\}\})/);
  let at = 0;
  let offset = 0;
  const block = (inside: boolean): { nodes: Node[]; end?: string; start: number } => {
    const nodes: Node[] = [];
    while (at < pieces.length) {
      let piece = pieces[at++];
      const start = offset;
      offset += piece.length;
      if (!/^\{\{[\s\S]*\}\}$/.test(piece)) {
        // {{- and -}} eat the spaces next to them.
        if (pieces[at - 2]?.endsWith("-}}")) piece = piece.trimStart();
        if (pieces[at]?.startsWith("{{-")) piece = piece.trimEnd();
        if (piece.includes("{{")) wrong("unclosed action");
        if (piece) nodes.push(piece);
        continue;
      }
      const lead = piece.match(/^\{\{-?\s*/)![0].length;
      const text = piece.slice(lead).replace(/\s*-?\}\}$/, "");
      const where = start + lead;
      if (/^\/\*[\s\S]*\*\/$/.test(text)) continue;
      if (text === "") wrong("missing value for command");
      if (/^(end|else)\b/.test(text)) {
        if (!inside) wrong(`unexpected {{${text}}}`);
        return { nodes, end: text, start: where };
      }
      const m = text.match(/^(range|if|with)\s+(?:(\$\w+)(?:\s*,\s*(\$\w+))?\s*:=\s*)?([\s\S]+)$/);
      if (m) nodes.push(control(m[1], [m[2], m[3]].filter(Boolean), { text: m[4], at: where + text.length - m[4].length }));
      else {
        const set = text.match(/^(\$\w+)\s*:?=\s*([\s\S]+)$/);
        nodes.push(set ? { set: set[1], expr: { text: set[2], at: where + text.length - set[2].length } } : { expr: { text, at: where } });
      }
    }
    if (inside) wrong("unexpected EOF");
    return { nodes, start: offset };
  };
  const control = (kind: string, vars: string[], code: Code): Node => {
    const body = block(true);
    let other: Node[] = [];
    const more = body.end!.match(/^else\s+(if|with)\s+([\s\S]+)$/);
    if (more) other = [control(more[1], [], { text: more[2], at: body.start + body.end!.length - more[2].length })];
    else if (body.end === "else") other = block(true).nodes;
    return kind === "range" ? { range: code, vars, body: body.nodes, other } : { test: code, with: kind === "with", body: body.nodes, other };
  };
  return block(false).nodes;
};

const show = (v: unknown): string => {
  if (v === undefined) return "<no value>";
  if (Array.isArray(v)) return `[${v.map(show).join(" ")}]`;
  if (v !== null && typeof v === "object") return `map[${Object.keys(v).sort().map((k) => `${k}:${show((v as Vars)[k])}`).join(" ")}]`;
  return v === null ? "<nil>" : String(v);
};

const truth = (v: unknown): boolean => (v && typeof v === "object" ? Object.keys(v).length > 0 : !!v);
const size = (v: unknown) => (v && typeof v === "object" ? Object.keys(v).length : String(v ?? "").length);
const compare = (a: unknown, b: unknown) => (typeof a === "number" && typeof b === "number" ? a - b : String(a) < String(b) ? -1 : Number(String(a) !== String(b)));

const FUNCTIONS: Record<string, (...args: unknown[]) => unknown> = {
  json: (v) => JSON.stringify(v ?? null),
  len: size,
  index: (v, ...keys) =>
    keys.reduce<unknown>((x, k) => {
      if (x === undefined || x === null) throw new Error("error calling index: index of untyped nil");
      if (Array.isArray(x) && !(Number(k) in x)) throw new Error(`error calling index: index out of range: ${k}`);
      const found = (x as Vars)[k as string];
      // A key that is not in a map of texts gives an empty one.
      return found ?? (Array.isArray(x) || !Object.values(x).every((i) => typeof i === "string") ? null : "");
    }, v),
  slice: (v, from, to) => (v as string | unknown[]).slice(Number(from ?? 0), to === undefined ? undefined : Number(to)),
  upper: (v) => String(v).toUpperCase(),
  lower: (v) => String(v).toLowerCase(),
  title: (v) => String(v).replace(/\b\w/g, (c) => c.toUpperCase()),
  join: (v, by) => ((v as unknown[]) ?? []).join(String(by)),
  split: (v, by) => String(v).split(String(by)),
  pad: (v, before, after) => (v === "" ? "" : " ".repeat(Number(before)) + String(v) + " ".repeat(Number(after))),
  truncate: (v, n) => String(v).slice(0, Number(n)),
  println: (...v) => v.map(show).join(" ") + "\n",
  print: (...v) => v.map(show).join(""),
  printf: (format, ...v) =>
    String(format).replace(/%(-?)(\d*)(?:\.(\d+))?([svdqtfx%])/g, (_, left: string, width: string, digits: string | undefined, kind: string) => {
      if (kind === "%") return "%";
      const value = v.shift();
      const text = kind === "q" ? JSON.stringify(show(value)) : kind === "f" ? Number(value).toFixed(Number(digits ?? 6)) : kind === "x" ? Number(value).toString(16) : digits !== undefined ? show(value).slice(0, Number(digits)) : show(value);
      return left ? text.padEnd(Number(width)) : text.padStart(Number(width));
    }),
  eq: (a, ...b) => b.some((x) => x === a),
  ne: (a, b) => a !== b,
  gt: (a, b) => compare(a, b) > 0,
  ge: (a, b) => compare(a, b) >= 0,
  lt: (a, b) => compare(a, b) < 0,
  le: (a, b) => compare(a, b) <= 0,
  not: (v) => !truth(v),
  and: (...v) => v.find((x) => !truth(x)) ?? v[v.length - 1],
  or: (...v) => v.find(truth) ?? v[v.length - 1],
};

/** A text between quotes, with its escapes. */
const unquote = (word: string): string => {
  if (word.includes("\n")) return wrong("unterminated quoted string");
  try {
    // Go also takes a tab as it is.
    return JSON.parse(word.replace(/\t/g, "\\t"));
  } catch {
    return wrong("invalid syntax");
  }
};

/** Maps, where any key may be asked for, and fields that are left out when they are empty. */
const MAPS = new Set(["Labels", "Networks", "Ports", "Volumes", "ExposedPorts", "PortBindings", "Sysctls", "Tmpfs", "Options", "Containers", "Attributes", "Config"]);
const LEFT_OUT = new Set(["Health", "Healthcheck", "ExposedPorts", "StopSignal", "StopTimeout", "Shell", "Tmpfs", "Sysctls", "Variant"]);

const WORD = /"(?:\\.|[^"\\])*"|`[^`]*`|[()|]|[^\s()|]+/g;

class Evaluator {
  /** @param strict asking for something that is not there is an error, as in `docker inspect`. */
  constructor(private readonly strict: boolean) {}

  private failAt(at: number, text: string, why: string): never {
    throw new DockerError(`template parsing error: template: :1:${at}: executing "" at <${text}>: ${why}`);
  }

  value({ text, at }: Code, dot: unknown, vars: Vars): unknown {
    const tokens = [...text.matchAll(WORD)].map((m) => ({ text: m[0], at: at + m.index! }));
    let next = 0;
    const path = (from: unknown, keys: string, t: { text: string; at: number }): unknown => {
      let now = from;
      let parent = "";
      let offset = t.at + t.text.length - keys.length;
      const names = keys.split(".").filter(Boolean);
      names.forEach((k, i) => {
        const has = now !== null && typeof now === "object" && k in now;
        if (!has && this.strict && now !== undefined && !(i === names.length - 1 && (MAPS.has(parent) || LEFT_OUT.has(k)))) this.failAt(offset, t.text, now && typeof now === "object" ? `map has no entry for key "${k}"` : now === null ? "nil data; no entry for key \"" + k + '"' : `can't evaluate field ${k} in type interface {}`);
        now = has ? (now as Vars)[k] : LEFT_OUT.has(k) && this.strict ? null : undefined;
        parent = k;
        offset += k.length + 1;
      });
      return now;
    };
    const term = (): unknown => {
      const t = tokens[next++];
      if (!t) return wrong("unexpected EOF");
      if (t.text === "(") {
        const inner = pipeline();
        if (tokens[next++]?.text !== ")") wrong("unclosed left paren");
        // (index .A 0).B
        const after = tokens[next];
        return after?.text.startsWith(".") && after.at === tokens[next - 1].at + 1 ? (next++, path(inner, after.text, after)) : inner;
      }
      const word = t.text;
      if (word.startsWith("`")) return word.slice(1, -1);
      if (word.startsWith('"')) return unquote(word);
      if (/^-?\d+(\.\d+)?$/.test(word)) return Number(word);
      if (word === "true" || word === "false") return word === "true";
      if (word === "nil") return null;
      const m = word.match(/^(\$\w*)?((?:\.[\w-]+)*)\.?$/);
      if (!m) return wrong(`function "${word}" not defined`);
      if (m[1] && m[1] !== "$" && !(m[1] in vars)) wrong(`undefined variable "${m[1]}"`);
      return path(m[1] === undefined ? dot : m[1] === "$" ? vars.$ : vars[m[1]], m[2], t);
    };
    const command = (piped: unknown[]): unknown => {
      const start = tokens[next];
      const fn = start && Object.hasOwn(FUNCTIONS, start.text) ? FUNCTIONS[start.text] : undefined;
      if (!fn) return term();
      next++;
      const args: unknown[] = [];
      while (tokens[next] && ![")", "|"].includes(tokens[next].text)) args.push(term());
      try {
        // What comes through the pipe is the last argument.
        return fn(...args, ...piped);
      } catch (e) {
        if (e instanceof DockerError) throw e;
        return this.failAt(start.at, text, (e as Error).message);
      }
    };
    const pipeline = (): unknown => {
      let value = command([]);
      while (tokens[next]?.text === "|") {
        next++;
        value = command([value]);
      }
      return value;
    };
    const result = pipeline();
    if (tokens[next]) wrong(`unexpected "${tokens[next].text}" in operand`);
    return result;
  }

  render(nodes: Node[], dot: unknown, vars: Vars): string {
    return nodes.map((n) => {
      if (typeof n === "string") return n;
      if ("set" in n) {
        vars[n.set] = this.value(n.expr, dot, vars);
        return "";
      }
      if ("expr" in n) return show(this.value(n.expr, dot, vars));
      if ("test" in n) {
        const value = this.value(n.test, dot, vars);
        return this.render(truth(value) ? n.body : n.other, n.with && truth(value) ? value : dot, vars);
      }
      const list = this.value(n.range, dot, vars);
      const entries: [unknown, unknown][] = Array.isArray(list) ? list.map((v, i) => [i, v]) : Object.keys((list ?? {}) as Vars).sort().map((k) => [k, (list as Vars)[k]]);
      if (entries.length === 0) return this.render(n.other, dot, vars);
      return entries.map(([k, v]) => this.render(n.body, v, { ...vars, ...(n.vars.length === 2 ? { [n.vars[0]]: k, [n.vars[1]]: v } : n.vars.length === 1 ? { [n.vars[0]]: v } : {}) })).join("");
    }).join("");
  }
}

/** @param strict see Evaluator. */
export const applyFormat = (format: string, obj: unknown, strict = false): string =>
  format === "json" ? JSON.stringify(obj) : new Evaluator(strict).render(parse(format), obj, { $: obj });

/** The lists put the tabs and line breaks in before they read the format, so there `{{"\n"}}` is a text that never ends. */
const unescape = (format: string) => format.replace(/\\t/g, "\t").replace(/\\n/g, "\n");

/** Go writes maps with their keys in order. */
const sorted = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1)));

/**
 * --format on a list (ps, images, stats...): one line per row, "json", or
 * "table {{.A}}\t{{.B}}" with a header.
 * @param type what Go calls a row, for its error messages.
 */
export const formatRows = (format: string, rows: Record<string, unknown>[], headers: Record<string, string>, type = "*formatter.ContainerContext"): string => {
  if (format === "json") return rows.map((r) => JSON.stringify(sorted(r))).join("\n");
  const body = unescape(format.replace(/^table\s+/, ""));
  for (const m of body.matchAll(/\{\{[^}]*?(\.(\w+))/g)) if (!(m[2] in headers)) throw new DockerError(`template: :1:${m.index! + m[0].length - m[1].length}: executing "" at <${m[1]}>: can't evaluate field ${m[2]} in type ${type}`);
  const lines = rows.map((r) => applyFormat(body, sorted(r)));
  if (!/^table\s/.test(format)) return lines.join("\n");
  // The header is written with the names of the columns, whatever is done to their values.
  const head = applyFormat(body.replace(/\{\{(?!-?\s*(?:if|else|with|range|end)\b)[^}]*?\.(\w+)[^}]*\}\}/g, (_, name: string) => headers[name]), {});
  const [first, ...rest] = [head, ...lines].map((l) => l.split("\t"));
  return table(first, rest);
};
