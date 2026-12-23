/** Apache: the httpd image, and the server inside the wordpress one. */
import type { ContainerSession } from "@/lib/ContainerSession";
import type { ProcessIO, Running } from "@/lib/process";
import { redirect, reply, WebRequest, WebResponse } from "@/lib/web";
import type { Command } from "@/types/types";
import { out, parseFlags } from "@/commands/linux/util";
import { program } from "./databases";
import { say, serve, stamp, takes, typeOf } from "./serve";

const ROOT = "/usr/local/apache2";
const CONF = `${ROOT}/conf/httpd.conf`;

export const HTTPD_CONF = `#
# This is the main Apache HTTP server configuration file.
#
ServerRoot "${ROOT}"

Listen 80

LoadModule mpm_event_module modules/mod_mpm_event.so
LoadModule authz_core_module modules/mod_authz_core.so
LoadModule mime_module modules/mod_mime.so
LoadModule log_config_module modules/mod_log_config.so
LoadModule dir_module modules/mod_dir.so
LoadModule autoindex_module modules/mod_autoindex.so

ServerAdmin you@example.com

#ServerName www.example.com:80

DocumentRoot "${ROOT}/htdocs"
<Directory "${ROOT}/htdocs">
    Options Indexes FollowSymLinks
    AllowOverride None
    Require all granted
</Directory>

<IfModule dir_module>
    DirectoryIndex index.html
</IfModule>

ErrorLog /proc/self/fd/2
LogLevel warn
CustomLog /proc/self/fd/1 common
`;

const page = (status: number, title: string, text: string) =>
  reply(status, "text/html", `<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN">\n<html><head>\n<title>${status} ${title}</title>\n</head><body>\n<h1>${title}</h1>\n<p>${text}</p>\n</body></html>\n`);

export const notFound = () => page(404, "Not Found", "The requested URL was not found on this server.");

/** How a line of the error log begins. Only the httpd image runs with threads. */
export const errorLine = (session: ContainerSession, module: string, level: string, threads = false) => `[${stamp.apache()}] [${module}:${level}] [pid ${session.pid}${threads ? ":tid 139872465123200" : ""}]`;

/** Say in the log what every Apache says when it starts, answer, and say goodbye. */
export function* runApache(session: ContainerSession, io: ProcessIO, o: { name: string; product: string; command: string; port: number; named: boolean; answer: (request: WebRequest) => WebResponse }): Running {
  const log = (module: string, code: string, text: string) => say(io.err, `${errorLine(session, module, "notice", o.name === "httpd")} ${code}: ${text}`);
  const ip = session.vfs.getItem("/etc/hosts")?.content?.trim().split("\n").pop()?.split("\t")[0] ?? "127.0.0.1";
  if (!o.named) for (let i = 0; i < 2; i++) say(io.err, `AH00558: ${o.name}: Could not reliably determine the server's fully qualified domain name, using ${ip}. Set the 'ServerName' directive globally to suppress this message`);
  if (session.machine.servers.has(o.port)) {
    say(io.err, `(98)Address already in use: AH00072: make_sock: could not bind to address 0.0.0.0:${o.port}\nno listening sockets available, shutting down\nAH00015: Unable to open logs`);
    return 1;
  }
  const module = o.name === "httpd" ? "mpm_event" : "mpm_prefork";
  takes(session, o.name === "httpd" ? 9 : 22);
  log(module, module === "mpm_event" ? "AH00489" : "AH00163", `${o.product} configured -- resuming normal operations`);
  log("core", "AH00094", `Command line: '${o.command}'`);
  const server = {
    answer: (request: WebRequest) => {
      const r = o.answer(request);
      say(io.out, `${request.from} - - [${stamp.access()}] "${request.method} ${request.path} HTTP/1.1" ${r.status} ${r.body.length || "-"}${o.name === "httpd" ? "" : ` "-" "${request.agent}"`}`);
      return r;
    },
  };
  return yield* serve(session, o.port, server, () => log(module, module === "mpm_event" ? "AH00492" : "AH00170", "caught SIGWINCH, shutting down gracefully"));
}

const valueOf = (conf: string, name: string) => conf.match(new RegExp(`^\\s*${name}\\s+"?([^"\\n]+?)"?\\s*$`, "mi"))?.[1];

/** What a line of the configuration has that Apache does not know, or null. */
const problem = (conf: string): string | null => {
  const open: { name: string; line: number }[] = [];
  for (const [i, raw] of conf.split("\n").entries()) {
    const line = raw.trim();
    const [, end, name] = line.match(/^<(\/?)(\w+)/) ?? [];
    if (name && !end) open.push({ name, line: i + 1 });
    else if (name && open.pop()?.name !== name) return `Syntax error on line ${i + 1} of ${CONF}:\n</${name}> without matching <${name}> section`;
    const word = line.match(/^(\w+)\b/)?.[1];
    if (word && !/^(Server|Listen|Load|Document|Directory|Options|Allow|Require|Error|Log|Custom|Add|User|Group|Include|Redirect|Rewrite|Proxy|Alias|Script|Header|SSL|Set|Order|Deny|Types|Enable|MIME|Max|Min|Start|Threads|KeepAlive|Timeout|Host|Access|Auth|Expires|Fallback|Define|Index|Php|Env|Pass|Unset|Remove|Force|Default|Use|Protocols|Mutex|Pid|Trace|File|Charset)/i.test(word)) return `Syntax error on line ${i + 1} of ${CONF}:\nInvalid command '${word}', perhaps misspelled or defined by a module not included in the server configuration`;
  }
  const last = open.pop();
  return last ? `Syntax error on line ${last.line} of ${CONF}:\n${CONF}:${last.line}: <${last.name}> was not closed.` : null;
};

/** The files of a site, or the list of what is in a directory without an index. */
const files = (session: ContainerSession, { path, host }: WebRequest): WebResponse => {
  const conf = session.getFile(CONF)?.content ?? "";
  const root = valueOf(conf, "DocumentRoot") ?? `${ROOT}/htdocs`;
  const at = decodeURIComponent(path.split("?")[0]);
  const file = session.getFile(root + at);
  const read = (f: NonNullable<typeof file>) => reply(200, typeOf(f.name) ?? "text/plain", f.content ?? "");
  if (!file) return session.vfs.exists(root + at) ? page(403, "Forbidden", "You don't have permission to access this resource.") : notFound();
  if (file.type !== "directory") return read(file);
  if (!at.endsWith("/")) {
    const to = `http://${host}${at}/`;
    return redirect(301, to, page(301, "Moved Permanently", `The document has moved <a href="${to}">here</a>.`));
  }
  const index = (valueOf(conf, "DirectoryIndex") ?? "index.html").split(/\s+/).map((n) => session.getFile(`${root}${at}${n}`)).find((f) => f?.type === "file");
  if (index) return read(index);
  if (!/^\s*Options\b.*\bIndexes/m.test(conf.replace(/-Indexes/g, ""))) return page(403, "Forbidden", "You don't have permission to access this resource.");
  const names = [...(at === "/" ? [] : ["../"]), ...session.getDirectory(root + at).map((f) => (f.type === "directory" ? `${f.name}/` : f.name)).sort()];
  return reply(200, "text/html", `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">\n<html>\n <head>\n  <title>Index of ${at.replace(/(.)\/$/, "$1")}</title>\n </head>\n <body>\n<h1>Index of ${at.replace(/(.)\/$/, "$1")}</h1>\n<ul>${names.map((n) => (n === "../" ? `<li><a href="../"> Parent Directory</a></li>` : `<li><a href="${n}"> ${n}</a></li>`)).join("\n")}\n</ul>\n</body></html>\n`);
};

const httpd = (name: string) =>
  program(name, "Apache web server", function* (args, session, io) {
    const version = session.envVars.HTTPD_VERSION ?? "2.4.58";
    const f = parseFlags(args, { bool: "vVtXS", value: "Dfkc" });
    if (f.has("v", "V")) {
      io.write([out(`Server version: Apache/${version} (Unix)\nServer built:   Jan 11 2024 02:12:24`)]);
      return 0;
    }
    const conf = session.getFile(CONF)?.content;
    if (conf === undefined) {
      say(io.err, `httpd: Could not open configuration file ${CONF}: No such file or directory`);
      return 1;
    }
    const wrong = problem(conf);
    if (wrong) {
      say(io.err, `${f.has("t") ? "" : "httpd: "}${wrong}`);
      return 1;
    }
    if (f.has("t")) {
      say(io.err, "Syntax OK");
      return 0;
    }
    // A reload: the files and the configuration are read for every request.
    if (f.has("k")) return 0;
    return yield* runApache(session, io, {
      name: "httpd", product: `Apache/${version} (Unix)`, command: "httpd -D FOREGROUND", port: Number(valueOf(conf, "Listen")?.split(":").pop() ?? 80), named: valueOf(conf, "ServerName") !== undefined,
      answer: (request) => files(session, request),
    });
  });

export const apachePrograms: Record<string, Command> = { "httpd-foreground": httpd("httpd-foreground"), httpd: httpd("httpd") };
