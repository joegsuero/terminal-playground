/** The redis image: redis-server and redis-cli. */
import type { ContainerSession } from "@/lib/ContainerSession";
import type { ProcessIO } from "@/lib/process";
import type { Command } from "@/types/types";
import { err, lines, note, out } from "@/commands/linux/util";
import { isTerminal, program } from "./databases";
import { Connection, countKeys, NotSimulated, Reply, Settings } from "./redisStore";
import { say, serve, stamp, takes } from "./serve";

const PORT = 6379;

/** What each server that runs was told. */
const running = new WeakMap<ContainerSession, Settings>();

// ---- The server --------------------------------------------------------------------------

/** `redis-server file.conf --requirepass secret`: the options win over the file. */
const readSettings = (args: string[], session: ContainerSession): { settings: Settings; file?: string } | { error: string } => {
  const settings: Settings = { password: "", appendonly: "no", maxmemory: "0", save: "3600 1 300 100 60 10000" };
  const file = args[0] && !args[0].startsWith("--") ? args[0] : undefined;
  const lines: string[][] = [];
  if (file) {
    const text = session.getFile(file)?.content;
    if (text === undefined) return { error: `Fatal error, can't open config file '${session.resolvePath(file)}': ${session.whyMissing(file)}` };
    lines.push(...text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => l.split(/\s+/)));
  }
  for (const a of args.slice(file ? 1 : 0)) {
    if (a.startsWith("--")) lines.push([a.slice(2)]);
    else lines[lines.length - 1]?.push(a);
  }
  const known = "requirepass appendonly maxmemory save port bind dir dbfilename databases loglevel logfile protected-mode maxmemory-policy appendfsync daemonize timeout tcp-keepalive user aclfile replicaof notify-keyspace-events maxclients io-threads tcp-backlog supervised pidfile".split(" ");
  for (const [name, ...value] of lines) {
    const text = value.join(" ").replace(/^"(.*)"$/, "$1");
    if (!known.includes(name.toLowerCase())) return { error: `\n*** FATAL CONFIG FILE ERROR (Redis ${session.envVars.REDIS_VERSION}) ***\nReading the configuration file, at line ${file ? lines.findIndex((l) => l[0] === name) + 1 : 2}\n>>> '${name} ${value.map((v) => `"${v}"`).join(" ")}'\nBad directive or wrong number of arguments` };
    if (name === "requirepass") settings.password = text;
    else if (name in settings) settings[name as keyof Settings] = text;
  }
  return { settings, file };
};

const redisServer = program("redis-server", "Redis key-value store", function* (args, session, io) {
  const version = session.envVars.REDIS_VERSION ?? "7.2.3";
  if (args[0] === "--version" || args[0] === "-v") {
    io.write(lines([`Redis server v=${version} sha=00000000:0 malloc=jemalloc-5.3.0 bits=64 build=7504b1fedf883f2`]));
    return;
  }
  const o = readSettings(args, session);
  if ("error" in o) {
    say(io.err, o.error);
    return 1;
  }
  const log = (mark: string, text: string, role = "M") => say(io.out, `${session.pid}:${role} ${stamp.redis()} ${mark} ${text}`);
  takes(session, 7);
  log("*", "oO0OoO0OoO0Oo Redis is starting oO0OoO0OoO0Oo", "C");
  log("*", `Redis version=${version}, bits=64, commit=00000000, modified=0, pid=${session.pid}, just started`, "C");
  if (args.length > 0) log("*", "Configuration loaded", "C");
  else log("#", "Warning: no config file specified, using the default config. In order to specify a config file use redis-server /path/to/redis.conf", "C");
  log("*", "monotonic clock: POSIX clock_gettime");
  log("*", `Running mode=standalone, port=${PORT}.`);
  log("*", "Server initialized");
  const keys = countKeys(session);
  if (keys > 0) {
    log("*", `Loading RDB produced by version ${version}`);
    log("*", `Done loading RDB, keys loaded: ${keys}, keys expired: 0.`);
    log("*", "DB loaded from disk: 0.000 seconds");
  }
  if (o.settings.appendonly === "yes" && !session.vfs.isDir("/data/appendonlydir")) {
    session.vfs.mkdir("/data/appendonlydir", true);
    session.vfs.writeFile("/data/appendonlydir/appendonly.aof.manifest", "file appendonly.aof.1.base.rdb seq 1 type b\nfile appendonly.aof.1.incr.aof seq 1 type i\n");
    log("*", "Creating AOF base file appendonly.aof.1.base.rdb on server start");
    log("*", "Creating AOF incr file appendonly.aof.1.incr.aof on server start");
  }
  log("*", "Ready to accept connections tcp");
  running.set(session, o.settings);
  session.process.command = `redis-server *:${PORT}`;
  return yield* serve(session, PORT, { answer: () => null }, () => {
    log("*", "User requested shutdown...");
    log("*", "Saving the final RDB snapshot before exiting.");
    log("*", "DB saved on disk");
    log("#", "Redis is now ready to exit, bye bye...");
  });
});

// ---- The client ----------------------------------------------------------------------------

const quoted = (s: string) => `"${s.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}"`;

/** For people: what kind of answer it is can be seen. */
const pretty = (r: Reply, pad = ""): string => {
  if (r === null) return "(nil)";
  if (typeof r === "string") return quoted(r);
  if (typeof r === "number") return `(integer) ${r}`;
  if (!Array.isArray(r)) return "status" in r ? r.status : `(error) ${r.error}`;
  if (r.length === 0) return "(empty array)";
  const width = String(r.length).length;
  return r.map((x, i) => `${i ? pad : ""}${String(i + 1).padStart(width)}) ${pretty(x, `${pad}${" ".repeat(width + 2)}`)}`).join("\n");
};
/** For programs: only the value. */
const raw = (r: Reply): string => {
  if (r === null) return "";
  if (typeof r === "object") return Array.isArray(r) ? r.map(raw).join("\n") : "status" in r ? r.status : `${r.error}\n`;
  return String(r);
};

const USAGE = `Usage: redis-cli [OPTIONS] [cmd [arg [arg ...]]]
  -h <hostname>      Server hostname (default: 127.0.0.1).
  -p <port>          Server port (default: 6379).
  -a <password>      Password to use when connecting to the server.
                     You can also use the REDISCLI_AUTH environment
                     variable to pass this password more safely
                     (if both are used, this argument takes precedence).
  -u <uri>           Server URI on format redis://user:password@host:port/dbnum
  -n <db>            Database number.
  -x                 Read last argument from STDIN.
  -e                 Return exit error code when command execution fails.
  --raw              Use raw formatting for replies (default when STDOUT is
                     not a tty).
  --no-raw           Force formatted output even when STDOUT is not a tty.
  --no-auth-warning  Don't show warning message when using password on command
                     line interface.
  --scan             List all keys using the SCAN command.
  --pattern <pat>    Keys pattern when using the --scan option (default: *).
  --version          Output version and exit.`;

interface Wanted {
  host: string;
  port: number;
  password?: string;
  /** The password was in the command, where others can see it. */
  shown: boolean;
  database: number;
  flags: Set<string>;
  pattern?: string;
  command: string[];
}

/** Options go before the command: what comes after it is its own, even with a dash. */
const readArgs = (args: string[], env: Record<string, string>): Wanted | { error: string } => {
  const w: Wanted = { host: "127.0.0.1", port: PORT, password: env.REDISCLI_AUTH, shown: false, database: 0, flags: new Set(), command: [] };
  const password = (text: string) => {
    w.password = text;
    w.shown = true;
  };
  const taking: Record<string, (v: string) => void> = {
    "-h": (v) => (w.host = v), "-p": (v) => (w.port = Number(v)), "-n": (v) => (w.database = Number(v)), "-a": password, "--pass": password, "--user": () => undefined, "--pattern": (v) => (w.pattern = v),
    "-u": (v) => {
      const m = v.match(/^redis:\/\/(?:[^:@]*:([^@]*)@)?([^:/]+)(?::(\d+))?(?:\/(\d+))?$/);
      if (!m) return;
      if (m[1]) password(m[1]);
      [w.host, w.port, w.database] = [m[2], Number(m[3] ?? PORT), Number(m[4] ?? 0)];
    },
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("-")) {
      w.command = args.slice(i);
      break;
    }
    if (Object.hasOwn(taking, a) && args[i + 1] !== undefined) taking[a](args[++i]);
    else if (["--raw", "--no-raw", "--no-auth-warning", "--scan", "--version", "-v", "--help", "-x", "-e", "-3", "-2"].includes(a)) w.flags.add(a);
    else return { error: `Unrecognized option or bad number of args for: '${a}'` };
  }
  return w;
};

const redisCli = program("redis-cli", "Talk to a redis server", function* (args, session, io: ProcessIO) {
  const w = readArgs(args, session.envVars);
  if ("error" in w) {
    io.write([err(w.error)]);
    return 1;
  }
  const has = (flag: string) => w.flags.has(flag);
  if (has("--version") || has("-v")) {
    io.write([out(`redis-cli ${session.envVars.REDIS_VERSION ?? "7.2.3"}`)]);
    return 0;
  }
  if (has("--help")) {
    io.write([out(USAGE)]);
    return 0;
  }
  if (w.shown && !has("--no-auth-warning")) io.write([{ ...err("Warning: Using a password with '-a' or '-u' option on the command line interface may not be safe."), info: true }]);
  const server = session.reach(w.host, w.port);
  if (!server) {
    const why = w.host === "127.0.0.1" || session.lookup(w.host) ? "Connection refused" : "Name or service not known";
    io.write([err(`Could not connect to Redis at ${w.host}:${w.port}: ${why}`)]);
    if (w.command.length > 0 || !isTerminal(session, io) || io.in) return 1;
  }
  const connection = server && new Connection(server, running.get(server) ?? { password: "", appendonly: "no", maxmemory: "0", save: "" });
  const nice = !has("--raw") && (has("--no-raw") || (isTerminal(session, io) && !io.in));
  if (connection && w.password !== undefined) {
    const r = connection.ask(["AUTH", w.password]);
    if (r !== null && typeof r === "object" && "error" in r) io.write([{ ...err(`AUTH failed: ${r.error}`), info: true }]);
  }
  if (connection && w.database) connection.ask(["SELECT", String(w.database)]);

  /** Whether the server did it. */
  const send = (command: string[]): boolean => {
    if (!connection) {
      io.write([err(`Could not connect to Redis at ${w.host}:${w.port}: Connection refused`)]);
      return false;
    }
    try {
      const r = connection.ask(command);
      // INFO is a text to read, whoever reads it.
      const text = nice && !/^info$/i.test(command[0]) ? pretty(r) : raw(r);
      io.write([out(text)]);
      return r === null || typeof r !== "object" || Array.isArray(r) || !("error" in r);
    } catch (e) {
      if (!(e instanceof NotSimulated)) throw e;
      io.write([note(`(${e.message} exists in redis, but this playground does not simulate it: strings, lists, sets, hashes, sorted sets, expiry and MULTI work)`)]);
      return false;
    }
  };

  if (has("--scan")) {
    const r = connection!.ask(["KEYS", w.pattern ?? "*"]);
    if (Array.isArray(r) && r.length) io.write([out(r.map((k) => (nice ? pretty(k) : raw(k))).join("\n"))]);
    return 0;
  }
  if (w.command.length > 0) {
    const fine = send(has("-x") ? [...w.command, io.in?.rest() ?? ""] : w.command);
    return fine || !has("-e") ? 0 : 1;
  }
  for (;;) {
    const at = `${connection ? `${w.host}:${w.port}${connection.database ? `[${connection.database}]` : ""}` : "not connected"}${connection?.queuing ? "(TX)" : ""}`;
    const line = io.in ? io.in.line() : yield { ask: { prompt: `${at}> ` } };
    if (line === null || line === undefined || /^\s*(exit|quit)\s*$/i.test(line)) return 0;
    const words = line.match(/"(?:\\.|[^"\\])*"|'[^']*'|[^\s"']+/g);
    if (!words) continue;
    if (/^\s*(help|\?)/i.test(line)) io.write([out(`redis-cli ${session.envVars.REDIS_VERSION ?? "7.2.3"}\nTo get help about Redis commands type:\n      "help @<group>" to get a list of commands in <group>\n      "help <command>" for help on <command>\n      "help <tab>" to get a list of possible help topics\n      "quit" to exit`), note("(the pages of help are at https://redis.io/commands)")]);
    else if ((line.match(/(?<!\\)"/g)?.length ?? 0) % 2) io.write([out("Invalid argument(s)")]);
    else send(words.map((x) => (x.startsWith('"') ? x.slice(1, -1).replace(/\\n/g, "\n").replace(/\\(.)/g, "$1") : x.replace(/^'(.*)'$/, "$1"))));
  }
});

export const redisPrograms: Record<string, Command> = { "redis-server": redisServer, "redis-cli": redisCli };
