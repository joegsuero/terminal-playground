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
  /** There was something this could not work out. */
  unclear?: boolean;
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

/** + - * / % and parentheses between numbers, or null when it is something else. */
const arithmetic = (expr: string): string | null => {
  const tokens = expr.match(/\d+(?:\.\d+)?|\*\*|[-+*/%()]|\S/g) ?? [];
  let at = 0;
  const atom = (): number => {
    const t = tokens[at++];
    if (t === "-") return -atom();
    if (t === "(") {
      const value = sum();
      return tokens[at++] === ")" ? value : NaN;
    }
    return /^\d/.test(t ?? "") ? Number(t) : NaN;
  };
  const power = (): number => {
    const base = atom();
    return tokens[at] === "**" ? (at++, base ** power()) : base;
  };
  const product = (): number => {
    let value = power();
    while (["*", "/", "%"].includes(tokens[at])) {
      const op = tokens[at++];
      const by = power();
      value = op === "*" ? value * by : op === "/" ? value / by : value % by;
    }
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (tokens[at] === "+" || tokens[at] === "-") value = tokens[at++] === "+" ? value + product() : value - product();
    return value;
  };
  const value = sum();
  return at === tokens.length && Number.isFinite(value) ? String(value) : null;
};

/** What an expression is worth: numbers, joined text and names already seen. Null when it is more than that. */
const evaluate = (expr: string, names: Env): string | null => {
  const parts = expr.trim().match(/f?"(?:\\.|[^"\\])*"|f?'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[\w.$]+|\*\*|\S/g) ?? [];
  const isText = (p: string) => /^f?["'`]/.test(p);
  if (!parts.some(isText)) {
    if (parts.length === 1 && /^(true|false|null|undefined|True|False|None)$/.test(parts[0])) return parts[0];
    if (parts.length === 1 && names[parts[0]] !== undefined) return names[parts[0]];
    if (parts.length === 1 && parts[0].startsWith("process.env.")) return "undefined";
    const sum = arithmetic(parts.map((p) => names[p] ?? p).join(" "));
    if (sum !== null) return sum;
  }
  // Text, with a + between each piece and the next.
  let text = "";
  for (const [i, p] of parts.entries()) {
    if (i % 2 === 1) {
      if (p !== "+") return null;
      continue;
    }
    const literal = p.match(/^(f?)(["'`])([\s\S]*)\2$/);
    if (!literal) {
      const value = names[p] ?? (/^\d+(\.\d+)?$/.test(p) ? p : p.startsWith("process.env.") ? "undefined" : null);
      if (value === null) return null;
      text += value;
      continue;
    }
    let known = true;
    const fill = (_: string, e: string) => {
      const value = evaluate(e, names);
      known &&= value !== null;
      return value ?? "";
    };
    const own = unescape(literal[3]);
    text += literal[2] === "`" ? own.replace(/\$\{([^}]*)\}/g, fill) : literal[1] ? own.replace(/\{([^}]*)\}/g, fill) : own;
    if (!known) return null;
  }
  return parts.length === 0 || parts.length % 2 === 1 ? text : null;
};

/** Asking for the name of the machine is so usual that it gets a name of its own here. */
const HOST = "$HOSTNAME";
const nameHost = (source: string) => source.replace(/(?:require\s*\(\s*["']os["']\s*\)|\bos|\bsocket)\.(?:get)?hostname\(\)/g, HOST);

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
    return `"${m[1]}":${/^(\d+(\.\d+)?|true|false|null)$/.test(plain) ? plain : JSON.stringify(evaluate(plain, names) ?? "")}`;
  });
  return `{${items.join(",")}}`;
};

const BUILTIN = new Set(["http", "https", "fs", "path", "os", "url", "util", "events", "crypto", "net", "child_process", "stream", "process", "assert"]);

export const planNode = (source: string, env: Env): AppPlan => {
  const { text, depth } = scan(nameHost(source), /\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm);
  const names: Env = env.HOSTNAME ? { [HOST]: env.HOSTNAME } : {};
  for (const [k, v] of Object.entries(env)) names[`process.env.${k}`] = v;
  for (const m of text.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*([^;\n]+)/g)) {
    // PORT = process.env.PORT || 3000: the first one that has a value.
    const value = m[2].split(/\|\||\?\?/).map((e) => e.trim()).find((e) => !e.startsWith("process.env.") || names[e]);
    if (value && !/[({[]/.test(value.replace(/(["'`]).*?\1/g, ""))) {
      const known = evaluate(value, names);
      if (known !== null) names[m[1]] = known;
    }
  }

  const listen = [...text.matchAll(/\.listen\s*\(/g)][0];
  const listenAt = listen ? listen.index! + listen[0].length - 1 : -1;
  const listenArgs = listen ? inside(text, depth, listenAt) : "";
  const plan: AppPlan = { prints: [], ready: [], routes: [], needs: [] };
  if (listen) {
    const [port, host] = splitArguments(listenArgs);
    const number = Number(port.split(/\|\||\?\?/).map((e) => evaluate(e, names) ?? "").find((v) => /^\d+$/.test(v)));
    plan.port = number || 3000;
    plan.local = ["127.0.0.1", "localhost"].includes(host && /^["'`\w]/.test(host) ? evaluate(host, names) ?? "" : "");
  }
  for (const m of text.matchAll(/console\.(?:log|info|error|warn)\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    const words = splitArguments(inside(text, depth, open)).map((a) => evaluate(a, names));
    const now = depth[m.index!] === 0;
    const onceUp = !!listen && open > listenAt && open < listenAt + listenArgs.length;
    if (words.includes(null)) plan.unclear ||= now || onceUp;
    else if (now) plan.prints.push(words.join(" "));
    else if (onceUp) plan.ready.push(words.join(" "));
  }
  for (const m of text.matchAll(/\b(?:require\s*\(\s*|from\s+)["']([^"'.][^"']*)["']/g)) if (!BUILTIN.has(m[1].replace(/^node:/, ""))) plan.needs.push(m[1]);

  const known = (value: string | null) => {
    if (value === null) plan.unclear = true;
    return value ?? "";
  };
  const answers = (code: string) => {
    const found = [...code.matchAll(/\.(end|send|json)\s*\(/g)].pop();
    if (!found) return null;
    const inner = scan(code, /(?!)/g);
    const arg = inside(inner.text, inner.depth, found.index! + found[0].length - 1);
    const object = arg.trim().match(/^(?:JSON\.stringify\s*\(\s*)?(\{[\s\S]*\})\s*\)?$/)?.[1];
    if (object) return { type: "application/json", body: objectText(object, names) };
    return { type: found[1] === "send" ? "text/html" : "text/plain", body: known(evaluate(arg, names)) };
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
  const { text, depth } = scan(nameHost(source), /#.*$/gm);
  const names: Env = env.HOSTNAME ? { [HOST]: env.HOSTNAME } : {};
  const read = (e: string): string | null => {
    const m = e.match(/^(?:int\()?os\.(?:environ\.get|getenv)\(\s*["'](\w+)["']\s*(?:,\s*([^)]+))?\)/);
    return m ? env[m[1]] ?? evaluate(m[2] ?? "''", names) : evaluate(e, names);
  };
  for (const m of text.matchAll(/^(\w+)\s*=\s*(.+)$/gm)) if (!/^\w+\(/.test(m[2]) || /^(int\(|os\.)/.test(m[2])) {
      const value = read(m[2].trim());
      if (value !== null) names[m[1]] = value;
    }

  const plan: AppPlan = { prints: [], ready: [], routes: [], needs: [] };
  for (const m of text.matchAll(/^(\s*)print\s*\(/gm)) {
    if (m[1].replace(/\n/g, "") !== "") continue;
    const words = splitArguments(inside(text, depth, m.index! + m[0].length - 1)).filter((a) => !/^(flush|end|sep)\s*=/.test(a)).map(read);
    if (words.includes(null)) plan.unclear = true;
    else plan.prints.push(words.join(" "));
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
      plan.routes.push({ method: m[1] === "post" ? "POST" : "*", path: m[2], type: object ? "application/json" : "text/html", body: object ? objectText(object, names) + "\n" : read(back) ?? "" });
    }
  }
  return plan;
};
