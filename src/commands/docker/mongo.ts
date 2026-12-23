/** The mongo image: mongod, and mongosh. */
import type { ContainerSession } from "@/lib/ContainerSession";
import type { ProcessIO, Running } from "@/lib/process";
import type { Command } from "@/types/types";
import { err, lines, note, out, parseFlags } from "@/commands/linux/util";
import { giveTo, isTerminal, keepJson, program, readJson } from "./databases";
import { Answer, Collections, Doc, isOpen, Json, MongoError, namesOf, NotHere, onCollection, onCursor, pack, readScript, show, Step, unpack } from "./mongoShell";
import { say, serve, takes } from "./serve";

const PORT = 27017;
const DATA = "/data/db";
const MARK = "WiredTiger";

interface Kept {
  databases: Record<string, unknown>;
  users: Record<string, string>;
}
const load = (session: ContainerSession): Kept => readJson<Kept>(session, `${DATA}/collection-0.wt`, MARK) ?? { databases: {}, users: {} };
const save = (session: ContainerSession, kept: Kept) => keepJson(session, `${DATA}/collection-0.wt`, MARK, kept, "mongodb");

// ---- The server ----------------------------------------------------------------------------

/** Servers that ask who you are. */
const guarded = new WeakSet<ContainerSession>();

const logger = (session: ContainerSession, io: ProcessIO) => (id: number, component: string, msg: string, attr?: object, ctx = "initandlisten") =>
  say(io.out, `{"t":{"$date":"${new Date().toISOString().replace("Z", "+00:00")}"},"s":"I",  "c":"${component}",${" ".repeat(Math.max(1, 10 - component.length))}"id":${id},${" ".repeat(Math.max(1, 9 - String(id).length))}"ctx":"${ctx}","msg":"${msg}"${attr ? `,"attr":${JSON.stringify(attr)}` : ""}}`);

const mongod = program("mongod", "MongoDB server", function* (args, session, io) {
  const version = session.envVars.MONGO_VERSION ?? "7.0.4";
  if (args.includes("--version")) {
    io.write(lines([`db version v${version}\nBuild Info: {\n    "version": "${version}",\n    "openSSLVersion": "OpenSSL 3.0.2 15 Mar 2022",\n    "modules": [],\n    "allocator": "tcmalloc"\n}`]));
    return 0;
  }
  const f = parseFlags(args, { bool: "v", long: ["auth", "bind_ip_all", "quiet", "noauth"], longValue: ["port", "bind_ip", "dbpath", "replSet", "config", "logpath", "wiredTigerCacheSizeGB"], value: "f" });
  if (f.unknown) {
    say(io.err, `Error parsing command line: unrecognised option '${f.unknown}'\ntry 'mongod --help' for more information`);
    return 2;
  }
  const port = Number(f.get("port") ?? PORT);
  const log = logger(session, io);
  takes(session, 168);
  log(4915701, "NETWORK", "Initialized wire specification", { spec: { isInternalClient: true } }, "main");
  log(4615611, "CONTROL", "MongoDB starting", { pid: session.pid, port, dbPath: DATA, architecture: "64-bit", host: session.envVars.HOSTNAME });
  log(23403, "CONTROL", "Build Info", { buildInfo: { version, modules: [], allocator: "tcmalloc", environment: { distmod: "ubuntu2204", distarch: "x86_64" } } });
  log(22315, "STORAGE", "Opening WiredTiger", { config: "create,cache_size=3347M" });
  log(4795906, "STORAGE", "WiredTiger opened", { durationMillis: 412 });
  if (!f.has("auth")) log(22120, "CONTROL", "Access control is not enabled for the database. Read and write access to data and configuration is unrestricted", undefined);
  log(23015, "NETWORK", "Listening on", { address: "0.0.0.0" }, "listener");
  log(23016, "NETWORK", "Waiting for connections", { port, ssl: "off" }, "listener");
  if (f.has("auth")) guarded.add(session);
  return yield* serve(session, port, { answer: () => null }, () => {
    log(23377, "CONTROL", "Received signal", { signal: 15, error: "Terminated" }, "SignalHandler");
    log(20565, "CONTROL", "Now exiting", undefined, "SignalHandler");
    log(23138, "CONTROL", "Shutting down", { exitCode: 0 }, "SignalHandler");
  });
});

const NEEDS_BOTH = `error: missing 'MONGO_INITDB_ROOT_USERNAME' or 'MONGO_INITDB_ROOT_PASSWORD'
       both must be specified for a user to be created`;

/** What the image does before the server starts. Returns the command to run, or null when something is missing. */
export const prepareMongo = (session: ContainerSession, io: ProcessIO, command: string[]): string[] | null => {
  const { MONGO_INITDB_ROOT_USERNAME: user, MONGO_INITDB_ROOT_PASSWORD: password } = session.envVars;
  if (!user !== !password) {
    say(io.err, NEEDS_BOTH);
    return null;
  }
  if (!session.vfs.exists(`${DATA}/collection-0.wt`)) {
    save(session, { databases: {}, users: user ? { [user]: password } : {} });
    for (const f of ["WiredTiger", "mongod.lock"]) session.vfs.writeFile(`${DATA}/${f}`, "");
    giveTo(session, DATA, "mongodb");
    if (user) say(io.out, "about to fork child process, waiting until server is ready for connections.\nchild process started successfully, parent exiting\nadmin> " + show({ ok: 1 }) + "\n\nMongoDB init process complete; ready for start up.\n");
    const scripts = session.vfs.list("/docker-entrypoint-initdb.d").filter((f) => /\.js$/.test(f.name));
    for (const { name, content = "" } of scripts) {
      say(io.out, `/usr/local/bin/docker-entrypoint.sh: running /docker-entrypoint-initdb.d/${name}`);
      const shell = new Shell(session, session.envVars.MONGO_INITDB_DATABASE ?? "test", true);
      const r = shell.run(content);
      for (const l of r.text) say(io.out, l);
      if (r.error) {
        say(io.err, r.error);
        return null;
      }
    }
  }
  return user && !command.includes("--auth") ? [...command, "--auth"] : command;
};

// ---- The shell --------------------------------------------------------------------------------

const HERE = "insertOne, insertMany, find, findOne, updateOne, updateMany, replaceOne, deleteOne, deleteMany, countDocuments, distinct, createIndex, getIndexes, a simple aggregate, sort, limit and skip";

/** One client of a server. */
export class Shell {
  private more: Doc[] = [];

  constructor(
    private readonly server: ContainerSession,
    public database: string,
    private readonly welcome: boolean
  ) {}

  private collections(): Collections {
    return (unpack(load(this.server).databases[this.database]) ?? {}) as Collections;
  }
  private keep(all: Collections) {
    const kept = load(this.server);
    if (Object.keys(all).length === 0) delete kept.databases[this.database];
    else kept.databases[this.database] = pack(all);
    save(this.server, kept);
  }
  private authorize(command: string) {
    if (!this.welcome) throw new MongoError("MongoServerError", `command ${command} requires authentication`);
  }

  /** Every statement of a text, with what each shows. It stops at the first mistake. */
  run(text: string): { text: string[]; error?: string; missing?: string } {
    const said: string[] = [];
    try {
      const word = text.trim().replace(/;$/, "").split(/\s+/);
      const special = this.special(word);
      if (special !== null) return { text: special ? [special] : [] };
      for (const chain of readScript(text)) {
        const shown = this.chain(chain);
        if (shown !== "") said.push(shown);
      }
      return { text: said };
    } catch (e) {
      if (e instanceof NotHere) return { text: said, missing: e.message };
      if (!(e instanceof MongoError)) throw e;
      return { text: said, error: `${e.kind}: ${e.message.replaceAll("{db}", this.database)}` };
    }
  }

  /** show dbs, use shop, it: not JavaScript. null when it is none of them. */
  private special([word, what = ""]: string[]): string | null {
    if (word === "use") {
      if (!what) throw new MongoError("MongoshInvalidInputError", "[COMMON-10001] Missing required argument at position 0");
      const same = what === this.database;
      this.database = what;
      return `${same ? "already on" : "switched to"} db ${what}`;
    }
    if (word === "it") return this.more.length > 0 ? this.page(this.more) : "no cursor";
    if (word !== "show") return null;
    if (["dbs", "databases"].includes(what)) {
      this.authorize("listDatabases");
      const own = load(this.server).databases;
      const sizes: [string, string][] = [...Object.keys(own).map((n): [string, string] => [n, "40.00 KiB"]), ["admin", "40.00 KiB"], ["config", "12.00 KiB"], ["local", "40.00 KiB"]];
      const width = Math.max(...sizes.map(([n]) => n.length));
      return sizes.filter(([n], i) => sizes.findIndex(([m]) => m === n) === i).sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, size]) => `${n.padEnd(width)}  ${size}`).join("\n");
    }
    if (["collections", "tables"].includes(what)) {
      this.authorize("listCollections");
      return namesOf(this.collections()).join("\n");
    }
    if (what === "users") return show(Object.keys(load(this.server).users).map((user) => ({ _id: `admin.${user}`, user, db: "admin", roles: [{ role: "root", db: "admin" }] })));
    throw new MongoError("MongoshInvalidInputError", `[COMMON-10001] '${what}' is not a valid argument for "show".`);
  }

  private page(docs: Doc[]): string {
    this.more = docs.slice(20);
    return docs.length === 0 ? "" : `${show(docs.slice(0, 20))}${this.more.length > 0 ? '\nType "it" for more' : ""}`;
  }

  private shown(a: Answer): string {
    return "cursor" in a ? this.page(a.cursor) : typeof a.value === "string" ? a.value : a.value === undefined ? "" : show(a.value);
  }

  private chain([first, ...rest]: Step[]): string {
    if (first.name === "print" || first.name === "printjson") return first.args?.map((a) => (typeof a === "string" ? a : show(a))).join(" ") ?? "";
    if (first.name === "help") return "\n  Shell Help:\n\n    use            Set current database\n    show dbs       Print a list of all available databases\n    show collections   Print a list of all collections for current database\n    it             Result of the last line evaluated; use to further iterate\n    exit           Quit the MongoDB shell with exit/exit()/.exit\n\n  For more information on usage: https://docs.mongodb.com/manual/reference/method";
    if (first.name === "db =") {
      const [to] = rest;
      if (to?.name !== "getSiblingDB" || !to.args) throw new NotHere();
      this.database = String(to.args[0]);
      return "";
    }
    if (first.name === "rs" || first.name === "sh") throw new NotHere("replica sets and shards");
    if (first.name !== "db") throw new MongoError("ReferenceError", `${first.name} is not defined`);
    if (rest.length === 0) return this.database;
    let [step] = rest;
    let after = rest.slice(1);
    if (step.args && step.name !== "getCollection") {
      if (step.name === "getSiblingDB") {
        const before = this.database;
        this.database = String(step.args[0]);
        try {
          return this.chain([first, ...after]);
        } finally {
          this.database = before;
        }
      }
      return this.shown(this.inside({ value: this.onDatabase(step) }, after));
    }
    // db.users, db.getCollection("users"), db.system.users
    let name = step.args ? String(step.args[0]) : step.name;
    while (after[0] && !after[0].args) name += `.${after.shift()!.name}`;
    if (after.length === 0) return `${this.database}.${name}`;
    [step, ...after] = after;
    this.authorize({ insertOne: "insert", insertMany: "insert", updateOne: "update", updateMany: "update", deleteOne: "delete", deleteMany: "delete", countDocuments: "aggregate", createIndex: "createIndexes", getIndexes: "listIndexes", dropIndex: "dropIndexes" }[step.name] ?? "find");
    const all = this.collections();
    const before = JSON.stringify(pack(all));
    let answer = onCollection(all, name, step);
    while (after[0] && "cursor" in answer) answer = onCursor(answer.cursor, after.shift()!);
    answer = this.inside(answer, after);
    if (JSON.stringify(pack(all)) !== before) this.keep(all);
    return this.shown(answer);
  }

  /** The field of what was answered: .ok, .length */
  private inside(answer: Answer, path: Step[]): Answer {
    if (path.length === 0 || !("value" in answer)) return answer;
    let value = answer.value;
    for (const { name, args } of path) {
      if (args) throw new NotHere(`${name}()`);
      if (value === null || value === undefined) throw new MongoError("TypeError", `Cannot read properties of ${value} (reading '${name}')`);
      value = Array.isArray(value) && name === "length" ? value.length : typeof value === "object" && Object.hasOwn(value, name) ? (value as Doc)[name] : undefined;
    }
    return { value };
  }

  private onDatabase({ name, args = [] }: Step): Json {
    const all = this.collections();
    switch (name) {
      case "adminCommand":
      case "runCommand": {
        const [command] = args;
        const word = typeof command === "string" ? command : Object.keys((command as Doc) ?? {})[0];
        if (["ping", "hello", "isMaster"].includes(word)) return { ok: 1 };
        throw new NotHere(`${name}(${word})`);
      }
      case "getName":
        return this.database;
      case "version":
        return this.server.envVars.MONGO_VERSION ?? "7.0.4";
      case "getCollectionNames":
        this.authorize("listCollections");
        return namesOf(all);
      case "createCollection":
        this.authorize("create");
        if (Object.hasOwn(all, String(args[0]))) throw new MongoError("MongoServerError", `Collection ${this.database}.${args[0]} already exists.`);
        this.keep({ ...all, [String(args[0])]: [] });
        return { ok: 1 };
      case "dropDatabase":
        this.authorize("dropDatabase");
        this.keep({});
        return { ok: 1, dropped: this.database };
      case "createUser": {
        this.authorize("createUser");
        const { user, pwd } = (args[0] ?? {}) as Doc;
        const kept = load(this.server);
        if (Object.hasOwn(kept.users, String(user))) throw new MongoError("MongoServerError", `User "${user}@${this.database}" already exists`);
        save(this.server, { ...kept, users: { ...kept.users, [String(user)]: String(pwd) } });
        return { ok: 1 };
      }
      default:
        if (/^(stats|serverStatus|currentOp|killOp|getUsers|dropUser|auth|getProfilingStatus|hostInfo|aggregate|watch|getUser|updateUser|grantRolesToUser)$/.test(name)) throw new NotHere(`${name}()`);
        throw new MongoError("TypeError", `db.${name} is not a function`);
    }
  }
}

const mongosh = (name: "mongosh" | "mongo") =>
  program(name, "MongoDB shell", function* (args, session, io): Running<number> {
    const version = "2.1.1";
    const f = parseFlags(args, { bool: "", value: "up", long: ["quiet", "norc", "version", "help", "nodb"], longValue: ["username", "password", "host", "port", "eval", "authenticationDatabase", "file", "json"] });
    if (f.has("version")) {
      io.write([out(name === "mongo" ? `MongoDB shell version v${session.envVars.MONGO_VERSION}` : version)]);
      return 0;
    }
    if (f.unknown) {
      io.write([err(`Error parsing command line: unrecognized option: ${f.unknown}`)]);
      return 1;
    }
    if (name === "mongo") io.write([note("(the old shell of MongoDB: here it answers as mongosh does)")]);
    const [target = "", ...files] = f.operands;
    const uri = target.match(/^mongodb:\/\/(?:([^:@/]+):([^@]*)@)?([^:/?]+)(?::(\d+))?(?:\/([^?]*))?/);
    const plain = !uri && target && !target.endsWith(".js") ? target.match(/^(?:([^:/]+)(?::(\d+))?\/)?([\w-]+)$/) : null;
    if (!uri && target.endsWith(".js")) files.unshift(target);
    const host = uri?.[3] ?? plain?.[1] ?? f.get("host") ?? "127.0.0.1";
    const port = Number(uri?.[4] ?? plain?.[2] ?? f.get("port") ?? PORT);
    const user = uri?.[1] ?? f.get("u", "username");
    let password = uri?.[2] ?? f.get("p", "password");
    if (user && !password && isTerminal(session, io)) password = (yield { ask: { prompt: "Enter password: ", secret: true } }) ?? "";
    const server = session.reach(host, port);
    if (!server) {
      const known = host === "127.0.0.1" || session.lookup(host);
      io.write([err(`MongoNetworkError: ${known ? `connect ECONNREFUSED ${host === "127.0.0.1" ? host : session.lookup(host)!.ip}:${port}` : `getaddrinfo ENOTFOUND ${host}`}`)]);
      return 1;
    }
    const { users } = load(server);
    const known = !!user && Object.hasOwn(users, user) && users[user] === decodeURIComponent(password ?? "");
    if (user && !known) {
      io.write([err("MongoServerError: Authentication failed.")]);
      return 1;
    }
    const shell = new Shell(server, uri?.[5] || plain?.[3] || "test", !guarded.has(server) || known);
    /** Whether it went well. */
    const run = (text: string): boolean => {
      const r = shell.run(text);
      io.write(r.text.map((t) => out(t)));
      if (r.error) io.write([err(r.error)]);
      if (r.missing !== undefined) io.write([note(`(mongosh runs JavaScript, and this playground does not${r.missing ? `, nor does it have ${r.missing}` : ""}. It knows ${HERE})`)]);
      return !r.error && r.missing === undefined;
    };
    const given = [...f.all("eval"), ...[...f.all("file"), ...files].map((p) => session.getFile(p)?.content ?? "")];
    if (given.length > 0) return given.every(run) ? 0 : 1;
    if (io.in || !isTerminal(session, io)) return run(io.in?.rest() ?? "") ? 0 : 1;

    if (!f.has("quiet")) io.write([out(`Current Mongosh Log ID:\t${"65a0b1c2d3e4f5a6b7c8d9e0"}\nConnecting to:\t\tmongodb://${user ? "<credentials>@" : ""}${host}:${port}/?directConnection=true&serverSelectionTimeoutMS=2000&appName=mongosh+${version}\nUsing MongoDB:\t\t${server.envVars.MONGO_VERSION ?? "7.0.4"}\nUsing Mongosh:\t\t${version}\n\nFor mongosh info see: https://docs.mongodb.com/mongodb-shell/\n${guarded.has(server) ? "" : "\n------\n   The server generated these startup warnings when booting\n   Access control is not enabled for the database. Read and write access to data and configuration is unrestricted\n------\n"}`)]);
    let open = "";
    for (;;) {
      const line = yield { ask: { prompt: open ? "... " : `${shell.database}> ` } };
      if (line === null || line === undefined || (!open && /^\s*(exit|quit|\.exit)(\(\))?\s*;?\s*$/.test(line))) return 0;
      open = open ? `${open}\n${line}` : line;
      if (isOpen(open)) continue;
      const text = open;
      open = "";
      if (text.trim()) run(text);
    }
  });

export const mongoPrograms: Record<string, Command> = { mongod, mongosh: mongosh("mongosh"), mongo: mongosh("mongo") };
