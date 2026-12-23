/** The programs well-known images bring: their servers, and the clients of those. */
import type { ContainerSession } from "@/lib/ContainerSession";
import { FOREVER, ProcessIO, Running } from "@/lib/process";
import { reply } from "@/lib/web";
import { newDirectory, newFile } from "@/lib/vfs";
import type { Command } from "@/types/types";
import { err, lines, note, parseFlags } from "@/commands/linux/util";
import { apps } from "./apps";
import { HELLO } from "./catalog";
import { nginx, NGINX_SETUP } from "./nginx";
import { packageManagers } from "./packages";
import { parseBytes } from "./util";
import { say, serve, stamp, takes } from "./serve";

const program = (name: string, description: string, run: (args: string[], session: ContainerSession, io: ProcessIO) => Running<number | void>): Command => ({
  name,
  description,
  ownHelp: true,
  execute: () => [],
  run,
});

const isEmpty = (session: ContainerSession, dir: string) => session.vfs.list(dir).length === 0;

/** Files of a database, so that a volume keeps it and the next container finds it. */
const createDatabase = (session: ContainerSession, dir: string, owner: string, files: Record<string, string>) => {
  for (const [name, content] of Object.entries(files)) {
    session.vfs.put(`${dir}/${name}`, name.endsWith("/") ? newDirectory("", "drwx------", owner) : newFile("", content, owner, "-rw-------"));
  }
};

// ---- Databases ------------------------------------------------------------------

const POSTGRES_NEEDS = `Error: Database is uninitialized and superuser password is not specified.
       You must specify POSTGRES_PASSWORD to a non-empty value for the
       superuser. For example, "-e POSTGRES_PASSWORD=password" on "docker run".

       You may also use "POSTGRES_HOST_AUTH_METHOD=trust" to allow all
       connections without a password. This is *not* recommended.

       See PostgreSQL documentation about "trust":
       https://www.postgresql.org/docs/current/auth-trust.html`;

const postgres = program("postgres", "PostgreSQL database server", function* (args, session, io) {
  const version = session.envVars.PG_VERSION ?? "16.1";
  if (args[0] === "--version" || args[0] === "-V") {
    io.write(lines([`postgres (PostgreSQL) ${version}`]));
    return;
  }
  const log = (text: string) => say(io.err, `${stamp.postgres()} [${session.pid}] LOG:  ${text}`);
  takes(session, 27);
  log(`starting PostgreSQL ${version} on x86_64-pc-linux-gnu, compiled by gcc, 64-bit`);
  log('listening on IPv4 address "0.0.0.0", port 5432');
  log('listening on Unix socket "/var/run/postgresql/.s.PGSQL.5432"');
  log("database system is ready to accept connections");
  return yield* serve(session, 5432, { answer: () => null }, () => {
    log("received fast shutdown request");
    log("database system is shut down");
  });
});

/** What the postgres image does before the server starts. */
const preparePostgres = (session: ContainerSession, io: ProcessIO): boolean => {
  const env = session.envVars;
  const dir = env.PGDATA ?? "/var/lib/postgresql/data";
  if (!isEmpty(session, dir)) {
    say(io.out, "\nPostgreSQL Database directory appears to contain a database; Skipping initialization\n");
    return true;
  }
  if (!env.POSTGRES_PASSWORD && env.POSTGRES_HOST_AUTH_METHOD !== "trust") {
    say(io.err, POSTGRES_NEEDS);
    return false;
  }
  session.createDirectory(dir, true);
  createDatabase(session, dir, "postgres", { PG_VERSION: `${env.PG_MAJOR ?? 16}\n`, "base/": "", "global/": "", "pg_wal/": "", "postgresql.conf": "listen_addresses = '*'\n", "pg_hba.conf": "host all all all scram-sha-256\n" });
  say(io.out, `The files belonging to this database system will be owned by user "postgres".
This user must also own the server process.

fixing permissions on existing directory ${dir} ... ok
creating subdirectories ... ok
performing post-bootstrap initialization ... ok
syncing data to disk ... ok
${env.POSTGRES_DB ? "CREATE DATABASE\n" : ""}
PostgreSQL init process complete; ready for start up.
`);
  return true;
};

const mysqld = (name: "mysqld" | "mariadbd") =>
  program(name, "MySQL database server", function* (_args, session, io) {
    const version = (session.envVars.MYSQL_VERSION ?? session.envVars.MARIADB_VERSION ?? "8.2.0").replace(/^1:|[-+].*$/g, "");
    takes(session, name === "mysqld" ? 365 : 96);
    const log = (text: string) => say(io.err, `${new Date().toISOString()} 0 [System] [Server] ${text}`);
    log(`/usr/sbin/${name} (${name} ${version}) starting as process ${session.pid}`);
    log("InnoDB initialization has ended.");
    log(`/usr/sbin/${name}: ready for connections. Version: '${version}'  socket: '/var/run/mysqld/mysqld.sock'  port: 3306`);
    return yield* serve(session, 3306, { answer: () => null }, () => log(`${name}: Shutdown complete (${name} ${version})`));
  });

const prepareMysql = (session: ContainerSession, io: ProcessIO, product: string): boolean => {
  const env = session.envVars;
  const entry = (level: string, text: string) => say(level === "ERROR" ? io.err : io.out, `${new Date().toISOString().slice(0, 19).replace("T", " ")}+00:00 [${level}] [Entrypoint]: ${text}`);
  if (!isEmpty(session, "/var/lib/mysql")) return true;
  const prefix = product === "MariaDB" ? "MARIADB" : "MYSQL";
  const set = ["ROOT_PASSWORD", "ALLOW_EMPTY_PASSWORD", "RANDOM_ROOT_PASSWORD"].some((n) => env[`MYSQL_${n}`] || env[`${prefix}_${n}`]);
  if (!set) {
    entry("ERROR", `Database is uninitialized and password option is not specified\n    You need to specify one of the following as an environment variable:\n    - ${prefix}_ROOT_PASSWORD\n    - ${prefix}_ALLOW_EMPTY_PASSWORD\n    - ${prefix}_RANDOM_ROOT_PASSWORD`);
    return false;
  }
  entry("Note", `Initializing database files`);
  createDatabase(session, "/var/lib/mysql", "mysql", { ibdata1: "", "mysql/": "", ...(env.MYSQL_DATABASE ? { [`${env.MYSQL_DATABASE}/`]: "" } : {}) });
  if (env.MYSQL_DATABASE) entry("Note", `Creating database ${env.MYSQL_DATABASE}`);
  entry("Note", `${product} init process done. Ready for start up.`);
  return true;
};

const noSql = (name: string, port: number) =>
  program(name, "Database client", function* (args, session, io) {
    const host = parseFlags(args, { value: "hUdpcPu", longValue: ["host", "username", "dbname", "command", "user", "port"] }).get("h", "host");
    const server = host ? session.reach(host, port) : session.machine.servers.has(port);
    if (!server) {
      io.write([err(name === "psql" ? `psql: error: connection to server ${host ? `at "${host}", port ${port}` : `on socket "/var/run/postgresql/.s.PGSQL.${port}"`} failed: ${host ? "Connection refused" : "No such file or directory"}\n\tIs the server running ${host ? "on that host and accepting TCP/IP connections?" : "locally and accepting connections on that socket?"}` : `ERROR 2002 (HY000): Can't connect to ${host ? `server on '${host}'` : "local MySQL server through socket '/var/run/mysqld/mysqld.sock'"} (2)`)]);
      return name === "psql" ? 2 : 1;
    }
    io.write([note(`(${name} reaches the server, but this playground has no SQL engine: there is nothing to query)`)]);
  });

const pgIsReady = program("pg_isready", "Check whether PostgreSQL accepts connections", function* (args, session, io) {
  const host = parseFlags(args, { value: "hpUd" }).get("h");
  const up = host ? session.reach(host, 5432) : session.machine.servers.has(5432);
  io.write(lines([`${host ?? "/var/run/postgresql"}:5432 - ${up ? "accepting connections" : "no response"}`]));
  return up ? 0 : 2;
});

// ---- redis ------------------------------------------------------------------------

const DUMP = "/data/dump.rdb";
type Store = Record<string, string>;
const REDIS_MAGIC = "REDIS0011";
const readStore = (session: ContainerSession): Store => {
  const text = session.vfs.getItem(DUMP)?.content ?? "";
  return text.startsWith(REDIS_MAGIC) ? JSON.parse(text.slice(REDIS_MAGIC.length)) : {};
};
const writeStore = (session: ContainerSession, store: Store) => {
  session.vfs.mkdir("/data", true);
  session.vfs.put(DUMP, newFile("", REDIS_MAGIC + JSON.stringify(store), "redis", "-rw-------"));
};

/** Answer one redis command. The data is in a file, so it lives as long as /data does. */
const redisCommand = (session: ContainerSession, [name = "", ...args]: string[]): string => {
  const store = readStore(session);
  const wrong = `(error) ERR wrong number of arguments for '${name.toLowerCase()}' command`;
  const change = (key: string, by: number) => {
    const n = Number(store[key] ?? 0) + by;
    if (!Number.isInteger(n)) return "(error) ERR value is not an integer or out of range";
    writeStore(session, { ...store, [key]: String(n) });
    return `(integer) ${n}`;
  };
  switch (name.toUpperCase()) {
    case "PING":
      return args[0] ? `"${args[0]}"` : "PONG";
    case "SET":
      if (args.length < 2) return wrong;
      writeStore(session, { ...store, [args[0]]: args[1] });
      return "OK";
    case "GET":
      if (args.length !== 1) return wrong;
      return Object.hasOwn(store, args[0]) ? `"${store[args[0]]}"` : "(nil)";
    case "DEL": {
      const gone = args.filter((k) => Object.hasOwn(store, k));
      writeStore(session, Object.fromEntries(Object.entries(store).filter(([k]) => !gone.includes(k))));
      return `(integer) ${gone.length}`;
    }
    case "EXISTS":
      return `(integer) ${args.filter((k) => Object.hasOwn(store, k)).length}`;
    case "INCR":
      return args.length === 1 ? change(args[0], 1) : wrong;
    case "DECR":
      return args.length === 1 ? change(args[0], -1) : wrong;
    case "KEYS": {
      const keys = Object.keys(store);
      return keys.length ? keys.map((k, i) => `${i + 1}) "${k}"`).join("\n") : "(empty array)";
    }
    case "DBSIZE":
      return `(integer) ${Object.keys(store).length}`;
    case "FLUSHALL":
      writeStore(session, {});
      return "OK";
    default:
      return `(error) ERR unknown command '${name}', with args beginning with: ${args.map((a) => `'${a}' `).join("")}`;
  }
};

const redisServer = program("redis-server", "Redis key-value store", function* (args, session, io) {
  const version = session.envVars.REDIS_VERSION ?? "7.2.3";
  if (args[0] === "--version" || args[0] === "-v") {
    io.write(lines([`Redis server v=${version} sha=00000000:0 malloc=jemalloc-5.3.0 bits=64`]));
    return;
  }
  const log = (mark: string, text: string) => say(io.out, `${session.pid}:M ${stamp.redis()} ${mark} ${text}`);
  const keys = Object.keys(readStore(session)).length;
  takes(session, 7);
  log("*", "oO0OoO0OoO0Oo Redis is starting oO0OoO0OoO0Oo");
  log("*", `Redis version=${version}, bits=64, commit=00000000, modified=0, pid=${session.pid}, just started`);
  log("*", "Running mode=standalone, port=6379.");
  if (keys > 0) log("*", `DB loaded from disk: 0.000 seconds, ${keys} keys`);
  log("*", "Ready to accept connections tcp");
  return yield* serve(session, 6379, { answer: () => null }, () => log("#", "Redis is now ready to exit, bye bye..."));
});

const redisCli = program("redis-cli", "Talk to a redis server", function* (args, session, io) {
  const f = parseFlags(args, { value: "hpan" });
  const host = f.get("h");
  const target = host ? session.reach(host, 6379) : session.machine.servers.has(6379) ? session : null;
  if (!target) {
    io.write([err(`Could not connect to Redis at ${host ?? "127.0.0.1"}:6379: ${host && !session.lookup(host) ? "Name or service not known" : "Connection refused"}`)]);
    return 1;
  }
  if (f.operands.length > 0) {
    io.write(lines([redisCommand(target, f.operands)]));
    return;
  }
  for (;;) {
    const line = io.in ? io.in.line() : yield { ask: { prompt: `${host ?? "127.0.0.1"}:6379> ` } };
    if (line === null || line === undefined || /^\s*(exit|quit)\s*$/i.test(line)) return 0;
    const words = line.match(/"[^"]*"|'[^']*'|\S+/g)?.map((w) => w.replace(/^(["'])(.*)\1$/, "$2")) ?? [];
    if (words.length > 0) io.write(lines([redisCommand(target, words)]));
  }
});

// ---- stress -------------------------------------------------------------------------

/** What people use to see what --memory and --cpus do. */
const stress = program("stress", "Keep the processor and the memory busy", function* (args, session, io) {
  const f = parseFlags(args, { bool: "vq", value: "citmd", long: ["verbose", "quiet"], longValue: ["cpu", "io", "vm", "vm-bytes", "vm-hang", "vm-keep", "timeout", "hdd"] });
  const n = (...names: string[]) => Number(f.get(...names) ?? 0);
  const [cpu, vm] = [n("c", "cpu"), n("m", "vm")];
  if (args.length === 0) {
    io.write(lines(["`stress' imposes certain types of compute stress on your system\n\nUsage: stress [OPTION [ARG]] ...\n -c, --cpu N        spawn N workers spinning on sqrt()\n -m, --vm N         spawn N workers spinning on malloc()/free()\n     --vm-bytes B   malloc B bytes per vm worker (default is 256MB)\n -t, --timeout N    timeout after N seconds\n\nExample: stress --cpu 8 --io 4 --vm 2 --vm-bytes 128M --timeout 10s"]));
    return;
  }
  say(io.out, `stress: info: [${session.pid}] dispatching hogs: ${cpu} cpu, ${n("i", "io")} io, ${vm} vm, ${n("d", "hdd")} hdd`);
  takes(session, 1 + (vm * (parseBytes(f.get("vm-bytes") ?? "256m") ?? 0)) / 1024 ** 2);
  session.process.busy = cpu + vm;
  const seconds = parseFloat(f.get("t", "timeout") ?? "") || undefined;
  yield { wait: seconds === undefined ? FOREVER : seconds * 1000 };
  say(io.out, `stress: info: [${session.pid}] successful run completed in ${seconds}s`);
});

// ---- The rest -----------------------------------------------------------------------

const httpd = program("httpd-foreground", "Apache web server", function* (_args, session, io) {
  const version = session.envVars.HTTPD_VERSION ?? "2.4.58";
  const log = (text: string) => say(io.err, `[${new Date().toUTCString().replace(/,| GMT/g, "")}] ${text}`);
  log(`[mpm_event:notice] [pid ${session.pid}:tid 1] AH00489: Apache/${version} (Unix) configured -- resuming normal operations`);
  log(`[core:notice] [pid ${session.pid}:tid 1] AH00094: Command line: 'httpd -D FOREGROUND'`);
  const answer = {
    answer: ({ path, method, from }: { path: string; method: string; from: string }) => {
      const file = session.getFile(`/usr/local/apache2/htdocs${path === "/" ? "/index.html" : path.split("?")[0]}`);
      const res = file?.type === "file" ? reply(200, "text/html", file.content ?? "") : reply(404, "text/html", "<html><head>\n<title>404 Not Found</title>\n</head><body>\n<h1>Not Found</h1>\n<p>The requested URL was not found on this server.</p>\n</body></html>\n");
      say(io.out, `${from} - - [${stamp.access()}] "${method} ${path} HTTP/1.1" ${res.status} ${res.body.length}`);
      return res;
    },
  };
  return yield* serve(session, 80, answer, () => log("[mpm_event:notice] AH00492: caught SIGWINCH, shutting down gracefully"));
});

/** The script most images start with: it prepares things, then runs the command. */
const entrypoint = program("docker-entrypoint.sh", "Prepare the container and run its command", function* (args, session, io) {
  let command = args;
  switch (args[0]) {
    case "nginx":
      say(io.out, NGINX_SETUP);
      break;
    case "postgres":
      if (!preparePostgres(session, io)) return 1;
      break;
    case "mysqld":
    case "mariadbd":
      if (!prepareMysql(session, io, args[0] === "mysqld" ? "MySQL" : "MariaDB")) return 1;
      break;
    case undefined:
      return 0;
    default:
      // `docker run node app.js` means `node app.js`.
      if (session.findBinary("node") && (args[0].startsWith("-") || !session.isProgram(args[0]))) command = ["node", ...args];
  }
  if (!session.isProgram(command[0])) {
    say(io.err, `/usr/local/bin/docker-entrypoint.sh: line 11: exec: ${command[0]}: not found`);
    return 127;
  }
  return yield* io.interpreter.call(command, io, { functions: false });
});

const hello = program("hello", "Say that Docker works", function* (_args, _session, io) {
  say(io.out, HELLO.replace(/\n$/, ""));
});

/** A server this playground only knows by name. */
export const generic = (name: string): Command =>
  program(name, "Server", function* (_args, session, io) {
    say(io.out, `Starting ${name}...\n${name} is ready`);
    const [port] = session.ports;
    return yield* serve(session, port ?? 80, { answer: () => reply(200, "text/plain", `${name} (simulated)\n`) }, () => say(io.out, `${name} is shutting down`));
  });

export const programs: Record<string, Command> = {
  ...packageManagers,
  ...apps,
  nginx,
  postgres,
  psql: noSql("psql", 5432),
  pg_isready: pgIsReady,
  mysqld: mysqld("mysqld"),
  mariadbd: mysqld("mariadbd"),
  mysql: noSql("mysql", 3306),
  "redis-server": redisServer,
  "redis-cli": redisCli,
  "httpd-foreground": httpd,
  "docker-entrypoint.sh": entrypoint,
  hello,
  stress,
};
