/** Images that are an application with a page: wordpress, adminer, and the registry. */
import type { ContainerSession } from "@/lib/ContainerSession";
import type { ProcessIO } from "@/lib/process";
import { redirect, reply, WebRequest, WebResponse } from "@/lib/web";
import type { Command } from "@/types/types";
import { err, note, out } from "@/commands/linux/util";
import { errorLine, notFound, runApache } from "./apache";
import { giveTo, program } from "./databases";
import { MysqlServer } from "./mysql";
import { registryAnswer } from "./registry";
import { say, serve, stamp, takes, typeOf } from "./serve";
import { Database, execute, Value } from "./sql";

// ---- wordpress -------------------------------------------------------------------------------

const SITE = "/var/www/html";
const NAMES = ["HOST", "USER", "PASSWORD", "NAME"] as const;
const OURS = ["wp-login.php", "wp-settings.php", "wp-load.php", "xmlrpc.php", "license.txt", "readme.html"];

/** Where the image has it. The site is copied from there. */
export const WP_CONFIG = `<?php\n${NAMES.map((n) => `define( 'DB_${n}', getenv_docker('WORDPRESS_DB_${n}', '${{ HOST: "mysql", USER: "example username", PASSWORD: "example password", NAME: "wordpress" }[n]}') );`).join("\n")}\n$table_prefix = getenv_docker('WORDPRESS_TABLE_PREFIX', 'wp_');\nrequire_once ABSPATH . 'wp-settings.php';\n`;

/** What the image does before Apache starts: the site is copied to its volume once. */
export const prepareWordpress = (session: ContainerSession, io: ProcessIO) => {
  const { vfs, envVars } = session;
  if (!vfs.exists(`${SITE}/index.php`)) {
    say(io.err, `WordPress not found in ${SITE} - copying now...`);
    if (vfs.list(SITE).length > 0) say(io.err, `WARNING: ${SITE} is not empty! (copying anyhow)`);
    vfs.writeFile(`${SITE}/index.php`, "<?php\ndefine( 'WP_USE_THEMES', true );\nrequire __DIR__ . '/wp-blog-header.php';\n");
    for (const f of OURS) vfs.writeFile(`${SITE}/${f}`, f.endsWith(".php") ? "<?php\n// WordPress\n" : "WordPress - Web publishing software\n");
    for (const d of ["wp-admin", "wp-includes", "wp-content/themes/twentytwentyfour", "wp-content/plugins", "wp-content/uploads"]) vfs.mkdir(`${SITE}/${d}`, true);
    giveTo(session, SITE, "www-data");
    say(io.err, `Complete! WordPress has been successfully copied to ${SITE}`);
  }
  const given = Object.keys(envVars).filter((n) => n.startsWith("WORDPRESS_"));
  if (vfs.exists(`${SITE}/wp-config.php`) || given.length === 0) return;
  say(io.err, `No 'wp-config.php' found in ${SITE}, but 'WORDPRESS_...' variables supplied; copying 'wp-config-docker.php' (${given.sort().join(" ")})`);
  vfs.writeFile(`${SITE}/wp-config.php`, vfs.getItem("/usr/src/wordpress/wp-config-docker.php")?.content ?? "");
};

/** Where people look for the rest of the application: in what curl shows. */
const html = (status: number, title: string, body: string): WebResponse => reply(status, "text/html", `<!DOCTYPE html>\n<html lang="en-US">\n<head>\n\t<meta charset="UTF-8" />\n\t<title>${title}</title>\n</head>\n<body>\n${body}\n<!-- This playground imitates a few pages of this application, and does not run its PHP. -->\n</body>\n</html>\n`);
const goTo = ({ host }: WebRequest, path: string) => redirect(302, `http://${host}${path}`);

/** The database of a site, or why there is none. */
const siteDatabase = (session: ContainerSession): { server: MysqlServer; name: string; db: Database } | { problem: string } => {
  const env = session.envVars;
  const config = session.vfs.getItem(`${SITE}/wp-config.php`)?.content ?? "";
  /** WORDPRESS_DB_PASSWORD_FILE says where a secret is. */
  const secret = (n: string) => session.vfs.getItem(env[`WORDPRESS_DB_${n}_FILE`] ?? "")?.content?.trimEnd();
  const get = (n: (typeof NAMES)[number]) => env[`WORDPRESS_DB_${n}`] ?? secret(n) ?? config.match(new RegExp(`'DB_${n}',\\s*(?:getenv_docker\\('\\w+',\\s*)?'([^']*)'`))?.[1] ?? "";
  const [host, port = "3306"] = get("HOST").split(":");
  const target = session.reach(host, Number(port));
  if (!target) return { problem: session.lookup(host) ? "mysqli_real_connect(): (HY000/2002): Connection refused" : `mysqli_real_connect(): php_network_getaddresses: getaddrinfo for ${host} failed: Name or service not known` };
  const server = new MysqlServer(target);
  const refused = server.refuses(get("USER"), get("PASSWORD"), session.lookup(session.envVars.HOSTNAME ?? "")?.ip ?? "%");
  if (refused) return { problem: `mysqli_real_connect(): (HY000/1045): ${refused}` };
  if (!server.has(get("NAME"))) return { problem: `Unknown database '${get("NAME")}'` };
  return { server, name: get("NAME"), db: server.read(get("NAME")) };
};

const INSTALL = `<p id="logo">WordPress</p>
<h1>Welcome</h1>
<p>Welcome to the famous five-minute WordPress installation process! Just fill in the information below and you&#8217;ll be on your way to using the most extendable and powerful personal publishing platform in the world.</p>
<h2>Information needed</h2>
<form id="setup" method="post" action="install.php?step=2">
\t<input name="weblog_title" type="text" id="weblog_title" />
\t<input name="user_name" type="text" id="user_login" />
\t<input name="admin_password" type="password" id="pass1" />
\t<input name="admin_email" type="email" id="admin_email" />
</form>`;

const wordpress = (session: ContainerSession, request: WebRequest, complain: (text: string) => void): WebResponse => {
  const path = request.path.split("?")[0];
  const file = session.getFile(SITE + path);
  if (file?.type === "file" && !path.endsWith(".php")) return reply(200, typeOf(file.name) ?? "text/plain", file.content ?? "");
  if (!session.vfs.exists(`${SITE}/wp-config.php`)) return path === "/wp-admin/setup-config.php" ? html(200, "WordPress &rsaquo; Setup Configuration File", "<p>Welcome to WordPress. Before getting started, you will need to know the following items.</p>") : goTo(request, "/wp-admin/setup-config.php");
  const found = siteDatabase(session);
  if ("problem" in found) {
    complain(`PHP Warning:  ${found.problem} in ${SITE}/wp-includes/class-wpdb.php on line 1982`);
    return html(500, "Database Error", '<div class="wp-die-message"><h1>Error establishing a database connection</h1></div>');
  }
  const { server, name, db } = found;
  const prefix = session.envVars.WORDPRESS_TABLE_PREFIX ?? "wp_";
  const sql = (text: string) => execute(db, text, "mysql", { user: "", database: name, version: "" });
  const installed = Object.hasOwn(db, `${prefix}options`);
  if (path === "/wp-admin/install.php") {
    if (installed) return html(200, "WordPress &rsaquo; Installation", "<h1>Already Installed</h1>\n<p>You appear to have already installed WordPress. To reinstall please clear your old database tables first.</p>");
    if (request.method !== "POST") return html(200, "WordPress &rsaquo; Installation", INSTALL);
    const form = new URLSearchParams(request.data ?? "");
    const text = (field: string, other = "") => `'${(form.get(field) || other).replace(/'/g, "''")}'`;
    if (!form.get("user_name") || !form.get("admin_email")) return html(200, "WordPress &rsaquo; Installation", `<p class="message">Please provide a valid ${form.get("user_name") ? "email address" : "username"}.</p>\n${INSTALL}`);
    sql(`create table ${prefix}options (option_id int auto_increment primary key, option_name varchar(191) unique, option_value text)`);
    sql(`create table ${prefix}users (ID int auto_increment primary key, user_login varchar(60), user_email varchar(100))`);
    sql(`create table ${prefix}posts (ID int auto_increment primary key, post_title text, post_content text, post_status varchar(20) default 'publish')`);
    sql(`insert into ${prefix}options (option_name, option_value) values ('siteurl', 'http://${request.host}'), ('blogname', ${text("weblog_title", "My Site")})`);
    sql(`insert into ${prefix}users (user_login, user_email) values (${text("user_name")}, ${text("admin_email")})`);
    sql(`insert into ${prefix}posts (post_title, post_content) values ('Hello world!', 'Welcome to WordPress. This is your first post. Edit or delete it, then start writing!')`);
    server.write(name, db);
    return html(200, "WordPress &rsaquo; Installation", "<h1>Success!</h1>\n<p>WordPress has been installed. Thank you, and enjoy!</p>");
  }
  if (!installed) return goTo(request, "/wp-admin/install.php");
  const rows = (text: string): Value[][] => sql(text).rows ?? [];
  const title = String(rows(`select option_value from ${prefix}options where option_name = 'blogname'`)[0]?.[0] ?? "");
  if (path === "/wp-login.php") return html(200, `Log In &lsaquo; ${title} &#8212; WordPress`, '<form name="loginform" id="loginform" action="wp-login.php" method="post"></form>');
  if (path.startsWith("/wp-admin")) return goTo(request, `/wp-login.php?redirect_to=${encodeURIComponent(`http://${request.host}${path}`)}&reauth=1`);
  if (path !== "/" && path !== "/index.php") return html(404, `Page not found &#8211; ${title}`, "<h1>Page Not Found</h1>");
  return html(200, title, `<h1>${title}</h1>\n${rows(`select post_title, post_content from ${prefix}posts where post_status = 'publish' order by ID desc`).map(([t, c]) => `<h2>${t}</h2>\n<p>${c}</p>`).join("\n")}`);
};

const apache2 = program("apache2-foreground", "Apache web server with PHP", function* (_args, session, io) {
  const php = session.envVars.PHP_VERSION ?? "8.2.14";
  // Other images of PHP start it too, and only wordpress has a site.
  /** A page that does its sums and always says the same, like the one of registry.k8s.io/hpa-example. */
  const same = () => session.vfs.getItem(`${SITE}/index.php`)?.content?.match(/echo "([^"$\\]*)";\s*\?>\s*$/)?.[1];
  const isSite = session.vfs.exists(`${SITE}/wp-login.php`);
  return yield* runApache(session, io, {
    name: "apache2", product: `Apache/2.4.57 (Debian) PHP/${php}`, command: "apache2 -D FOREGROUND", port: 80, named: false,
    answer: (request) => (isSite ? wordpress(session, request, (text) => say(io.err, `${errorLine(session, "php", "warn")} [client ${request.from}:51234] ${text}`)) : request.path.split("?")[0] === "/" && same() !== undefined ? reply(200, "text/html; charset=UTF-8", same()!) : notFound()),
  });
});

// ---- adminer ---------------------------------------------------------------------------------

const LOGIN = `<form action='' method='post'>
<table cellspacing='0' class='layout'>
<tr><th>System<td><select name='auth[driver]'><option value="server" selected>MySQL<option value="pgsql">PostgreSQL</select>
<tr><th>Server<td><input name="auth[server]" value="{server}" title="hostname[:port]" placeholder="localhost">
<tr><th>Username<td><input name="auth[username]" id="username">
<tr><th>Password<td><input type="password" name="auth[password]">
<tr><th>Database<td><input name="auth[db]">
</table>
<p><input type='submit' value='Login'>
</form>`;

/** The server PHP brings: here it only shows the page where Adminer asks who you are. */
const php = program("php", "PHP", function* (args, session, io) {
  const version = session.envVars.PHP_VERSION ?? "8.2.14";
  if (args[0] === "-v" || args[0] === "--version") {
    io.write([out(`PHP ${version} (cli) (built: Jan 11 2024 10:26:30) (NTS)\nCopyright (c) The PHP Group\nZend Engine v${version.replace(/^\d+/, (major) => String(Number(major) - 4))}, Copyright (c) Zend Technologies`)]);
    return 0;
  }
  const at = args.indexOf("-S");
  if (at < 0 || !session.envVars.ADMINER_VERSION) {
    io.write([err(`php: there is nothing here to run PHP with`), note("(only the pages of the adminer and wordpress images are imitated)")]);
    return 1;
  }
  const port = Number(args[at + 1]?.split(":").pop()) || 8080;
  const log = (text: string) => say(io.err, `[${stamp.apache(new Date(), false)}] ${text}`);
  takes(session, 18);
  log(`PHP ${version} Development Server (http://${args[at + 1]}) started`);
  io.write([note("(only the login page of Adminer is here: docker exec into the database, and use its own client)")]);
  return yield* serve(session, port, {
    answer: (request) => {
      const who = `[::ffff:${request.from}]:51234`;
      log(`${who} Accepted`);
      const r = html(200, "Login - Adminer", LOGIN.replace("{server}", session.envVars.ADMINER_DEFAULT_SERVER ?? "db"));
      log(`${who} [${r.status}]: ${request.method} ${request.path}`);
      log(`${who} Closing`);
      return r;
    },
  });
});

// ---- registry --------------------------------------------------------------------------------

const registry = program("registry", "Keep images and give them", function* (args, session, io) {
  const version = session.envVars.REGISTRY_VERSION ?? "2.8.3";
  const [command, file] = args;
  if (command === "--version" || command === "-v") {
    io.write([out(`registry github.com/docker/distribution ${version}`)]);
    return 0;
  }
  if (command === "garbage-collect") {
    io.write([note("(garbage-collect is not simulated: docker rm -v the registry, or its volume, to free the space)")]);
    return 1;
  }
  if (command !== "serve") {
    io.write([err("`registry`\n\nUsage:\n  registry [flags]\n  registry [command]\n\nAvailable Commands:\n  serve           `serve` stores and distributes Docker images\n  garbage-collect `garbage-collect` deletes layers not referenced by any manifests\n  help            Help about any command\n\nFlags:\n  -h, --help=false: help for registry\n  -v, --version=false: show the version and exit")]);
    return command ? 1 : 0;
  }
  const config = file && session.getFile(file)?.content;
  if (typeof config !== "string") {
    say(io.err, `configuration error: ${file ? `open ${file}: no such file or directory` : "configuration path unspecified"}`);
    return 1;
  }
  const instance = crypto.randomUUID();
  const log = (level: string, text: string) => say(io.err, `time="${new Date().toISOString().replace("Z", "000000Z")}" level=${level} msg="${text}" go.version=go1.20.8 instance.id=${instance} service=registry version=${version}`);
  takes(session, 11);
  const port = Number((session.envVars.REGISTRY_HTTP_ADDR ?? config.match(/^\s*addr:\s*(\S+)/m)?.[1] ?? ":5000").split(":").pop());
  log("warning", "No HTTP secret provided - generated random secret. This may cause problems with uploads if multiple registries are behind a load-balancer. To provide a shared secret, fill in http.secret in the configuration file or set the REGISTRY_HTTP_SECRET environment variable.");
  log("info", "redis not configured");
  log("info", "Starting upload purge in 52m0s");
  log("info", "using inmemory blob descriptor cache");
  log("info", `listening on [::]:${port}`);
  return yield* serve(session, port, {
    answer: (request) => {
      const r = registryAnswer(session, request.path);
      say(io.out, `${request.from} - - [${stamp.access()}] "${request.method} ${request.path} HTTP/1.1" ${r.status} ${r.body.length} "" "${request.agent}"`);
      return r;
    },
  });
});

export const webAppPrograms: Record<string, Command> = { "apache2-foreground": apache2, php, registry };
