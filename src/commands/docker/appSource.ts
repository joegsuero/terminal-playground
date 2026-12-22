/**
 * There is no JavaScript or Python engine in a container here. This reads the
 * source of small programs and works out what they would do: what they print,
 * the port they listen on and what they answer. Enough for the first app
 * anyone puts in an image, and changing that app changes what it does.
 */

export interface AppPlan {
  /** Printed when it starts. */
  prints: string[];
  /** Set when it is a server. */
  port?: number;
  local?: boolean;
  /** Printed once it listens. */
  ready: string[];
  routes: { method: string; path: string; type: string; body: string }[];
  /** Packages it needs. */
  needs: string[];
}

type Env = Record<string, string>;

/** Blank out comments and measure how deep inside brackets each character is. */
const scan = (source: string, comment: RegExp) => {
  const text = source.replace(comment, (c) => c.replace(/[^\n]/g, " "));
  const depth: number[] = [];
  let level = 0;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") depth[i++] = level;
      else if (c === quote) quote = "";
    } else if (`"'\``.includes(c)) quote = c;
    else if ("([{".includes(c)) level++;
    else if (")]}".includes(c)) level--;
    depth[i] = level;
  }
  return { text, depth };
};

/** The text between the bracket at `open` and the one that closes it. */
const inside = (text: string, depth: number[], open: number): string => {
  let end = open + 1;
  while (end < text.length && depth[end] >= depth[open]) end++;
  return text.slice(open + 1, end);
};

const unescape = (s: string) => s.replace(/\\(n|t|r|.)/g, (_, c: string) => ({ n: "\n", t: "\t", r: "\r" })[c] ?? c);

/** What an expression is worth: literals, joined text and names already seen. */
const evaluate = (expr: string, names: Env): string => {
  const parts = expr.trim().match(/f?"(?:\\.|[^"\\])*"|f?'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[^\s+]+/g) ?? [];
  return parts
    .map((p) => {
      const literal = p.match(/^(f?)(["'`])([\s\S]*)\2$/);
      if (!literal) return names[p] ?? p;
      const text = unescape(literal[3]);
      if (literal[2] === "`") return text.replace(/\$\{([^}]*)\}/g, (_, e: string) => names[e.trim()] ?? "");
      return literal[1] ? text.replace(/\{([^}]*)\}/g, (_, e: string) => names[e.trim()] ?? "") : text;
    })
    .join("");
};

const splitArguments = (args: string): string[] => {
  const { depth } = scan(args, /(?!)/g);
  const out: string[] = [];
  let start = 0;
  let quote = "";
  for (let i = 0; i < args.length; i++) {
    if (quote) {
      if (args[i] === "\\") i++;
      else if (args[i] === quote) quote = "";
    } else if (`"'\``.includes(args[i])) quote = args[i];
    else if (args[i] === "," && depth[i] === 0) {
      out.push(args.slice(start, i));
      start = i + 1;
    }
  }
  out.push(args.slice(start));
  return out.map((a) => a.trim()).filter((a) => a !== "");
};

/** {a: 1, 'b': "x"} -> JSON, when it is that simple. */
const objectText = (source: string, names: Env): string => {
  const items = splitArguments(source.trim().replace(/^\{|\}$/g, "")).map((pair) => {
    const m = pair.match(/^["']?([\w-]+)["']?\s*:\s*([\s\S]+)$/);
    if (!m) return `"${pair}":${JSON.stringify(names[pair] ?? "")}`;
    const plain = m[2].trim();
    if (plain.startsWith("{")) return `"${m[1]}":${objectText(plain, names)}`;
    return `"${m[1]}":${/^(\d+(\.\d+)?|true|false|null)$/.test(plain) ? plain : JSON.stringify(evaluate(plain, names))}`;
  });
  return `{${items.join(",")}}`;
};

const BUILTIN = new Set(["http", "https", "fs", "path", "os", "url", "util", "events", "crypto", "net", "child_process", "stream", "process", "assert"]);

export const planNode = (source: string, env: Env): AppPlan => {
  const { text, depth } = scan(source, /\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm);
  const names: Env = {};
  for (const [k, v] of Object.entries(env)) names[`process.env.${k}`] = v;
  for (const m of text.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*([^;\n]+)/g)) {
    // PORT = process.env.PORT || 3000: the first one that has a value.
    const value = m[2].split(/\|\||\?\?/).map((e) => e.trim()).find((e) => !e.startsWith("process.env.") || names[e]);
    if (value && !/[({[]/.test(value.replace(/(["'`]).*?\1/g, ""))) names[m[1]] = evaluate(value, names);
  }

  const listen = [...text.matchAll(/\.listen\s*\(/g)][0];
  const listenAt = listen ? listen.index! + listen[0].length - 1 : -1;
  const listenArgs = listen ? inside(text, depth, listenAt) : "";
  const plan: AppPlan = { prints: [], ready: [], routes: [], needs: [] };
  if (listen) {
    const [port, host] = splitArguments(listenArgs);
    const number = Number(port.split(/\|\||\?\?/).map((e) => evaluate(e, names)).find((v) => /^\d+$/.test(v)));
    plan.port = number || 3000;
    plan.local = ["127.0.0.1", "localhost"].includes(host && /^["'`\w]/.test(host) ? evaluate(host, names) : "");
  }
  for (const m of text.matchAll(/console\.(?:log|info|error|warn)\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    const line = splitArguments(inside(text, depth, open)).map((a) => evaluate(a, names)).join(" ");
    if (depth[m.index!] === 0) plan.prints.push(line);
    else if (listen && open > listenAt && open < listenAt + listenArgs.length) plan.ready.push(line);
  }
  for (const m of text.matchAll(/\b(?:require\s*\(\s*|from\s+)["']([^"'.][^"']*)["']/g)) if (!BUILTIN.has(m[1].replace(/^node:/, ""))) plan.needs.push(m[1]);

  const answers = (code: string) => {
    const found = [...code.matchAll(/\.(end|send|json)\s*\(/g)].pop();
    if (!found) return null;
    const inner = scan(code, /(?!)/g);
    const arg = inside(inner.text, inner.depth, found.index! + found[0].length - 1);
    const object = arg.trim().match(/^(?:JSON\.stringify\s*\(\s*)?(\{[\s\S]*\})\s*\)?$/)?.[1];
    if (object) return { type: "application/json", body: objectText(object, names) };
    return { type: found[1] === "send" ? "text/html" : "text/plain", body: evaluate(arg, names) };
  };
  for (const m of text.matchAll(/\.(get|post|put|delete|use|all)\s*\(\s*["'`]([^"'`]+)["'`]\s*,/g)) {
    const open = m.index! + m[0].indexOf("(");
    const answer = answers(inside(text, depth, open));
    if (answer) plan.routes.push({ method: /use|all/.test(m[1]) ? "*" : m[1].toUpperCase(), path: m[2], ...answer });
  }
  if (plan.routes.length === 0) {
    const answer = answers(text);
    if (answer) plan.routes.push({ method: "*", path: "*", ...answer });
  }
  return plan;
};

const PYTHON_BUILTIN = new Set(["os", "sys", "time", "json", "random", "math", "datetime", "http", "socket", "re", "pathlib", "subprocess", "logging", "collections", "typing", "sqlite3", "socketserver", "urllib"]);

export const planPython = (source: string, env: Env): AppPlan => {
  const { text, depth } = scan(source, /#.*$/gm);
  const names: Env = {};
  const read = (e: string) => {
    const m = e.match(/^(?:int\()?os\.(?:environ\.get|getenv)\(\s*["'](\w+)["']\s*(?:,\s*([^)]+))?\)/);
    return m ? env[m[1]] ?? evaluate(m[2] ?? "''", names) : evaluate(e, names);
  };
  for (const m of text.matchAll(/^(\w+)\s*=\s*(.+)$/gm)) if (!/^\w+\(/.test(m[2]) || /^(int\(|os\.)/.test(m[2])) names[m[1]] = read(m[2].trim());

  const plan: AppPlan = { prints: [], ready: [], routes: [], needs: [] };
  for (const m of text.matchAll(/^(\s*)print\s*\(/gm)) {
    if (m[1].replace(/\n/g, "") !== "") continue;
    plan.prints.push(splitArguments(inside(text, depth, m.index! + m[0].length - 1)).filter((a) => !/^(flush|end|sep)\s*=/.test(a)).map(read).join(" "));
  }
  for (const m of text.matchAll(/^(?:import|from)\s+(\w+)/gm)) if (!PYTHON_BUILTIN.has(m[1])) plan.needs.push(m[1]);
  const start = text.match(/\b\w+\.run\s*\(([^)]*(?:\([^)]*\)[^)]*)*)\)/);
  if (start && plan.needs.includes("flask")) {
    const options = Object.fromEntries(splitArguments(start[1]).map((a) => a.split(/=(.*)/s).map((x) => x.trim())));
    plan.port = Number(options.port ? read(options.port) : 5000) || 5000;
    plan.local = (options.host ? read(options.host) : "127.0.0.1") === "127.0.0.1";
    plan.ready = [` * Serving Flask app '${"app"}'`, " * Debug mode: off", "WARNING: This is a development server. Do not use it in a production deployment. Use a production WSGI server instead.", ` * Running on http://127.0.0.1:${plan.port}`, "Press CTRL+C to quit"];
    for (const m of text.matchAll(/@\w+\.(route|get|post)\s*\(\s*["']([^"']+)["'][^\n]*\n\s*(?:async )?def [^\n]*\n([\s\S]*?)(?=\n\S|$(?![\s\S]))/g)) {
      const back = m[3].match(/return\s+([\s\S]+?)\s*$/)?.[1];
      if (!back) continue;
      const object = back.match(/^(?:jsonify\s*\(\s*)?(\{[\s\S]*\})\s*\)?$/)?.[1];
      plan.routes.push({ method: m[1] === "post" ? "POST" : "*", path: m[2], type: object ? "application/json" : "text/html", body: object ? objectText(object, names) + "\n" : read(back) });
    }
  }
  return plan;
};
