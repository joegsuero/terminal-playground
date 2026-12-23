/** The caddy image: a server that reads a Caddyfile. */
import type { ContainerSession } from "@/lib/ContainerSession";
import type { ProcessIO } from "@/lib/process";
import { parseUrl, redirect, reply, WebRequest, WebResponse } from "@/lib/web";
import type { Command } from "@/types/types";
import { err, note, out, parseFlags } from "@/commands/linux/util";
import { program } from "./databases";
import { say, serve, takes, typeOf } from "./serve";

export const CADDYFILE = `# The Caddyfile is an easy way to configure your Caddy web server.
#
# Unless the file starts with a global options block, the first
# uncommented line is always the address of your site.
#
# To use your own domain name (with automatic HTTPS), first make
# sure your domain's A/AAAA DNS records are properly pointed to
# this machine's public IP, then replace ":80" below with your
# domain name.

:80 {
	# Set this path to your site's directory.
	root * /usr/share/caddy

	# Enable the static file server.
	file_server

	# Another common task is to set up a reverse proxy:
	# reverse_proxy localhost:8080

	# Or serve a PHP site through php-fpm:
	# php_fastcgi localhost:9000
}

# Refer to the Caddy docs for more information:
# https://caddyserver.com/docs/caddyfile
`;

export const CADDY_INDEX = `<!DOCTYPE html>
<html>
<head>
	<title>Caddy works!</title>
	<meta charset="utf-8">
</head>
<body>
	<h1>Congratulations!</h1>
	<p>Your web server is working. Now make it work for you.</p>
</body>
</html>
`;

interface Directive {
  words: string[];
  line: number;
  block?: Directive[];
}
interface Site {
  addresses: string[];
  body: Directive[];
}

class BadConfig extends Error {}

/** Each line is a directive. A { at its end opens a block. */
const readBlocks = (text: string, file: string): Directive[] => {
  const lines = text.split("\n");
  let at = 0;
  const block = (inner: boolean): Directive[] => {
    const list: Directive[] = [];
    while (at < lines.length) {
      const words = (lines[at++].replace(/(^|\s)#.*$/, "").match(/"(?:\\.|[^"])*"|`[^`]*`|\S+/g) ?? []).map((w) => (/^["`]/.test(w) ? w.slice(1, -1).replace(/\\"/g, '"') : w));
      const line = at;
      if (words.length === 0) continue;
      if (words[0] === "}") {
        if (!inner) throw new BadConfig(`${file}:${line}: unexpected '}' because no matching opening brace`);
        return list;
      }
      if (words[words.length - 1] === "{") list.push({ words: words.slice(0, -1), line, block: block(true) });
      else list.push({ words, line });
    }
    if (inner) throw new BadConfig(`${file}:${lines.length}: unexpected EOF`);
    return list;
  };
  return block(false);
};

const DIRECTIVES = new Set("root file_server respond reverse_proxy redir handle handle_path route header encode log tls try_files rewrite uri basicauth basic_auth php_fastcgi import request_body templates bind error handle_errors vars map method metrics abort push acme_server tracing request_header".split(" "));

const parseCaddyfile = (text: string, file: string): Site[] => {
  const all = readBlocks(text, file);
  // The options of the whole server are a block without a name.
  const [first] = all;
  const list = first && first.words.length === 0 ? all.slice(1) : all;
  if (list.length === 0) return [];
  const addresses = (d: Directive) => d.words.flatMap((w) => w.split(",")).filter(Boolean);
  const looksLikeAddress = (word: string) => /[.:]|^localhost$|^\*/.test(word) || word.startsWith("(");
  // One site alone needs no braces: the first line is its address.
  const sites = list[0].block === undefined ? [{ addresses: addresses(list[0]), body: list.slice(1) }] : list.map((d) => ({ addresses: addresses(d), body: d.block ?? [] }));
  const check = (d: Directive, deep = false) => {
    if (d.words[0]?.startsWith("@")) return;
    if (!DIRECTIVES.has(d.words[0])) throw new BadConfig(`${file}:${d.line}: unrecognized directive: ${d.words[0]}${!deep && looksLikeAddress(d.words[0]) ? "\nDid you mean to define a second site? If so, you must use curly braces around each site to separate their configurations." : ""}`);
    if (["handle", "handle_path", "route"].includes(d.words[0])) d.block?.forEach((x) => check(x, true));
  };
  sites.forEach((s) => s.body.forEach((d) => check(d)));
  return sites.filter((s) => !s.addresses[0]?.startsWith("("));
};

const portOf = (address: string): number => {
  const m = address.match(/^(?:(https?):\/\/)?([^/:]*)(?::(\d+))?/)!;
  return m[3] ? Number(m[3]) : m[1] === "http" ? 80 : 443;
};
const hostOf = (address: string) => address.replace(/^https?:\/\//, "").split(/[:/]/)[0];

/** "/api/*" fits what starts so. A matcher with a name is asked for in the site. */
const fits = (pattern: string | undefined, path: string, named: Directive[]): boolean => {
  if (!pattern || pattern === "*") return true;
  if (pattern.startsWith("@")) {
    const d = named.find((x) => x.words[0] === pattern);
    const paths = [...(d?.words[1] === "path" ? d.words.slice(2) : []), ...(d?.block?.filter((x) => x.words[0] === "path").flatMap((x) => x.words.slice(1)) ?? [])];
    return paths.length === 0 || paths.some((p) => fits(p, path, []));
  }
  return new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(path);
};
const isMatcher = (word = "") => word === "*" || word.startsWith("/") || word.startsWith("@");

const fileOf = (session: ContainerSession, root: string, path: string, browse: boolean): WebResponse => {
  const at = root + decodeURIComponent(path);
  const f = session.getFile(at);
  const index = f?.type === "directory" ? ["index.html", "index.txt"].map((n) => session.getFile(`${at}/${n}`)).find(Boolean) : f;
  if (index) return reply(200, typeOf(index.name) ?? "application/octet-stream", index.content ?? "");
  if (!f || !browse) return reply(404, "text/plain", "");
  return reply(200, "text/html", `<!DOCTYPE html>\n<html>\n<head><title>${path}</title></head>\n<body>\n${session.getDirectory(at).map((x) => `<a href="./${x.name}">${x.name}</a>`).join("\n")}\n</body>\n</html>\n`);
};

/** Known, and not imitated. */
const NOT_DONE = "rewrite uri basicauth basic_auth php_fastcgi import error handle_errors vars map method push acme_server request_body templates abort".split(" ");

/** The order Caddy gives to the directives, whatever order they are written in. */
const ORDER = ["redir", "handle", "handle_path", "route", "respond", "reverse_proxy", "file_server"];

const answer = (session: ContainerSession, body: Directive[], request: WebRequest, failed: (upstream: string, why: string) => void, outer = "/srv"): WebResponse => {
  const path = request.path.split("?")[0];
  const fill = (text: string) => text.replace(/\{(http\.request\.)?host\}/g, request.host.split(":")[0]).replace(/\{(http\.request\.)?hostport\}/g, request.host).replace(/\{path\}/g, path).replace(/\{(http\.request\.)?uri\}/g, request.path);
  const named = body.filter((d) => d.words[0].startsWith("@"));
  const split = (d: Directive) => (isMatcher(d.words[1]) ? { matcher: d.words[1], rest: d.words.slice(2) } : { matcher: undefined, rest: d.words.slice(1) });
  const root = body.filter((d) => d.words[0] === "root").map((d) => (d.words.length > 2 ? { matcher: d.words[1], dir: d.words[2] } : { matcher: "*", dir: d.words[1] })).find((r) => fits(r.matcher, path, named))?.dir ?? outer;
  const wanted = body.filter((d) => ORDER.includes(d.words[0]) && fits(split(d).matcher, path, named));
  // The longest path goes first, as in Caddy.
  wanted.sort((a, b) => ORDER.indexOf(a.words[0]) - ORDER.indexOf(b.words[0]) || (split(b).matcher ?? "").length - (split(a).matcher ?? "").length);
  for (const d of wanted) {
    const { matcher, rest } = split(d);
    switch (d.words[0]) {
      case "redir":
        return redirect(/^\d+$/.test(rest[1]) ? Number(rest[1]) : rest[1] === "permanent" ? 301 : 302, fill(rest[0] ?? ""));
      case "respond": {
        const [text = "", status] = /^\d{3}$/.test(rest[0] ?? "") ? ["", rest[0]] : rest;
        return reply(Number(status ?? 200), "text/plain; charset=utf-8", fill(text));
      }
      case "reverse_proxy": {
        const upstream = rest[0] ?? d.block?.find((x) => x.words[0] === "to")?.words[1] ?? "";
        const u = parseUrl(/^https?:/.test(upstream) ? upstream : `http://${upstream.replace(/^:/, "localhost:")}`);
        const r = u ? session.request({ ...u, path: request.path }, request.method, request.data) : { error: "dns" as const };
        if (!("error" in r)) return r;
        failed(upstream, r.error === "dns" ? `dial tcp: lookup ${u?.host ?? upstream} on 127.0.0.11:53: no such host` : `dial tcp ${session.lookup(u!.host)?.ip ?? u!.host}:${u!.port}: connect: connection refused`);
        return reply(502, "text/plain", "");
      }
      case "file_server": {
        const tries = body.find((x) => x.words[0] === "try_files")?.words.slice(1).map((t) => t.replace("{path}", path)) ?? [];
        return fileOf(session, root, tries.find((t) => session.getFile(root + t)?.type === "file") ?? path, rest.includes("browse"));
      }
      default: {
        const start = d.words[0] === "handle_path" ? (matcher ?? "").replace(/\*$/, "").replace(/\/$/, "") : "";
        return answer(session, d.block ?? [], { ...request, path: request.path.slice(start.length) || "/" }, failed, root);
      }
    }
  }
  return reply(200, "text/plain", "");
};

const caddy = program("caddy", "Web server with automatic HTTPS", function* (args, session, io: ProcessIO) {
  const version = session.envVars.CADDY_VERSION ?? "v2.7.6";
  const [command = "help", ...rest] = args;
  const f = parseFlags(rest, { value: "carbl", bool: "vw", longValue: ["config", "adapter", "root", "listen", "body", "from", "to", "status", "address"], long: ["browse", "watch", "overwrite", "access-log", "environ", "envfile", "diff"] });
  const log = (level: string, message: string, more: Record<string, unknown> = {}) => say(io.err, JSON.stringify({ level, ts: Date.now() / 1000, ...(more.logger ? { logger: more.logger } : {}), msg: message, ...Object.fromEntries(Object.entries(more).filter(([k]) => k !== "logger")) }));
  const fail = (text: string) => {
    io.write([err(`Error: ${text}`)]);
    return 1;
  };
  /** The Caddyfile of the current directory needs no option. "" when there is none. */
  const file = f.get("c", "config") ?? (command === "fmt" ? f.operands[0] : undefined) ?? (session.getFile("Caddyfile") ? "Caddyfile" : "");
  const announce = () => (f.get("c", "config") ? log("info", "using provided configuration", { config_file: file, config_adapter: "caddyfile" }) : log("info", "using adjacent Caddyfile"));
  const read = (): Site[] => {
    const text = session.getFile(file)?.content;
    if (typeof text !== "string") throw new BadConfig(`reading config from file: open ${file}: no such file or directory`);
    try {
      return parseCaddyfile(text.replace(/\{\$(\w+)(?::([^}]*))?\}/g, (_, name: string, other = "") => session.envVars[name] ?? other), file);
    } catch (e) {
      if (e instanceof BadConfig) throw new BadConfig(`adapting config using caddyfile: ${e.message}`);
      throw e;
    }
  };

  let sites: Site[];
  try {
    switch (command) {
      case "version":
        io.write([out(`${version} h1:w0NymbG2m9PcvKWsrXO6EEkY9Ru4FJK8uQbYcev1p3A=`)]);
        return 0;
      case "help":
      case "--help":
        io.write([out("Caddy is an extensible server platform written in Go.\n\nUsage:\n  caddy [command]\n\nCommands:\n  file-server   Spins up a production-ready file server\n  fmt           Formats a Caddyfile\n  reload        Changes the config of the running Caddy instance\n  respond       Simple, hard-coded HTTP responses for development and testing\n  reverse-proxy A quick and production-ready reverse proxy\n  run           Starts the Caddy process and blocks indefinitely\n  validate      Tests whether a configuration file is valid\n  version       Prints the version")]);
        return 0;
      case "validate":
        if (!file) return fail("input file required when there is no Caddyfile in current directory (use --config flag)");
        announce();
        read();
        io.write([out("Valid configuration")]);
        return 0;
      case "fmt":
        read();
        io.write([out((session.getFile(file)?.content ?? "").replace(/^(?: {4}| {2})+/gm, (s) => "\t".repeat(Math.ceil(s.length / 4))).replace(/\n$/, ""))]);
        return 0;
      case "reload":
        if (!file) return fail("no config file to load");
        if (!session.machine.servers.has(2019)) return fail(`sending configuration to instance: performing request: Post "http://localhost:2019/load": dial tcp 127.0.0.1:2019: connect: connection refused`);
        announce();
        active.set(session.machine, read());
        return 0;
      case "file-server":
        sites = [{ addresses: [f.get("l", "listen") ?? ":80"], body: [{ words: ["root", "*", f.get("r", "root") ?? session.currentPath], line: 1 }, { words: ["file_server", ...(f.has("browse", "b") ? ["browse"] : [])], line: 2 }] }];
        break;
      case "respond":
        sites = [{ addresses: [f.get("l", "listen") ?? ":80"], body: [{ words: ["respond", f.get("b", "body") ?? f.operands[0] ?? "", f.get("s", "status") ?? "200"], line: 1 }] }];
        break;
      case "reverse-proxy":
        if (!f.get("to")) return fail("--to is required");
        sites = [{ addresses: [f.get("from") ?? "localhost"], body: [{ words: ["reverse_proxy", f.get("to")!], line: 1 }] }];
        break;
      case "run":
        if (file) announce();
        sites = file ? read() : [];
        break;
      default:
        return fail(`unknown command "${command}" for "caddy"`);
    }
  } catch (e) {
    if (e instanceof BadConfig) return fail(e.message);
    throw e;
  }

  const ignored = [...new Set(sites.flatMap((s) => s.body.map((d) => d.words[0])).filter((w) => NOT_DONE.includes(w)))];
  // Not a note(): `docker logs` leaves those out, and most people start it with -d.
  if (ignored.length > 0) say(io.err, `(this playground does not imitate ${ignored.join(", ")}: the site works as if ${ignored.length > 1 ? "they were" : "it was"} not there)`);
  takes(session, 12);
  active.set(session.machine, sites);
  const secure = sites.flatMap((s) => s.addresses).filter((a) => portOf(a) === 443).map(hostOf).filter(Boolean);
  const ports = [...new Set([...sites.flatMap((s) => s.addresses).map(portOf), ...(secure.length > 0 ? [80] : [])])];
  log("info", "admin endpoint started", { logger: "admin", address: "localhost:2019", enforce_origin: false, origins: ["//localhost:2019", "//[::1]:2019", "//127.0.0.1:2019"] });
  if (secure.length > 0) {
    log("info", "enabling automatic TLS certificate management", { logger: "http", domains: secure });
    io.write([note("(there are no certificates here: the ports of HTTPS answer without encryption)")]);
  } else if (ports.length > 0) log("warn", "server is listening only on the HTTP port, so no automatic HTTPS will be applied to this server", { logger: "http.auto_https", server_name: "srv0", http_port: 80 });
  for (const [i, p] of ports.entries()) log("info", "server running", { logger: "http.log", name: `srv${i}`, protocols: ["h1", "h2", "h3"], port: p });
  log("info", "autosaved config (load with --resume flag)", { file: "/config/caddy/autosave.json" });
  log("info", "serving initial configuration");
  const server = (port: number) => ({
    answer: (request: WebRequest): WebResponse => {
      const [host] = request.host.split(":");
      const all = active.get(session.machine) ?? [];
      const find = (p: number) => {
        const here = all.flatMap((s) => s.addresses.filter((a) => portOf(a) === p).map((a) => ({ host: hostOf(a), body: s.body })));
        return here.find((s) => s.host === host) ?? here.find((s) => s.host === "" || s.host.startsWith("*"));
      };
      const site = find(port);
      if (!site && port === 80 && find(443)) return redirect(308, `https://${host}${request.path}`);
      if (!site) return reply(200, "text/plain", "");
      return answer(session, site.body, request, (upstream, why) => log("error", why, { logger: "http.log.error", request: { remote_ip: request.from, method: request.method, host: request.host, uri: request.path }, status: 502, upstream }));
    },
  });
  session.machine.servers.set(2019, { local: true, answer: () => reply(200, "application/json", `${JSON.stringify({ apps: { http: { servers: Object.fromEntries(ports.map((p, i) => [`srv${i}`, { listen: [`:${p}`] }])) } } })}\n`) });
  try {
    return yield* serve(session, ports, server, () => {
      log("info", "shutting down apps, then terminating", { signal: "SIGTERM" });
      log("warn", "exiting; byeee!! 👋", { signal: "SIGTERM" });
      log("info", "shutdown complete", { signal: "SIGTERM", exit_code: 0 });
    });
  } finally {
    session.machine.servers.delete(2019);
  }
});

/** The configuration each server runs with: `caddy reload` changes it, and editing the file alone does not. */
const active = new WeakMap<object, Site[]>();

export const caddyPrograms: Record<string, Command> = { caddy };
