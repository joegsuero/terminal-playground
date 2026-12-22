/** nginx: it serves the files its configuration points to, or passes requests on. */
import type { ContainerSession } from "@/lib/ContainerSession";
import type { ProcessIO, Running } from "@/lib/process";
import { parseUrl, reply, WebRequest, WebResponse } from "@/lib/web";
import type { Command } from "@/types/types";
import { say, serve, stamp } from "./serve";

interface Directive {
  words: string[];
  block?: Directive[];
}

/** Read nginx's configuration language: words that end in ";" or open a block. */
const parseConfig = (source: string): Directive[] => {
  const tokens = source.replace(/#.*$/gm, "").match(/"[^"]*"|'[^']*'|[{};]|[^\s{};]+/g) ?? [];
  let at = 0;
  const block = (): Directive[] => {
    const list: Directive[] = [];
    let words: string[] = [];
    while (at < tokens.length) {
      const t = tokens[at++];
      if (t === "}") return list;
      if (t === ";" || t === "{") {
        if (words.length > 0) list.push(t === "{" ? { words, block: block() } : { words });
        words = [];
      } else words.push(t.replace(/^(["'])(.*)\1$/, "$2"));
    }
    return list;
  };
  return block();
};

const find = (list: Directive[] | undefined, name: string) => list?.find((d) => d.words[0] === name);
const valueOf = (list: Directive[] | undefined, name: string) => find(list, name)?.words[1];

const servers = (session: ContainerSession): Directive[] =>
  session
    .getDirectory("/etc/nginx/conf.d")
    .filter((f) => f.name.endsWith(".conf"))
    .flatMap((f) => parseConfig(f.content ?? ""))
    .concat(find(parseConfig(session.getFile("/etc/nginx/nginx.conf")?.content ?? ""), "http")?.block ?? [])
    .filter((d) => d.words[0] === "server");

const TYPES: Record<string, string> = { html: "text/html", htm: "text/html", css: "text/css", js: "application/javascript", json: "application/json", txt: "text/plain", svg: "image/svg+xml", png: "image/png" };

const page = (status: number, title: string) =>
  reply(status, "text/html", `<html>\n<head><title>${status} ${title}</title></head>\n<body>\n<center><h1>${status} ${title}</h1></center>\n<hr><center>nginx/1.25.3</center>\n</body>\n</html>\n`);

const answer = (session: ContainerSession, server: Directive, request: WebRequest, complain: (text: string) => void): WebResponse => {
  const path = decodeURIComponent(request.path.split("?")[0]);
  const locations = (server.block ?? []).filter((d) => d.words[0] === "location");
  const fits = (d: Directive) => {
    const [, how, what] = d.words;
    if (how === "=") return path === what;
    if (how === "~" || how === "~*") return new RegExp(what, how === "~*" ? "i" : "").test(path);
    return path.startsWith(how === "^~" ? what : how);
  };
  // An exact match wins, then a pattern, then the longest beginning.
  const rank = (d: Directive) => (d.words[1] === "=" ? 1e6 : d.words[1].startsWith("~") ? 1e5 : d.words[1].length);
  const location = locations.filter(fits).sort((a, b) => rank(b) - rank(a))[0];

  const back = find(location?.block, "return") ?? find(server.block, "return");
  if (back) {
    const status = Number(back.words[1]);
    return status >= 300 && status < 400 ? page(status, status === 301 ? "Moved Permanently" : "Found") : reply(status, "text/plain", back.words[2]?.replace(/\\n/g, "\n") ?? "");
  }

  const target = valueOf(location?.block, "proxy_pass");
  if (target) {
    const u = parseUrl(target);
    const rest = u && target.replace(/^https?:\/\/[^/]+/, "") !== "" ? u.path + request.path.slice(location.words[1].length) : request.path;
    const result = u ? session.request({ ...u, path: rest }, request.method, request.data) : { error: "dns" as const };
    if (!("error" in result)) return result;
    complain(result.error === "dns" ? `${u?.host ?? target} could not be resolved (3: Host not found)` : `connect() failed (111: Connection refused) while connecting to upstream, upstream: "${target}"`);
    return page(502, "Bad Gateway");
  }

  const root = valueOf(location?.block, "root") ?? valueOf(server.block, "root") ?? "/etc/nginx/html";
  const alias = valueOf(location?.block, "alias");
  const base = alias ? alias + path.slice(location.words[1].length) : root + path;
  const index = (find(location?.block, "index") ?? find(server.block, "index"))?.words.slice(1) ?? ["index.html"];
  const read = (p: string) => {
    const f = session.getFile(p);
    return f?.type === "directory" ? index.map((i) => session.getFile(`${p}/${i}`)).find((i) => i?.type === "file") : f;
  };
  let file = read(base);
  const tries = find(location?.block, "try_files")?.words.slice(1) ?? [];
  if (!file) for (const t of tries) file ??= t.startsWith("=") ? null : read(root + t.replace("$uri", path));
  if (file?.type === "file") return reply(200, TYPES[file.name.split(".").pop()!] ?? "application/octet-stream", file.content ?? "");
  if (session.isDirectory(base)) {
    complain(`directory index of "${base}" is forbidden`);
    return page(403, "Forbidden");
  }
  complain(`open() "${base}" failed (2: No such file or directory)`);
  return page(404, "Not Found");
};

/** What is wrong with the configuration, or null. */
const problem = (session: ContainerSession): string | null => {
  for (const f of session.getDirectory("/etc/nginx/conf.d")) {
    const text = (f.content ?? "").replace(/#.*$/gm, "");
    const depth = (text.match(/{/g)?.length ?? 0) - (text.match(/}/g)?.length ?? 0);
    const path = `/etc/nginx/conf.d/${f.name}`;
    const last = text.trimEnd().split("\n").length;
    for (const [i, l] of text.split("\n").entries()) {
      // It looks its upstreams up when it starts, and gives up if one is missing.
      const host = parseUrl(l.match(/\bproxy_pass\s+(https?:\/\/[^;\s$]+)/)?.[1] ?? "")?.host;
      if (host && !session.lookup(host) && (session.offline || !/\.\w|^localhost$/.test(host))) return `host not found in upstream "${host}" in ${path}:${i + 1}`;
    }
    if (depth > 0) return `unexpected end of file, expecting "}" in ${path}:${last}`;
    if (depth < 0) return `unexpected "}" in ${path}:${last}`;
    const open = text.split("\n").findIndex((l) => l.trim() !== "" && !/[;{}]\s*$/.test(l));
    if (open >= 0) return `directive "${text.split("\n")[open].trim().split(/\s+/)[0]}" is not terminated by ";" in ${path}:${open + 1}`;
  }
  return null;
};

export const nginx: Command = {
  name: "nginx",
  description: "Web server",
  execute: () => [],
  *run(args: string[], session: ContainerSession, io: ProcessIO): Running<number | void> {
    if (args[0] === "-v" || args[0] === "-V") {
      say(io.err, `nginx version: nginx/${session.envVars.NGINX_VERSION ?? "1.25.3"}`);
      return 0;
    }
    const wrong = problem(session);
    const log = (level: string, text: string) => say(io.err, `${stamp.nginx()} [${level}] ${session.pid}#${session.pid}: ${text}`);
    if (wrong) {
      if (args[0] !== "-t") log("emerg", wrong);
      say(io.err, `nginx: [emerg] ${wrong}`);
      if (args[0] === "-t") say(io.err, "nginx: configuration file /etc/nginx/nginx.conf test failed");
      return 1;
    }
    if (args[0] === "-t") {
      say(io.err, "nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful");
      return 0;
    }
    if (args[0] === "-s") {
      const running = [...session.machine.servers.values()].some((s) => s === active.get(session.machine));
      if (running) return 0;
      say(io.err, `nginx: [error] open() "/var/run/nginx.pid" failed (2: No such file or directory)`);
      return 1;
    }
    const listed = servers(session);
    const port = Number(valueOf(listed[0]?.block, "listen")?.split(":").pop() ?? 80);
    if (session.machine.servers.has(port)) {
      log("emerg", `bind() to 0.0.0.0:${port} failed (98: Address already in use)`);
      return 1;
    }
    // Without "daemon off" it goes to the background, and what started it ends.
    if (!args.join(" ").includes("daemon off")) return 0;
    log("notice", `nginx/${session.envVars.NGINX_VERSION ?? "1.25.3"}`);
    log("notice", "start worker processes");
    const server = {
      answer: (request: WebRequest) => {
        // Read every time, so changes to the files show at once.
        const res = answer(session, servers(session)[0] ?? { words: ["server"], block: [] }, request, (text) => say(io.err, `${stamp.nginx()} [error] 29#29: *1 ${text}, client: ${request.from}, server: localhost, request: "${request.method} ${request.path} HTTP/1.1", host: "${request.host}"`));
        say(io.out, `${request.from} - - [${stamp.access()}] "${request.method} ${request.path} HTTP/1.1" ${res.status} ${res.body.length} "-" "${request.agent}" "-"`);
        return res;
      },
    };
    active.set(session.machine, server);
    return yield* serve(session, port, server, () => {
      log("notice", "signal 3 (SIGQUIT) received, shutting down");
      log("notice", "exit");
    });
  },
};

/** The server nginx runs on each computer, for `nginx -s reload`. */
const active = new WeakMap<object, object>();

/** What the image's own script prints before it starts nginx. */
export const NGINX_SETUP = `/docker-entrypoint.sh: /docker-entrypoint.d/ is not empty, will attempt to perform configuration
/docker-entrypoint.sh: Looking for shell scripts in /docker-entrypoint.d/
/docker-entrypoint.sh: Launching /docker-entrypoint.d/10-listen-on-ipv6-by-default.sh
/docker-entrypoint.sh: Configuration complete; ready for start up`;
