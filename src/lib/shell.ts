/**
 * A flat view of a command line, for code that only asks what was typed: does
 * it match a lesson step, does it use a pipe, which commands does it run. The
 * real tree is in syntax.ts; the shell itself runs that one.
 */
import { List, Node, parse, Redirection, SyntaxFailure, Word } from "./syntax";

export { expandBraces } from "./syntax";

export interface WordToken {
  /** The word without its quotes; expansions stay as typed ($HOME, $(date)). */
  value: string;
  quoted: boolean;
}

export interface Redirect {
  type:
    | "in"
    | "out"
    | "append"
    | "errout"
    | "errappend"
    | "bothout"
    | "bothappend"
    /** 2>&1 */
    | "mergeerr"
    /** Here-documents and here-strings. */
    | "text";
  file?: string;
}

export interface ParsedStage {
  words: WordToken[];
}

export interface ParsedPipeline {
  stages: ParsedStage[];
  redirects: Redirect[];
  /** Operator connecting this pipeline to the next one (null for the last). */
  connector: ";" | "&&" | "||" | "&" | null;
}

const show = (w: Word): string =>
  w.parts
    .map((p) => {
      if (p.t === "text") return p.v;
      if (p.t === "param") return /^(\w+|[?$!#@*-])$/.test(p.expr) ? "$" + p.expr : "${" + p.expr + "}";
      return p.t === "command" ? "$(" + p.src + ")" : "$((" + p.src + "))";
    })
    .join("");

const token = (w: Word): WordToken => ({ value: show(w), quoted: w.parts.some((p) => p.quoted) });

const redirect = (r: Redirection): Redirect => {
  if (r.op === "dup") return { type: "mergeerr" };
  if (r.op === "heredoc" || r.op === "herestring") return { type: "text", file: show(r.target) };
  if (r.op === "<") return { type: "in", file: show(r.target) };
  const who = r.fd === "both" ? "both" : r.fd === 2 ? "err" : "";
  return { type: (who + (r.op === ">" ? "out" : "append")) as Redirect["type"], file: show(r.target) };
};

/** The lists inside a compound command: the bodies of loops, branches, groups. */
const inner = (n: Node): List[] => {
  switch (n.kind) {
    case "if":
      return [...n.branches.flatMap((b) => [b.test, b.body]), ...(n.otherwise ? [n.otherwise] : [])];
    case "while":
      return [n.test, n.body];
    case "for":
    case "cfor":
    case "group":
    case "subshell":
      return [n.body];
    case "case":
      return n.clauses.map((c) => c.body);
    case "function":
      return inner(n.body);
    default:
      return [];
  }
};

const stage = (n: Node): ParsedStage => {
  if (n.kind !== "simple") return { words: [{ value: n.kind, quoted: false }] };
  const assigned = n.assignments.map((a) => ({
    value: a.name + "=" + (Array.isArray(a.value) ? "(...)" : show(a.value)),
    quoted: false,
  }));
  return { words: [...assigned, ...n.words.map(token)] };
};

const flatten = (list: List): ParsedPipeline[] =>
  list.flatMap((item, i) => {
    const nodes = item.pipeline.nodes;
    const own: ParsedPipeline = {
      stages: nodes.map(stage),
      redirects: nodes.flatMap((n) => n.redirections.map(redirect)),
      connector: i === list.length - 1 && item.then === ";" ? null : item.then,
    };
    return [own, ...nodes.flatMap(inner).flatMap(flatten)];
  });

/**
 * Parse a command line into its pipelines. `error` is set when the syntax is
 * invalid or the line stops halfway.
 */
export const parseCommandLine = (input: string): { pipelines: ParsedPipeline[]; error?: string } => {
  try {
    return { pipelines: flatten(parse(input)) };
  } catch (e) {
    if (e instanceof SyntaxFailure) {
      return { pipelines: [], error: e.message.startsWith("syntax error") ? e.message : "syntax error: " + e.message };
    }
    throw e;
  }
};
