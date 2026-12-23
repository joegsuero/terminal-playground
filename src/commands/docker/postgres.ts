/** The postgres image: its server, psql, pg_dump and pg_isready. */
import type { ContainerSession } from "@/lib/ContainerSession";
import type { ProcessIO, Running } from "@/lib/process";
import type { Command } from "@/types/types";
import { err, lines, note, out, parseFlags } from "@/commands/linux/util";
import { giveTo, isTerminal, keepJson, program, readJson, runInitScripts, statementPrompt } from "./databases";
import { say, serve, stamp, takes } from "./serve";
import { Column, Database, execute, Result, splitStatements, SqlError, Table, Value, written } from "./sql";

const PORT = 5432;
const MARK = "PGDMP";
const SOCKET = "/var/run/postgresql";

interface User {
  password?: string;
  superuser: boolean;
}

/** The data directory of a server. */
class Cluster {
  readonly dir: string;
  constructor(readonly session: ContainerSession) {
    this.dir = session.envVars.PGDATA ?? "/var/lib/postgresql/data";
  }
  get users(): Record<string, User> {
    return readJson(this.session, `${this.dir}/global/pg_authid`, MARK) ?? {};
  }
  set users(users: Record<string, User>) {
    keepJson(this.session, `${this.dir}/global/pg_authid`, MARK, users, "postgres");
  }
  get names(): string[] {
    return this.session.vfs.list(`${this.dir}/base`).map((f) => f.name).sort();
  }
  read(name: string): Database | null {
    return readJson(this.session, `${this.dir}/base/${name}`, MARK);
  }
  write(name: string, db: Database) {
    keepJson(this.session, `${this.dir}/base/${name}`, MARK, db, "postgres");
  }
  drop(name: string) {
    this.session.vfs.remove(`${this.dir}/base/${name}`);
  }
  get version(): string {
    return this.session.envVars.PG_VERSION ?? "16.1";
  }
  /** Anyone may enter from the network without a password. */
  get trusts(): boolean {
    return /^host\s+all\s+all\s+all\s+trust/m.test(this.session.vfs.getItem(`${this.dir}/pg_hba.conf`)?.content ?? "");
  }
}

// ---- The server ----------------------------------------------------------------------

const NEEDS = `Error: Database is uninitialized and superuser password is not specified.
       You must specify POSTGRES_PASSWORD to a non-empty value for the
       superuser. For example, "-e POSTGRES_PASSWORD=password" on "docker run".

       You may also use "POSTGRES_HOST_AUTH_METHOD=trust" to allow all
       connections without a password. This is *not* recommended.

       See PostgreSQL documentation about "trust":
       https://www.postgresql.org/docs/current/auth-trust.html`;

const starting = (log: (text: string) => void, version: string, where: boolean) => {
  log(`starting PostgreSQL ${version} (Debian ${version}-1.pgdg120+1) on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14) 12.2.0, 64-bit`);
  if (where) log('listening on IPv4 address "0.0.0.0", port 5432');
  if (where) log('listening on IPv6 address "::", port 5432');
  log(`listening on Unix socket "${SOCKET}/.s.PGSQL.5432"`);
  log("database system was shut down at " + stamp.postgres().slice(0, 19) + " UTC");
  log("database system is ready to accept connections");
};
const stopping = (log: (text: string) => void) => {
  for (const text of ["received fast shutdown request", "aborting any active transactions", "shutting down", "checkpoint starting: shutdown immediate", "database system is shut down"]) log(text);
};

const postgres = program("postgres", "PostgreSQL database server", function* (args, session, io) {
  const cluster = new Cluster(session);
  if (args[0] === "--version" || args[0] === "-V") {
    io.write(lines([`postgres (PostgreSQL) ${cluster.version}`]));
    return;
  }
  if (session.user.uid === 0) {
    io.write([err('"root" execution of the PostgreSQL server is not permitted.\nThe server must be started under an unprivileged user ID to prevent\npossible system security compromise.  See the documentation for\nmore information on how to properly start the server.')]);
    return 1;
  }
  const kept = session.vfs.getItem(`${cluster.dir}/PG_VERSION`)?.content?.trim();
  const log = (text: string, level = "LOG") => say(io.err, `${stamp.postgres()} [${session.pid}] ${level}:  ${text}`);
  // A newer server does not read the files of an older one.
  if (kept && kept !== cluster.version.split(".")[0]) {
    log("database files are incompatible with server", "FATAL");
    log(`The data directory was initialized by PostgreSQL version ${kept}, which is not compatible with this version ${cluster.version} (Debian ${cluster.version}-1.pgdg120+1).`, "DETAIL");
    return 1;
  }
  takes(session, 27);
  starting(log, cluster.version, true);
  return yield* serve(session, PORT, { answer: () => null }, () => stopping(log));
});

/** What the image does before the server starts. Returns its status: only after a 0 there is a server. */
export function* preparePostgres(session: ContainerSession, io: ProcessIO): Running<number> {
  const env = session.envVars;
  const cluster = new Cluster(session);
  const { dir } = cluster;
  if (session.vfs.list(dir).length > 0) {
    say(io.out, "\nPostgreSQL Database directory appears to contain a database; Skipping initialization\n");
    return 0;
  }
  const trust = env.POSTGRES_HOST_AUTH_METHOD === "trust";
  if (!env.POSTGRES_PASSWORD && !trust) {
    say(io.err, NEEDS);
    return 1;
  }
  const user = env.POSTGRES_USER || "postgres";
  const database = env.POSTGRES_DB || user;
  session.createDirectory(dir, true);
  const file = (name: string, text: string) => session.vfs.writeFile(`${dir}/${name}`, text);
  for (const d of ["base", "global", "pg_wal"]) session.vfs.mkdir(`${dir}/${d}`, true);
  file("PG_VERSION", `${cluster.version.split(".")[0]}\n`);
  file("postgresql.conf", "listen_addresses = '*'\nmax_connections = 100\nshared_buffers = 128MB\n");
  file("pg_hba.conf", `local all all trust\nhost all all 127.0.0.1/32 trust\nhost all all all ${trust ? "trust" : "scram-sha-256"}\n`);
  giveTo(session, dir, "postgres");
  cluster.users = { [user]: { password: env.POSTGRES_PASSWORD, superuser: true } };
  for (const name of new Set(["postgres", "template0", "template1", database])) cluster.write(name, {});
  say(io.out, `The files belonging to this database system will be owned by user "postgres".
This user must also own the server process.

The database cluster will be initialized with locale "en_US.utf8".
The default database encoding has accordingly been set to "UTF8".
The default text search configuration will be set to "english".

Data page checksums are disabled.

fixing permissions on existing directory ${dir} ... ok
creating subdirectories ... ok
selecting dynamic shared memory implementation ... posix
selecting default max_connections ... 100
selecting default shared_buffers ... 128MB
selecting default time zone ... Etc/UTC
creating configuration files ... ok
running bootstrap script ... ok
performing post-bootstrap initialization ... ok
syncing data to disk ... ok


Success. You can now start the database server using:

    pg_ctl -D ${dir} -l logfile start
`);
  const log = (text: string) => say(io.err, `${stamp.postgres()} [48] LOG:  ${text}`);
  io.out.write({ ...out("waiting for server to start...."), info: true });
  starting(log, cluster.version, false);
  say(io.out, ` done\nserver started${database === "postgres" ? "" : "\nCREATE DATABASE"}\n\n`);
  // Scripts may use psql, so for a moment there is a server.
  session.machine.servers.set(PORT, { local: true, answer: () => null });
  const psql = new Psql(cluster, user, database);
  psql.stop = true;
  const fine = yield* runInitScripts(session, io, (text) => say(io.out, `/usr/local/bin/docker-entrypoint.sh: ${text}`), (text, path) => {
    const r = psql.script(text, path);
    for (const l of r) (l.type === "error" && !l.info ? io.err : io.out).write({ ...l, info: true });
    return !psql.failed;
  });
  session.machine.servers.delete(PORT);
  // psql stops at the first mistake with a 3.
  if (!fine) return 3;
  io.out.write({ ...out("waiting for server to shut down...."), info: true });
  stopping(log);
  say(io.out, " done\nserver stopped\n\nPostgreSQL init process complete; ready for start up.\n");
  return 0;
}

// ---- How psql writes -----------------------------------------------------------------------

const TYPES: Record<string, string> = { INT: "integer", INTEGER: "integer", INT4: "integer", BIGINT: "bigint", INT8: "bigint", SMALLINT: "smallint", BOOL: "boolean", BOOLEAN: "boolean", VARCHAR: "character varying", CHAR: "character", DECIMAL: "numeric", NUMERIC: "numeric", TIMESTAMP: "timestamp without time zone", TIMESTAMPTZ: "timestamp with time zone", FLOAT: "double precision", REAL: "real" };
export const typeName = (type: string) => {
  const [, word, size = ""] = type.match(/^([^(]+)(\(.*\))?$/)!;
  return (TYPES[word] ?? word.toLowerCase()) + size;
};

const show = (v: Value) => (v === null ? "" : typeof v === "boolean" ? (v ? "t" : "f") : String(v));

const center = (text: string, width: number) => {
  const left = Math.floor((width - text.length) / 2);
  return `${" ".repeat(Math.max(0, left))}${text}${" ".repeat(Math.max(0, width - text.length - left))}`;
};

interface Look {
  tuples: boolean;
  aligned: boolean;
  separator: string;
  expanded: boolean;
  csv: boolean;
}

/** Rows as psql draws them. */
export const drawTable = (columns: string[], rows: Value[][], numeric: boolean[], look: Look, title?: string): string => {
  const cells = rows.map((r) => r.map(show));
  if (look.csv) return [...(look.tuples ? [] : [columns]), ...cells].map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n");
  if (look.expanded) {
    const width = Math.max(...columns.map((c) => c.length));
    if (rows.length === 0) return "(0 rows)\n";
    return cells.map((r, i) => `${look.tuples ? "" : `-[ RECORD ${i + 1} ]${"-".repeat(Math.max(0, width - 9))}\n`}${r.map((c, n) => `${columns[n].padEnd(width)} | ${c}`).join("\n")}`).join("\n") + "\n";
  }
  const foot = `(${rows.length} row${rows.length === 1 ? "" : "s"})`;
  if (!look.aligned) return [...(look.tuples ? [] : [columns]), ...cells].map((r) => r.join(look.separator)).concat(look.tuples ? [] : [foot]).join("\n");
  const widths = columns.map((c, i) => Math.max(look.tuples ? 0 : c.length, ...cells.map((r) => Math.max(...r[i].split("\n").map((l) => l.length)))));
  const body = cells.map((r) => r.map((c, i) => ` ${numeric[i] ? c.padStart(widths[i]) : i === r.length - 1 ? c : c.padEnd(widths[i])}`).join(" |"));
  if (look.tuples) return `${body.join("\n")}\n`;
  const total = widths.reduce((n, w) => n + w + 3, -1);
  return [...(title ? [center(title, total).trimEnd()] : []), columns.map((c, i) => ` ${center(c, widths[i])} `).join("|"), widths.map((w) => "-".repeat(w + 2)).join("+"), ...body, foot].join("\n") + "\n";
};

/** What Postgres says of a mistake, with the place in the statement. */
const complain = (e: SqlError, sql: string): string => {
  const { name = "", table = "", value = "", at, columns = [] } = e.info;
  const pointer = () => {
    if (at === undefined) return "";
    const before = sql.slice(0, at);
    const line = before.split("\n").length;
    const start = before.lastIndexOf("\n") + 1;
    const head = `LINE ${line}: `;
    return `\n${head}${sql.slice(start).split("\n")[0]}\n${" ".repeat(head.length + at - start)}^`;
  };
  const key = `Key (${name})=(${value})`;
  switch (e.kind) {
    case "syntax":
      return name === "" ? `syntax error at end of input${pointer()}` : `syntax error at or near "${name}"${pointer()}`;
    case "noTable":
      return value === "table" ? `table "${name}" does not exist` : `relation "${name}" does not exist${pointer()}`;
    case "tableExists":
      return `relation "${name}" already exists`;
    case "noColumn":
      return `column ${/\./.test(name) ? name : `"${name}"`}${table ? ` of relation "${table}"` : ""} does not exist${pointer()}`;
    case "ambiguous":
      return `column reference "${name}" is ambiguous${pointer()}`;
    case "null":
      return value ? `null value in column "${name}" of relation "${table}" violates not-null constraint\nDETAIL:  Failing row contains (${value}).` : `column "${name}" of relation "${table}" contains null values`;
    case "duplicate":
      return `duplicate key value violates unique constraint "${columns[0] === "primary" ? `${table}_pkey` : `${table}_${name}_key`}"\nDETAIL:  ${key} already exists.`;
    case "foreign":
      return `insert or update on table "${table}" violates foreign key constraint "${table}_${name}_fkey"\nDETAIL:  ${key} is not present in table "${columns[0]}".`;
    case "stillReferenced":
      return `update or delete on table "${table}" violates foreign key constraint "${columns[0]}_${name}_fkey" on table "${columns[0]}"\nDETAIL:  Key (${columns[1]})=(${value}) is still referenced from table "${columns[0]}".`;
    case "badValue":
      return `invalid input syntax for type ${typeName(table).replace(/\(.*/, "").replace("without time zone", "").trim()}: "${value}"${pointer()}`;
    case "tooLong":
      return `value too long for type character varying(${value})`;
    case "count":
      return name === "expressions" ? `INSERT has more expressions than target columns${pointer()}` : `INSERT has more target columns than expressions${pointer()}`;
    case "noFunction":
      return `function ${name} does not exist${pointer()}\nHINT:  No function matches the given name and argument types. You might need to add explicit type casts.`;
    case "grouping":
      return `column "${name}" must appear in the GROUP BY clause or be used in an aggregate function${pointer()}`;
    case "division":
      return "division by zero";
    default:
      return "";
  }
};

export const limits = (what: string) => note(`(the SQL engine of this playground does not do ${what}. It knows CREATE, ALTER and DROP TABLE, INSERT, UPDATE, DELETE, and SELECT with joins, groups and order)`);

/** One connection to a database, and how it shows what it answers. */
export class Psql {
  look: Look = { tuples: false, aligned: true, separator: "|", expanded: false, csv: false };
  quiet = false;
  /** ON_ERROR_STOP: the first mistake ends a script. */
  stop = false;
  failed = false;
  /** BEGIN: what the database was before, to go back to it. */
  private before: string | null = null;
  private broken = false;

  constructor(
    readonly cluster: Cluster,
    readonly user: string,
    public database: string,
    private readonly host?: string
  ) {}

  prompt(open: boolean): string {
    const tx = this.broken ? "!" : this.before !== null ? "*" : "";
    return `${this.database}${open ? "-" : "="}${tx}${this.cluster.users[this.user]?.superuser ? "#" : ">"} `;
  }

  private error(text: string, where = "") {
    this.failed = true;
    return [err(`${where}ERROR:  ${text}`)];
  }

  /** Run a statement, and give what psql prints. */
  statement(sql: string, where = ""): ReturnType<typeof lines> {
    const text = sql.replace(/;\s*$/, "").trim();
    if (!text) return [];
    const words = text.replace(/\s+/g, " ").toUpperCase();
    const tag = (t: string) => (this.quiet ? [] : [out(t)]);
    if (/^(BEGIN|START TRANSACTION)/.test(words)) {
      this.before ??= JSON.stringify(this.cluster.read(this.database));
      return tag("BEGIN");
    }
    if (/^(COMMIT|END)\b/.test(words)) {
      const back = this.broken;
      if (back && this.before !== null) this.cluster.write(this.database, JSON.parse(this.before));
      const was = this.before;
      [this.before, this.broken] = [null, false];
      return was === null ? [err("WARNING:  there is no transaction in progress"), ...tag("COMMIT")].map((l) => ({ ...l, info: l.type === "error" })) : tag(back ? "ROLLBACK" : "COMMIT");
    }
    if (/^ROLLBACK/.test(words)) {
      if (this.before === null) return [{ ...err("WARNING:  there is no transaction in progress"), info: true }, ...tag("ROLLBACK")];
      this.cluster.write(this.database, JSON.parse(this.before));
      [this.before, this.broken] = [null, false];
      return tag("ROLLBACK");
    }
    if (this.broken) return this.error("current transaction is aborted, commands ignored until end of transaction block", where);
    const answer = this.other(text, words, tag);
    if (answer) return answer;
    const db = this.cluster.read(this.database) ?? {};
    try {
      if (/\bFROM (PG_|INFORMATION_SCHEMA)/.test(words)) throw new SqlError("unsupported", { name: "the tables of the system" });
      const r = execute(db, sql, "postgres", { user: this.user, database: this.database, version: `PostgreSQL ${this.cluster.version} (Debian ${this.cluster.version}-1.pgdg120+1) on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14) 12.2.0, 64-bit` });
      this.cluster.write(this.database, db);
      return this.answer(r, tag, where);
    } catch (e) {
      if (!(e instanceof SqlError)) throw e;
      if (this.before !== null) this.broken = true;
      // The numbers a sequence gave are not given again.
      if (e.kind === "duplicate" || e.kind === "null") this.cluster.write(this.database, db);
      if (e.kind !== "unsupported") return this.error(complain(e, sql), where);
      this.failed = true;
      return [limits(e.info.name!)];
    }
  }

  private answer(r: Result, tag: (t: string) => ReturnType<typeof lines>, where: string) {
    const notice = r.notice ? [{ ...err(`${where}NOTICE:  ${r.notice}`), info: true }] : [];
    if (!r.columns) return [...notice, ...tag(r.tag)];
    const table = drawTable(r.columns, r.rows!, r.numeric!, this.look);
    return [...notice, out(table), ...(r.tag.startsWith("SELECT") ? [] : tag(r.tag))];
  }

  /** What is not about tables: databases, users and settings. */
  private other(text: string, words: string, tag: (t: string) => ReturnType<typeof lines>): ReturnType<typeof lines> | null {
    const unquote = (n: string) => (n.startsWith('"') ? n.slice(1, -1) : n.toLowerCase());
    const made = text.match(/^(create|drop)\s+database\s+(if\s+exists\s+)?("[^"]+"|\w+)/i);
    if (made) {
      const name = unquote(made[3]);
      const exists = this.cluster.names.includes(name);
      if (/^create/i.test(made[1])) {
        if (exists) return this.error(`database "${name}" already exists`);
        this.cluster.write(name, {});
        return tag("CREATE DATABASE");
      }
      if (!exists) return made[2] ? tag("DROP DATABASE") : this.error(`database "${name}" does not exist`);
      if (name === this.database) return this.error("cannot drop the currently open database");
      this.cluster.drop(name);
      return tag("DROP DATABASE");
    }
    const role = text.match(/^(create|alter|drop)\s+(?:user|role)\s+(?:if\s+exists\s+)?("[^"]+"|\w+)([\s\S]*)$/i);
    if (role) {
      const [, action, given, rest] = role;
      const name = unquote(given);
      const users = this.cluster.users;
      const exists = Object.hasOwn(users, name);
      if (/^create$/i.test(action) && exists) return this.error(`role "${name}" already exists`);
      if (!/^create$/i.test(action) && !exists) return this.error(`role "${name}" does not exist`);
      if (/^drop$/i.test(action)) delete users[name];
      else users[name] = { ...users[name], password: rest.match(/password\s+'([^']*)'/i)?.[1] ?? users[name]?.password, superuser: /\bsuperuser\b/i.test(rest) || !!users[name]?.superuser };
      this.cluster.users = users;
      return tag(`${action.toUpperCase()} ROLE`);
    }
    if (/^(GRANT|REVOKE)\b/.test(words)) return [...tag(words.split(" ")[0]), note("(privileges are not simulated here: every user can do everything)")];
    if (/^(SET|RESET)\b/.test(words)) return tag(words.split(" ")[0]);
    const setting = text.match(/^show\s+(\w+)$/i)?.[1].toLowerCase();
    if (setting) {
      const known: Record<string, string> = { server_version: `${this.cluster.version} (Debian ${this.cluster.version}-1.pgdg120+1)`, max_connections: "100", shared_buffers: "128MB", port: "5432", data_directory: this.cluster.dir, timezone: "Etc/UTC", search_path: '"$user", public' };
      return known[setting] === undefined ? this.error(`unrecognized configuration parameter "${setting}"`) : [out(drawTable([setting], [[known[setting]]], [false], this.look))];
    }
    return null;
  }

  /** The commands of psql itself: \dt, \c... null when it is to leave. */
  meta(line: string): ReturnType<typeof lines> | null {
    const [name, ...args] = line.replace(/;\s*$/, "").split(/\s+/);
    const draw = (columns: string[], rows: Value[][], title: string) => out(drawTable(columns, rows, columns.map(() => false), { ...this.look, tuples: false }, title));
    const tables = Object.entries(this.cluster.read(this.database) ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
    switch (name.replace(/\+$/, "")) {
      case "\\q":
        return null;
      case "\\l":
        return [draw(["Name", "Owner", "Encoding", "Locale Provider", "Collate", "Ctype"], this.cluster.names.map((n) => [n, Object.keys(this.cluster.users)[0], "UTF8", "libc", "en_US.utf8", "en_US.utf8"]), "List of databases")];
      case "\\c":
      case "\\connect":
        if (args[0] && !this.cluster.names.includes(args[0])) return [err(`connection to server ${this.where} failed: FATAL:  database "${args[0]}" does not exist\nPrevious connection kept`)];
        this.database = args[0] ?? this.database;
        return [out(`You are now connected to database "${this.database}" as user "${this.user}".`)];
      case "\\conninfo":
        return [out(`You are connected to database "${this.database}" as user "${this.user}" ${this.host ? `on host "${this.host}"` : `via socket in "${SOCKET}"`} at port "5432".`)];
      case "\\dt":
      case "\\d":
        if (name.startsWith("\\d") && !name.startsWith("\\dt") && args[0]) return this.describe(args[0], tables.find(([n]) => n === args[0])?.[1]);
        if (tables.length === 0) return [{ ...err("Did not find any relations."), info: true }];
        return [draw(["Schema", "Name", "Type", "Owner"], tables.filter(([n]) => !args[0] || n === args[0]).map(([n]) => ["public", n, "table", this.user]), "List of relations")];
      case "\\du":
        return [draw(["Role name", "Attributes"], Object.entries(this.cluster.users).map(([n, u]) => [n, u.superuser ? "Superuser, Create role, Create DB, Replication, Bypass RLS" : ""]), "List of roles")].map((l) => ({ ...l, content: l.content.replace(/\(\d+ rows?\)\n$/, "") }));
      case "\\x":
        this.look.expanded = !this.look.expanded;
        return [out(`Expanded display is ${this.look.expanded ? "on" : "off"}.`)];
      case "\\t":
        this.look.tuples = !this.look.tuples;
        return [out(`Tuples only is ${this.look.tuples ? "on" : "off"}.`)];
      case "\\echo":
        return [out(args.join(" "))];
      case "\\i":
        return this.file(args[0] ?? "");
      case "\\?":
        return [out("General\n  \\q                     quit psql\n\nInformational\n  \\d      NAME           describe a table\n  \\dt                    list tables\n  \\du                    list roles\n  \\l                     list databases\n\nConnection\n  \\c      NAME           connect to another database\n  \\conninfo              display information about current connection\n\nFormatting and files\n  \\x                     toggle expanded output\n  \\t                     show only rows\n  \\i      FILE           execute commands from file")];
      default:
        return [err(`invalid command ${name}\nTry \\? for help.`)];
    }
  }

  private get where() {
    return this.host ? `at "${this.host}", port 5432` : `on socket "${SOCKET}/.s.PGSQL.5432"`;
  }

  private describe(name: string, table: Table | undefined) {
    if (!table) return [err(`Did not find any relation named "${name}".`)];
    const value = (c: Column) => (c.next !== undefined ? `nextval('${name}_${c.name}_seq'::regclass)` : c.default ? (c.default.startsWith("'") ? `${c.default}::${typeName(c.type)}` : c.default.toLowerCase()) : "");
    const head = drawTable(["Column", "Type", "Collation", "Nullable", "Default"], table.columns.map((c) => [c.name, typeName(c.type), "", c.notNull || c.primary ? "not null" : "", value(c)]), Array(5).fill(false), { ...this.look, tuples: false }, `Table "public.${name}"`).replace(/\(\d+ rows?\)\n$/, "");
    const indexes = table.columns.filter((c) => c.primary || c.unique).map((c) => `    "${name}_${c.primary ? "pkey" : `${c.name}_key`}" ${c.primary ? "PRIMARY KEY" : "UNIQUE CONSTRAINT"}, btree (${c.name})\n`);
    const keys = table.columns.filter((c) => c.references).map((c) => `    "${name}_${c.name}_fkey" FOREIGN KEY (${c.name}) REFERENCES ${c.references!.table}(${c.references!.column})\n`);
    return [out(`${head}${indexes.length ? `Indexes:\n${indexes.join("")}` : ""}${keys.length ? `Foreign-key constraints:\n${keys.join("")}` : ""}`)];
  }

  /** The file of -f and \i. */
  file(path: string, session = this.cluster.session): ReturnType<typeof lines> {
    const text = session.readForRedirect(path);
    if ("content" in text) return this.script(text.content, path);
    this.failed = true;
    return [err(`psql: error: ${path}: ${text.error}`)];
  }

  /** Every statement and command of a text. */
  script(text: string, name: string): ReturnType<typeof lines> {
    const list: ReturnType<typeof lines> = [];
    let rest = text;
    let line = 1;
    const skip = (n: number) => {
      line += rest.slice(0, n).split("\n").length - 1;
      rest = rest.slice(n);
    };
    while (rest.trim() !== "") {
      skip(rest.length - rest.trimStart().length);
      const command = rest.match(/^\\\S[^\n]*/)?.[0];
      if (command) {
        const said = this.meta(command.trim());
        if (said === null) return list;
        list.push(...said);
        skip(command.length);
        continue;
      }
      const [first] = splitStatements(rest);
      if (!first) return list;
      const end = rest.indexOf(first.text) + first.text.length;
      const lead = first.text.replace(/^(\s*--[^\n]*\n)+/, "");
      const copy = lead.match(/^\s*copy\s+(?:public\.)?(\w+)\s*(?:\(([^)]*)\))?\s+from\s+stdin/i);
      this.failed = false;
      if (copy) {
        // The rows come after it, up to a line with \.
        skip(end);
        const [rows] = rest.replace(/^\n/, "").split(/^\\\.$/m);
        list.push(...this.copyIn(copy[1], copy[2]?.split(",").map((c) => c.trim()), rows));
        skip(Math.min(rest.length, rest.search(/^\\\.$/m) + 3));
      } else {
        list.push(...this.statement(first.text, `psql:${name}:${line + rest.slice(0, end).split("\n").length - 1}: `));
        skip(end);
      }
      if (this.failed && this.stop) return list;
    }
    return list;
  }

  private copyIn(table: string, columns: string[] | undefined, text: string) {
    const rows = text.split("\n").filter(Boolean).map((l) => `(${l.split("\t").map((v) => (v === "\\N" ? "NULL" : `'${v.replace(/'/g, "''")}'`)).join(", ")})`);
    if (rows.length === 0) return [out("COPY 0")];
    const said = this.statement(`INSERT INTO ${table}${columns ? ` (${columns.join(", ")})` : ""} VALUES ${rows.join(", ")};`);
    return this.failed ? said : [out(`COPY ${rows.length}`)];
  }
}

// ---- The clients ----------------------------------------------------------------------------

interface Address {
  host?: string;
  port: number;
  user: string;
  password?: string;
  database?: string;
}

const readAddress = (session: ContainerSession, f: { get: (...n: string[]) => string | undefined }, words: string[]): Address => {
  const env = session.envVars;
  const uri = [f.get("d", "dbname"), ...words].find((w) => /^postgres(ql)?:\/\//.test(w ?? ""))?.match(/^\w+:\/\/(?:([^:@/]*)(?::([^@]*))?@)?([^:/?]*)(?::(\d+))?(?:\/([^?]*))?/);
  if (uri) return { host: uri[3] || undefined, port: Number(uri[4] ?? PORT), user: uri[1] || session.user.name, password: uri[2] ? decodeURIComponent(uri[2]) : env.PGPASSWORD, database: uri[5] || undefined };
  return { host: f.get("h", "host") ?? env.PGHOST, port: Number(f.get("p", "port") ?? env.PGPORT ?? PORT), user: f.get("U", "username") ?? words[1] ?? env.PGUSER ?? session.user.name, password: env.PGPASSWORD, database: f.get("d", "dbname") ?? words[0] ?? env.PGDATABASE };
};

/** Get into a server, asking for the password when it wants one. */
function* connect(program: string, session: ContainerSession, io: ProcessIO, a: Address): Running<Psql | null> {
  const local = !a.host || a.host.startsWith("/");
  const server = session.reach(local ? "localhost" : a.host!, a.port);
  const ip = local ? "" : session.lookup(a.host!)?.ip ?? "";
  const where = local ? `on socket "${SOCKET}/.s.PGSQL.${a.port}"` : `at "${a.host}" (${ip}), port ${a.port}`;
  const refuse = (why: string) => {
    io.write([err(`${program}: error: ${why}`)]);
    return null;
  };
  if (!local && !ip) return refuse(`could not translate host name "${a.host}" to address: ${session.offline ? "Temporary failure in name resolution" : "Name or service not known"}`);
  if (!server) return refuse(`connection to server ${where} failed: ${local ? "No such file or directory" : "Connection refused"}\n\tIs the server running ${local ? "locally and accepting connections on that socket?" : "on that host and accepting TCP/IP connections?"}`);
  const cluster = new Cluster(server);
  const user = Object.hasOwn(cluster.users, a.user) ? cluster.users[a.user] : undefined;
  const failed = (why: string) => refuse(`connection to server ${where} failed: FATAL:  ${why}`);
  if (!local && !/^(localhost|127\.)/.test(a.host!) && !cluster.trusts) {
    let { password } = a;
    if (password === undefined) {
      if (!isTerminal(session, io)) return refuse(`connection to server ${where} failed: fe_sendauth: no password supplied`);
      password = (yield { ask: { prompt: `Password for user ${a.user}: `, secret: true } }) ?? "";
    }
    if (!user || user.password !== password) return failed(`password authentication failed for user "${a.user}"`);
  }
  if (!user) return failed(`role "${a.user}" does not exist`);
  const database = a.database ?? a.user;
  if (!cluster.names.includes(database)) return failed(`database "${database}" does not exist`);
  return new Psql(cluster, a.user, database, local ? undefined : a.host);
}

const FLAGS = { bool: "tAxqWwXanS1l", value: "hpUdcfFvo", long: ["tuples-only", "no-align", "expanded", "quiet", "csv", "no-psqlrc", "version", "list", "no-password", "password", "echo-all"], longValue: ["host", "port", "username", "dbname", "command", "file", "field-separator", "set", "variable", "output"] };

const psql = program("psql", "PostgreSQL interactive terminal", function* (args, session, io) {
  const f = parseFlags(args, FLAGS);
  if (f.has("V", "version")) {
    io.write([out(`psql (PostgreSQL) ${session.envVars.PG_VERSION ?? "16.1"} (Debian ${session.envVars.PG_VERSION ?? "16.1"}-1.pgdg120+1)`)]);
    return 0;
  }
  const p = yield* connect("psql", session, io, readAddress(session, f, f.operands));
  if (!p) return 2;
  p.look = { tuples: f.has("t", "tuples-only"), aligned: !f.has("A", "no-align"), separator: f.get("F", "field-separator") ?? "|", expanded: f.has("x", "expanded"), csv: f.has("csv") };
  p.quiet = f.has("q", "quiet");
  p.stop = [...f.all("v", "set", "variable")].some((v) => /^ON_ERROR_STOP(=(1|on))?$/i.test(v));
  if (f.has("l", "list")) {
    io.write(p.meta("\\l")!);
    return 0;
  }
  const commands = f.all("c", "command");
  for (const c of commands) {
    p.failed = false;
    if (c.startsWith("\\")) io.write(p.meta(c.trim()) ?? []);
    else for (const s of splitStatements(c)) {
      io.write(p.statement(s.text));
      if (p.failed) return 1;
    }
  }
  const files = f.all("f", "file");
  for (const path of files) {
    if (path !== "-" && !session.pathExists(path)) {
      io.write([err(`psql: error: ${path}: No such file or directory`)]);
      return 1;
    }
    io.write(path === "-" ? p.script(io.in?.rest() ?? "", "<stdin>") : p.file(path, session));
    if (p.failed && p.stop) return 3;
  }
  if (commands.length + files.length > 0) return Number(p.failed && commands.length > 0);
  if (io.in || !isTerminal(session, io)) {
    io.write(p.script(io.in?.rest() ?? "", "<stdin>"));
    return p.failed && p.stop ? 3 : 0;
  }
  io.write(lines([`psql (${p.cluster.version} (Debian ${p.cluster.version}-1.pgdg120+1))`, 'Type "help" for help.', ""]));
  yield* statementPrompt(io, {
    prompt: (open) => p.prompt(open),
    command: (line) => {
      if (/^(exit|quit)$/i.test(line)) return "stop";
      if (/^help$/i.test(line)) {
        io.write([out('You are using psql, the command-line interface to PostgreSQL.\nType:  \\? for help with psql commands\n       \\q to quit')]);
        return "done";
      }
      if (!line.startsWith("\\")) return null;
      const said = p.meta(line);
      if (said) io.write(said);
      return said ? "done" : "stop";
    },
    run: (text) => {
      io.write(p.statement(text));
      return true;
    },
    end: "\\q",
  });
  return 0;
});

const isReady = program("pg_isready", "Check whether PostgreSQL accepts connections", function* (args, session, io) {
  const f = parseFlags(args, { bool: "q", value: "hpUdt", long: ["quiet"], longValue: ["host", "port", "username", "dbname", "timeout"] });
  const host = f.get("h", "host");
  const port = Number(f.get("p", "port") ?? PORT);
  const up = session.reach(host ?? "localhost", port);
  if (!f.has("q", "quiet")) io.write(lines([`${host ?? SOCKET}:${port} - ${up ? "accepting connections" : "no response"}`]));
  return up ? 0 : 2;
});

/** `pg_dump`: a script that makes the same database again. */
const dump = program("pg_dump", "Extract a PostgreSQL database into a script file", function* (args, session, io) {
  const f = parseFlags(args, { bool: "asOxcC", value: "hpUdtfnF", long: ["data-only", "schema-only", "no-owner", "no-privileges", "clean", "create", "inserts"], longValue: ["host", "port", "username", "dbname", "table", "file", "format"] });
  if (f.get("F", "format") && !/^p/.test(f.get("F", "format")!)) {
    io.write([note("(only the plain format is simulated here)")]);
    return 1;
  }
  const p = yield* connect("pg_dump", session, io, readAddress(session, f, f.operands));
  if (!p) return 1;
  const only = f.all("t", "table");
  const tables = Object.entries(p.cluster.read(p.database) ?? {}).filter(([n]) => only.length === 0 || only.includes(n));
  if (only.length > 0 && tables.length === 0) {
    io.write([err("pg_dump: error: no matching tables were found")]);
    return 1;
  }
  const title = (name: string, type: string) => `--\n-- ${type.startsWith("TABLE DATA") ? `Data for Name: ${name}` : `Name: ${name}`}; Type: ${type}; Schema: public; Owner: ${p.user}\n--\n\n`;
  const column = (c: Column) => `    ${c.name} ${c.next !== undefined ? (c.type === "BIGINT" ? "bigserial" : "serial") : typeName(c.type)}${c.default ? ` DEFAULT ${c.default}` : ""}${c.primary ? " PRIMARY KEY" : c.notNull ? " NOT NULL" : ""}${c.unique ? " UNIQUE" : ""}${c.references ? ` REFERENCES public.${c.references.table}(${c.references.column})` : ""}`;
  const text = [
    `--\n-- PostgreSQL database dump\n--\n\n-- Dumped from database version ${p.cluster.version}\n-- Dumped by pg_dump version ${p.cluster.version}\n\nSET client_encoding = 'UTF8';\n\n`,
    ...(f.has("a", "data-only") ? [] : tables.map(([n, t]) => `${title(n, "TABLE")}${f.has("c", "clean") ? `DROP TABLE IF EXISTS public.${n};\n` : ""}CREATE TABLE public.${n} (\n${t.columns.map(column).join(",\n")}\n);\n\n\n`)),
    ...(f.has("s", "schema-only") ? [] : tables.map(([n, t]) => `${title(n, "TABLE DATA")}COPY public.${n} (${t.columns.map((c) => c.name).join(", ")}) FROM stdin;\n${written(t).map((r) => `${r.map((v) => (v === null ? "\\N" : show(v))).join("\t")}\n`).join("")}\\.\n\n\n`)),
    "--\n-- PostgreSQL database dump complete\n--\n",
  ].join("");
  const file = f.get("f", "file");
  if (file) session.createFile(file, text);
  else io.write([out(text)]);
  return 0;
});

export const postgresPrograms: Record<string, Command> = { postgres, psql, pg_isready: isReady, pg_dump: dump };
