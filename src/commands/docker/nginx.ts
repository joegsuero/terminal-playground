/** nginx: it serves the files its configuration points to, or passes requests on. */
import { findUser, permits } from "@/lib/access";
import { globRegex } from "@/lib/glob";
import { ProcessIO, Running, Sink, textOf } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { parseUrl, redirect, reply, WebRequest, WebResponse } from "@/lib/web";
import type { Command } from "@/types/types";
import { say, serve, stamp, takes, typeOf } from "./serve";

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

const MAIN = "/etc/nginx/nginx.conf";

/** The files of the configuration: the main one, and those it includes. */
const configFiles = (session: ShellSession, path = MAIN): { path: string; content: string }[] => {
  const content = session.getFile(path)?.content ?? "";
  const included = [...content.replace(/#.*$/gm, "").matchAll(/^\s*include\s+([^;]+);/gm)].flatMap(([, spec]) => matches(session, spec.trim()));
  return [{ path, content }, ...included.flatMap((p) => configFiles(session, p))];
};

/** The files an `include` means: a path from /etc/nginx, with a pattern at the end. */
const matches = (session: ShellSession, spec: string): string[] => {
  const full = spec.startsWith("/") ? spec : `/etc/nginx/${spec}`;
  const [dir, name] = [full.slice(0, full.lastIndexOf("/")), full.slice(full.lastIndexOf("/") + 1)];
  if (!/[*?[]/.test(name)) return [full];
  return session.getDirectory(dir).map((f) => f.name).filter((n) => !n.startsWith(".") && globRegex(name).test(n)).sort().map((n) => `${dir}/${n}`);
};

const servers = (session: ShellSession): Directive[] =>
  configFiles(session).flatMap(({ content }) => {
    const all = parseConfig(content);
    return [...all, ...(find(all, "http")?.block ?? [])];
  }).filter((d) => d.words[0] === "server");

/** Ports a server block listens on. "[::]:80" is port 80 too. */
const portsOf = (server: Directive): number[] => {
  const listen = (server.block ?? []).filter((d) => d.words[0] === "listen").map((d) => Number(d.words[1].split(":").pop()));
  return listen.length > 0 ? [...new Set(listen.filter((n) => n > 0))] : [80];
};

/** The server block a request is for: the one with its name, or the default one of the port. */
const serverFor = (all: Directive[], port: number, host: string): Directive | undefined => {
  const here = all.filter((s) => portsOf(s).includes(port));
  const name = host.split(":")[0];
  const named = (s: Directive, fits: (n: string) => boolean) => find(s.block, "server_name")?.words.slice(1).some(fits);
  return (
    here.find((s) => named(s, (n) => n === name)) ??
    here.find((s) => named(s, (n) => n.startsWith("*.") && name.endsWith(n.slice(1)))) ??
    here.find((s) => s.block?.some((d) => d.words[0] === "listen" && d.words.includes("default_server"))) ??
    here[0]
  );
};

/** The version of the image, or the one of the distribution. */
const versionOf = (session: ShellSession) => session.envVars.NGINX_VERSION ?? (session.ownsPrograms ? "1.24.0 (Ubuntu)" : "1.25.3");

const pageOf = (session: ShellSession) => (status: number, title: string) =>
  reply(status, "text/html", `<html>\n<head><title>${status} ${title}</title></head>\n<body>\n<center><h1>${status} ${title}</h1></center>\n<hr><center>nginx/${versionOf(session)}</center>\n</body>\n</html>\n`);

const answer = (session: ShellSession, server: Directive, request: WebRequest, complain: (text: string, level?: string) => void): WebResponse => {
  const page = pageOf(session);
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
    const [host] = request.host.split(":");
    // It adds the port it listens on, which is not the one -p published.
    const port = valueOf(server.block, "listen")?.match(/\d+$/)?.[0] ?? "80";
    const to = (back.words[2] ?? "").replace(/\$scheme/g, "http").replace(/\$(http_)?host/g, (_, http?: string) => (http ? request.host : host)).replace(/\$request_uri/g, request.path).replace(/\$uri/g, path);
    return status >= 300 && status < 400 ? redirect(status, to.startsWith("/") ? `http://${host}${port === "80" ? "" : `:${port}`}${to}` : to, page(status, { 301: "Moved Permanently", 307: "Temporary Redirect", 308: "Permanent Redirect" }[status] ?? "Found")) : reply(status, "text/plain", back.words[2]?.replace(/\\n/g, "\n") ?? "");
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
  if (file?.type === "file" && permits(file, session.user, "r")) return reply(200, typeOf(file.name) ?? "application/octet-stream", file.content ?? "");
  const denied = !file && session.whyMissing(base) === "Permission denied";
  if (!file && tries.includes("=404") && !session.isDirectory(base)) {
    if (denied) complain(`stat() "${base}" failed (13: Permission denied)`, "crit");
    return page(404, "Not Found");
  }
  if (denied) {
    complain(`"${base}" is forbidden (13: Permission denied)`);
    return page(403, "Forbidden");
  }
  if (file?.type === "file") {
    complain(`open() "${base}" failed (13: Permission denied)`);
    return page(403, "Forbidden");
  }
  if (session.isDirectory(base)) {
    complain(`directory index of "${base}" is forbidden`);
    return page(403, "Forbidden");
  }
  complain(`open() "${base}" failed (2: No such file or directory)`);
  return page(404, "Not Found");
};

/** What is wrong with the configuration, or null. */
const problem = (session: ShellSession): string | null => {
  for (const { path, content } of configFiles(session)) {
    const file = session.getFile(path);
    if (!file && path !== MAIN) return `open() "${path}" failed (2: No such file or directory) in ${MAIN}`;
    const text = content.replace(/#.*$/gm, "");
    const depth = (text.match(/{/g)?.length ?? 0) - (text.match(/}/g)?.length ?? 0);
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

/** Files the distribution sends its logs to. A container prints them. */
const LOGS = { access: "/var/log/nginx/access.log", error: "/var/log/nginx/error.log" };

/** What prints in a log file, whoever runs the server. */
const logFile = (session: ShellSession, path: string): Sink => ({ write: (line) => session.machine.journal.append(path, textOf(line)) });

/** What the master process does when `nginx -s` asks. */
interface Master {
  reload(): void;
  stop(): void;
}
/** The nginx that runs on each computer. */
const active = new WeakMap<object, Master>();

export const nginx: Command = {
  name: "nginx",
  description: "Web server",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { machine } = session;
    // On a computer of its own it is a service: it has log files, a user and a configuration it reads once.
    const host = session.ownsPrograms;
    const complain = (text: string) => say(io.err, `nginx: ${text}`);
    if (args[0] === "-v" || args[0] === "-V") {
      say(io.err, `nginx version: nginx/${versionOf(session)}`);
      return 0;
    }
    const has = (flag: string) => args.includes(flag);
    const option = (flag: string) => (has(flag) ? args[args.indexOf(flag) + 1] : undefined);
    const bad = args.find((a, i) => a.startsWith("-") && !/^-[tTqcgsp]$/.test(a) && !/^-[cgsp]$/.test(args[i - 1] ?? ""));
    if (bad) {
      complain(`invalid option: "${bad.replace(/^-/, "")}"`);
      return 1;
    }
    const log = (level: string, text: string, sink: Sink = host ? logFile(session, LOGS.error) : io.err) => say(sink, `${stamp.nginx()} [${level}] ${session.pid}#${session.pid}: ${text}`);
    if (host && session.user.uid !== 0) {
      complain(`[alert] could not open error log file: open() "${LOGS.error}" failed (13: Permission denied)`);
      log("warn", `the "user" directive makes sense only if the master process runs with super-user privileges, ignored in ${MAIN}:1`, io.err);
      log("emerg", 'open() "/run/nginx.pid" failed (13: Permission denied)', io.err);
      if (has("-t")) complain(`configuration file ${MAIN} test failed`);
      return 1;
    }
    const wrong = problem(session);
    if (wrong) {
      if (!has("-t")) log("emerg", wrong);
      complain(`[emerg] ${wrong}`);
      if (has("-t")) complain(`configuration file ${MAIN} test failed`);
      return 1;
    }
    if (has("-t")) {
      if (!has("-q")) say(io.err, `nginx: the configuration file ${MAIN} syntax is ok\nnginx: configuration file ${MAIN} test is successful`);
      return 0;
    }
    const order = option("-s");
    if (order !== undefined) {
      if (!["stop", "quit", "reopen", "reload"].includes(order)) {
        complain(`invalid option: "-s ${order}"`);
        return 1;
      }
      const master = active.get(machine);
      if (!master) {
        complain(`[error] open() "${host ? "/run" : "/var/run"}/nginx.pid" failed (2: No such file or directory)`);
        return 1;
      }
      if (order === "reload") master.reload();
      else if (order !== "reopen") master.stop();
      return 0;
    }
    let listed = servers(session);
    const ports = [...new Set(listed.flatMap(portsOf))];
    if (ports.length === 0) ports.push(80);
    const taken = ports.find((p) => machine.servers.has(p));
    if (taken !== undefined) {
      log("emerg", `bind() to 0.0.0.0:${taken} failed (98: Address already in use)`);
      if (host) complain(`[emerg] bind() to 0.0.0.0:${taken} failed (98: Address already in use)`);
      return 1;
    }
    // Without "daemon off" it goes to the background, and what started it ends.
    if (!args.join(" ").includes("daemon off")) {
      if (host) machine.services?.detach([...args, "-g", "daemon off;"]);
      return 0;
    }
    if (!host) takes(session, 7.5);
    log("notice", `nginx/${versionOf(session)}`);
    log("notice", "start worker processes");
    const worker = Object.assign(session.fork(), { user: (host && findUser(session.vfs, "www-data")) || session.user });
    const process = host ? machine.start({ ...(machine.get(session.pid + 1) || session.pid > 1000 ? {} : { pid: session.pid + 1 }), started: session.process.started, ppid: session.pid, user: "www-data", tty: "?", command: "nginx: worker process", memory: 6_144, unit: session.process.unit }) : undefined;
    const access = host ? logFile(session, LOGS.access) : io.out;
    const server = (port: number) => ({
      answer: (request: WebRequest) => {
        // The files are read every time. In a container so is the configuration.
        if (!host) listed = servers(session);
        const wanted = serverFor(listed, port, request.host) ?? { words: ["server"], block: [] };
        const name = find(wanted.block, "server_name")?.words[1] ?? "";
        const res = answer(worker, wanted, request, (text, level = "error") => say(host ? logFile(session, LOGS.error) : io.err, `${stamp.nginx()} [${level}] ${host ? `${process!.pid}#${process!.pid}` : "29#29"}: *1 ${text}, client: ${request.from}, server: ${name}, request: "${request.method} ${request.path} HTTP/1.1", host: "${request.host}"`));
        say(access, `${request.from} - - [${stamp.access()}] "${request.method} ${request.path} HTTP/1.1" ${res.status} ${res.body.length} "-" "${request.agent}"${host ? "" : ' "-"'}`);
        return res;
      },
    });
    const listen = (port: number) => machine.servers.set(port, { process: session.process, ...server(port) });
    active.set(machine, {
      reload: () => {
        const before = listed.flatMap(portsOf);
        listed = servers(session);
        const now = listed.flatMap(portsOf);
        for (const p of before) if (!now.includes(p)) machine.servers.delete(p);
        for (const p of now) if (!machine.servers.has(p)) listen(p);
        log("notice", "signal 1 (SIGHUP) received from 1, reconfiguring");
      },
      stop: () => session.process.kill?.("QUIT"),
    });
    try {
      for (const p of ports) listen(p);
      return yield* serve(session, [], server(ports[0]), () => {
        log("notice", "signal 3 (SIGQUIT) received, shutting down");
        log("notice", "exit");
      });
    } finally {
      for (const p of listed.flatMap(portsOf)) machine.servers.delete(p);
      active.delete(machine);
      if (process) machine.end(process.pid);
    }
  },
};

/** What the image's own script prints before it starts nginx. */
export const NGINX_SETUP = `/docker-entrypoint.sh: /docker-entrypoint.d/ is not empty, will attempt to perform configuration
/docker-entrypoint.sh: Looking for shell scripts in /docker-entrypoint.d/
/docker-entrypoint.sh: Launching /docker-entrypoint.d/10-listen-on-ipv6-by-default.sh
/docker-entrypoint.sh: Configuration complete; ready for start up`;
