/** The mysql and mariadb images: the server, the client, mysqldump and mysqladmin. */
import type { ContainerSession } from "@/lib/ContainerSession";
import type { ProcessIO, Running } from "@/lib/process";
import type { Command, TerminalLine } from "@/types/types";
import { err, lines, note, out, parseFlags } from "@/commands/linux/util";
import { giveTo, isTerminal, keepJson, program, readJson, runInitScripts, statementPrompt } from "./databases";
import { limits } from "./postgres";
import { say, serve, takes } from "./serve";
import { Column, Database, execute, isNumber, Result, splitStatements, SqlError, Value, written } from "./sql";

const PORT = 3306;
const MARK = "InnoDB";
const DATA = "/var/lib/mysql";

interface User {
  password: string;
  /** "%" may come from anywhere. */
  host: string;
  /** The databases it may use, or all of them. */
  only?: string[];
}

const isMaria = (session: ContainerSession) => session.envVars.MARIADB_VERSION !== undefined;

/** The data directory of a server. */
export class MysqlServer {
  constructor(readonly session: ContainerSession) {}
  get maria(): boolean {
    return isMaria(this.session);
  }
  get version(): string {
    return (this.session.envVars.MARIADB_VERSION ?? this.session.envVars.MYSQL_VERSION ?? "8.2.0").replace(/^1:|[-+].*$/g, "");
  }
  get banner(): string {
    return this.maria ? `${this.version}-MariaDB-1:${this.version}+maria~ubu2204` : this.version;
  }
  get users(): Record<string, User> {
    return readJson(this.session, `${DATA}/mysql/user`, MARK) ?? {};
  }
  set users(users: Record<string, User>) {
    keepJson(this.session, `${DATA}/mysql/user`, MARK, users, "mysql");
  }
  get names(): string[] {
    return this.session.vfs.list(DATA).filter((f) => f.type === "directory").map((f) => f.name).concat("information_schema").sort();
  }
  has(name: string): boolean {
    return this.names.includes(name);
  }
  read(name: string): Database {
    return readJson(this.session, `${DATA}/${name}/tables.ibd`, MARK) ?? {};
  }
  write(name: string, db: Database) {
    keepJson(this.session, `${DATA}/${name}/tables.ibd`, MARK, db, "mysql");
  }
  /** Why someone may not enter, or null. */
  refuses(user: string, password: string, from: string): string | null {
    const known = Object.hasOwn(this.users, user) ? this.users[user] : undefined;
    return known && known.password === password && (known.host === "%" || from === "localhost") ? null : `Access denied for user '${user}'@'${from}' (using password: ${password ? "YES" : "NO"})`;
  }
}

// ---- The server ---------------------------------------------------------------------------

const server = (name: "mysqld" | "mariadbd") =>
  program(name, "MySQL database server", function* (args, session, io) {
    const m = new MysqlServer(session);
    if (args.includes("--version") || args.includes("-V")) {
      io.write(lines([`${name}  Ver ${m.banner} for Linux on x86_64 (${m.maria ? "mariadb.org binary distribution" : "MySQL Community Server - GPL"})`]));
      return;
    }
    takes(session, m.maria ? 96 : 365);
    const now = () => new Date().toISOString();
    if (m.maria) {
      const log = (text: string) => say(io.err, `${now().slice(0, 19).replace("T", " ")} 0 [Note] ${text}`);
      log(`Starting MariaDB ${m.banner} source revision 929532a9426d085111c24c63de9c23cc54382259 as process ${session.pid}`);
      log("InnoDB: Compressed tables use zlib 1.2.11");
      log("InnoDB: Completed initialization of buffer pool");
      log("Plugin 'FEEDBACK' is disabled.");
      log("Server socket created on IP: '0.0.0.0'.");
      log("Server socket created on IP: '::'.");
      log(`mariadbd: ready for connections.\nVersion: '${m.banner}'  socket: '/run/mysqld/mysqld.sock'  port: ${PORT}  mariadb.org binary distribution`);
      return yield* serve(session, PORT, { answer: () => null }, () => {
        log("mariadbd (initiated by: unknown): Normal shutdown");
        log("InnoDB: Starting shutdown...");
        log("mariadbd: Shutdown complete");
      });
    }
    const log = (code: string, from: string, text: string, level = "System") => say(io.err, `${now().replace("Z", "000Z")} 0 [${level}] [MY-${code}] [${from}] ${text}`);
    log("010116", "Server", `/usr/sbin/mysqld (mysqld ${m.version}) starting as process ${session.pid}`);
    log("013576", "InnoDB", "InnoDB initialization has started.");
    log("013577", "InnoDB", "InnoDB initialization has ended.");
    log("010068", "Server", "CA certificate ca.pem is self signed.", "Warning");
    log("011323", "Server", "X Plugin ready for connections. Bind-address: '::' port: 33060, socket: /var/run/mysqld/mysqlx.sock");
    log("010931", "Server", `/usr/sbin/mysqld: ready for connections. Version: '${m.version}'  socket: '/var/run/mysqld/mysqld.sock'  port: ${PORT}  MySQL Community Server - GPL.`);
    return yield* serve(session, PORT, { answer: () => null }, () => {
      log("013172", "Server", "Received SHUTDOWN from user <via user signal>. Shutting down mysqld (Version: " + m.version + ").");
      log("010910", "Server", `/usr/sbin/mysqld: Shutdown complete (mysqld ${m.version})  MySQL Community Server - GPL.`);
    });
  });

/** What the image does before the server starts. */
export function* prepareMysql(session: ContainerSession, io: ProcessIO): Running<boolean> {
  const m = new MysqlServer(session);
  const env = session.envVars;
  const product = m.maria ? "MariaDB" : "MySQL";
  const entry = (level: string, text: string) => say(level === "ERROR" ? io.err : io.out, `${new Date().toISOString().slice(0, 19).replace("T", " ")}+00:00 [${level}] [Entrypoint]: ${text}`);
  entry("Note", `Entrypoint script for ${product} Server ${m.maria ? `1:${m.version}+maria~ubu2204` : `${m.version}-1.el8`} started.`);
  if (session.vfs.isDir(`${DATA}/mysql`)) return true;
  /** MariaDB takes both names of a variable. */
  const get = (name: string) => (m.maria && env[`MARIADB_${name}`]) || env[`MYSQL_${name}`];
  const own = m.maria ? "MARIADB" : "MYSQL";
  if (!["ROOT_PASSWORD", "ALLOW_EMPTY_PASSWORD", "RANDOM_ROOT_PASSWORD"].some(get) && !(m.maria && get("ALLOW_EMPTY_ROOT_PASSWORD"))) {
    entry("ERROR", `Database is uninitialized and password option is not specified\n    You need to specify one of the following as an environment variable:\n    - ${own}_ROOT_PASSWORD${m.maria ? "\n    - MARIADB_ROOT_PASSWORD_HASH\n    - MARIADB_ALLOW_EMPTY_ROOT_PASSWORD" : "\n    - MYSQL_ALLOW_EMPTY_PASSWORD"}\n    - ${own}_RANDOM_ROOT_PASSWORD`);
    return false;
  }
  if (get("USER") === "root") {
    entry("ERROR", `${own}_USER="root", ${own}_USER and ${own}_PASSWORD are for configuring a regular user and cannot be used for the root user\n    Remove ${own}_USER="root" and use one of the following to control the root user password:\n    - ${own}_ROOT_PASSWORD\n    - ${own}_ALLOW_EMPTY_PASSWORD\n    - ${own}_RANDOM_ROOT_PASSWORD`);
    return false;
  }
  entry("Note", "Initializing database files");
  for (const d of ["mysql", "performance_schema", "sys"]) session.vfs.mkdir(`${DATA}/${d}`, true);
  session.vfs.writeFile(`${DATA}/ibdata1`, "");
  const random = !!get("RANDOM_ROOT_PASSWORD");
  const root = random ? crypto.randomUUID().replace(/-/g, "") : get("ROOT_PASSWORD") ?? "";
  const users: Record<string, User> = { root: { password: root, host: "%" } };
  entry("Note", "Database files initialized");
  entry("Note", "Starting temporary server");
  entry("Note", "Temporary server started.");
  if (random) entry("Note", `GENERATED ROOT PASSWORD: ${root}`);
  const [database, user, password] = [get("DATABASE"), get("USER"), get("PASSWORD")];
  if (database) {
    entry("Note", `Creating database ${database}`);
    m.write(database, {});
  }
  if (user && password) {
    entry("Note", `Creating user ${user}`);
    if (database) entry("Note", `Giving user ${user} access to schema ${database}`);
    users[user] = { password, host: "%", only: database ? [database] : [] };
  } else if (user || password) entry("Warn", `Specified ${own}_${user ? "USER" : "PASSWORD"} but missing ${own}_${user ? "PASSWORD" : "USER"}; ${own}_USER will not be created`);
  m.users = users;
  giveTo(session, DATA, "mysql");
  say(io.out, "");
  session.machine.servers.set(PORT, { local: true, answer: () => null });
  const client = new MysqlClient(m, "root", database ?? "", false, true);
  const fine = yield* runInitScripts(session, io, (text) => entry("Note", `/usr/local/bin/docker-entrypoint.sh: ${text}`), (text) => {
    for (const l of client.script(text)) (l.type === "error" && !l.info ? io.err : io.out).write({ ...l, info: true });
    return !client.failed;
  });
  session.machine.servers.delete(PORT);
  if (!fine) return false;
  entry("Note", "Stopping temporary server");
  entry("Note", "Temporary server stopped");
  say(io.out, "");
  entry("Note", `${product} init process done. Ready for start up.`);
  say(io.out, "");
  return true;
}

// ---- The client -----------------------------------------------------------------------------

const show = (v: Value) => (v === null ? "NULL" : typeof v === "boolean" ? String(Number(v)) : String(v));

/** There is room for NULL where there may be one. */
const boxed = (columns: string[], rows: Value[][], numeric: boolean[], nullable: boolean[]): string => {
  const cells = rows.map((r) => r.map(show));
  const widths = columns.map((c, i) => Math.max(c.length, nullable[i] ? 4 : 0, ...cells.map((r) => r[i].length)));
  const rule = `+${widths.map((w) => "-".repeat(w + 2)).join("+")}+`;
  const line = (r: string[], head = false) => `|${r.map((c, i) => ` ${numeric[i] && !head ? c.padStart(widths[i]) : c.padEnd(widths[i])} `).join("|")}|`;
  return [rule, line(columns, true), rule, ...cells.map((r) => line(r)), rule].join("\n");
};

/** How MySQL writes the types of a table. */
const typeName = (type: string) => ({ INTEGER: "int", INT: "int", BOOLEAN: "tinyint(1)", BOOL: "tinyint(1)", NUMERIC: "decimal(10,0)", DECIMAL: "decimal(10,0)" })[type] ?? type.toLowerCase();

const isNow = (text = "") => /^(current_timestamp|now)\b/i.test(text);
/** DEFAULT 18 comes back as '18'. */
const defaultText = (text: string) => (isNow(text) ? "CURRENT_TIMESTAMP" : /^-?[\d.]+$/.test(text) ? `'${text}'` : text);

const complain = (e: SqlError, sql: string, database: string, product: string): [code: string, text: string] => {
  const { name = "", table = "", value = "", at, columns = [] } = e.info;
  switch (e.kind) {
    case "syntax": {
      const near = sql.slice(at).replace(/;\s*$/, "").slice(0, 80);
      return ["1064 (42000)", `You have an error in your SQL syntax; check the manual that corresponds to your ${product} server version for the right syntax to use near '${near}' at line ${sql.slice(0, at).split("\n").length}`];
    }
    case "noTable":
      return value === "table" ? ["1051 (42S02)", `Unknown table '${database}.${name}'`] : ["1146 (42S02)", `Table '${database}.${name}' doesn't exist`];
    case "tableExists":
      return ["1050 (42S01)", `Table '${name}' already exists`];
    case "noColumn":
      return ["1054 (42S22)", `Unknown column '${name}' in '${/\bwhere\b[\s\S]*$/i.test(sql.slice(0, at)) ? "where clause" : "field list"}'`];
    case "ambiguous":
      return ["1052 (23000)", `Column '${name}' in field list is ambiguous`];
    case "null":
      return ["1048 (23000)", `Column '${name}' cannot be null`];
    case "duplicate":
      return ["1062 (23000)", `Duplicate entry '${value}' for key '${product === "MariaDB" ? "" : `${table}.`}${columns[0] === "primary" ? "PRIMARY" : name}'`];
    case "foreign":
      return ["1452 (23000)", `Cannot add or update a child row: a foreign key constraint fails (\`${database}\`.\`${table}\`, CONSTRAINT \`${table}_ibfk_1\` FOREIGN KEY (\`${name}\`) REFERENCES \`${columns[0]}\` (\`${columns[1]}\`))`];
    case "stillReferenced":
      return ["1451 (23000)", `Cannot delete or update a parent row: a foreign key constraint fails (\`${database}\`.\`${columns[0]}\`, CONSTRAINT \`${columns[0]}_ibfk_1\` FOREIGN KEY (\`${name}\`) REFERENCES \`${table}\` (\`${columns[1]}\`))`];
    case "badValue":
      return /DATE|TIME/.test(table) ? ["1292 (22007)", `Incorrect ${table.toLowerCase()} value: '${value}' for column '${name}' at row 1`] : ["1366 (HY000)", `Incorrect integer value: '${value}' for column '${name}' at row 1`];
    case "tooLong":
      return ["1406 (22001)", `Data too long for column '${name}' at row 1`];
    case "count":
      return ["1136 (21S01)", "Column count doesn't match value count at row 1"];
    case "noFunction":
      return ["1305 (42000)", `FUNCTION ${database}.${name.replace(/\(.*/, "")} does not exist`];
    default:
      return ["1105 (HY000)", "Unknown error"];
  }
};

export class MysqlClient {
  failed = false;
  /** START TRANSACTION: what the database was before. */
  private before: string | null = null;

  /**
   * @param table draw the results in boxes, and not with tabs.
   * @param batch it runs what it was given, and nobody types.
   */
  constructor(
    readonly server: MysqlServer,
    readonly user: string,
    public database: string,
    private readonly table: boolean,
    private readonly batch: boolean
  ) {}

  private error(code: string, text: string) {
    this.failed = true;
    return [err(`ERROR ${code}${this.batch ? " at line 1" : ""}: ${text}`)];
  }
  private fine(affected = 0, more = "") {
    return this.batch ? [] : [out(`Query OK, ${affected} row${affected === 1 ? "" : "s"} affected (0.01 sec)${more}\n`)];
  }
  private rows(columns: string[], rows: Value[][], { numeric = [], nullable = [], vertical = false }: { numeric?: boolean[]; nullable?: boolean[]; vertical?: boolean } = {}) {
    const foot = this.batch ? [] : [out(rows.length === 0 ? "Empty set (0.00 sec)\n" : `${rows.length} row${rows.length === 1 ? "" : "s"} in set (0.00 sec)\n`)];
    if (rows.length === 0) return foot;
    const width = Math.max(...columns.map((c) => c.length));
    if (vertical) return [out(rows.map((r, i) => `*************************** ${i + 1}. row ***************************\n${r.map((v, n) => `${columns[n].padStart(width)}: ${show(v)}`).join("\n")}`).join("\n")), ...foot];
    return [out(this.table ? boxed(columns, rows, numeric, nullable) : [columns, ...rows.map((r) => r.map(show))].map((r) => r.join("\t")).join("\n")), ...foot];
  }

  private may(name: string): boolean {
    const { only } = this.server.users[this.user] ?? {};
    return !only || only.includes(name) || name === "information_schema";
  }

  private denied(name: string) {
    return this.error("1044 (42000)", `Access denied for user '${this.user}'@'%' to database '${name}'`);
  }

  use(name: string): TerminalLine[] {
    if (!this.may(name)) return this.denied(name);
    if (!this.server.has(name)) return this.error("1049 (42000)", `Unknown database '${name}'`);
    this.database = name;
    return this.batch ? [] : [out("Database changed")];
  }

  statement(sql: string): TerminalLine[] {
    const vertical = /\\G\s*;?\s*$/.test(sql);
    const text = sql.replace(/(\\G)?\s*;?\s*$/, "").replace(/^(\s*--[^\n]*\n)+/, "").trim();
    if (!text) return [];
    const m = this.server;
    const plain = (n: string) => n.replace(/[`'";]/g, "");
    const words = text.replace(/\s+/g, " ").split(" ");
    const [first, second = "", third = ""] = words.map((w) => w.toUpperCase());
    if (first === "USE") return this.use(plain(words[1] ?? ""));
    if (first === "SHOW" && /^(DATABASES|SCHEMAS)$/.test(second)) return this.rows(["Database"], m.names.filter((n) => this.may(n)).map((n) => [n]), { vertical });
    if (/^(CREATE|DROP)$/.test(first) && /^(DATABASE|SCHEMA)$/.test(second)) {
      const quiet = third === "IF";
      const name = plain(words[quiet ? (first === "CREATE" ? 5 : 4) : 2] ?? "");
      if (!this.may(name)) return this.denied(name);
      if (first === "CREATE") {
        if (m.has(name)) return quiet ? this.fine(1) : this.error("1007 (HY000)", `Can't create database '${name}'; database exists`);
        m.write(name, {});
        return this.fine(1);
      }
      if (!m.has(name)) return quiet ? this.fine() : this.error("1008 (HY000)", `Can't drop database '${name}'; database doesn't exist`);
      const count = Object.keys(m.read(name)).length;
      m.session.vfs.remove(`${DATA}/${name}`, true);
      if (this.database === name) this.database = "";
      return this.fine(count);
    }
    if (/^(create|drop|alter)\s+user|^grant\b/i.test(text) && m.users[this.user]?.only) return this.error("1227 (42000)", "Access denied; you need (at least one of) the CREATE USER privilege(s) for this operation");
    const role = text.match(/^(create|drop|alter)\s+user\s+(?:if\s+(?:not\s+)?exists\s+)?['`"]?([\w-]+)['`"]?(?:@['`"]?([^'`"\s]+)['`"]?)?(?:\s+identified\s+(?:with\s+\w+\s+)?by\s+'([^']*)')?/i);
    if (role) {
      const [, action, name, host = "%", password = ""] = role;
      const users = m.users;
      const exists = Object.hasOwn(users, name);
      if (/create/i.test(action) === exists) return this.error("1396 (HY000)", `Operation ${action.toUpperCase()} USER failed for '${name}'@'${host}'`);
      if (/drop/i.test(action)) delete users[name];
      else users[name] = { ...users[name], password, host, only: users[name] ? users[name].only : [] };
      m.users = users;
      return this.fine();
    }
    const grant = text.match(/^grant\s+[\s\S]+?\s+on\s+[`"]?([\w*%-]+)[`"]?\.\S+\s+to\s+['`"]?([\w-]+)/i);
    if (grant) {
      const users = m.users;
      if (!Object.hasOwn(users, grant[2])) return this.error("1410 (42000)", "You are not allowed to create a user with GRANT");
      const { only } = users[grant[2]];
      users[grant[2]].only = grant[1] === "*" || !only ? undefined : [...only, grant[1]];
      m.users = users;
      return this.fine();
    }
    if (["SET", "FLUSH", "LOCK", "UNLOCK"].includes(first)) return this.fine();
    if (first === "SHOW" && second === "VARIABLES") return this.rows(["Variable_name", "Value"], ([["max_connections", "151"], ["port", String(PORT)], ["version", m.version]] as Value[][]).filter(([n]) => new RegExp(`^${(text.match(/like\s+'([^']*)'/i)?.[1] ?? "%").replace(/%/g, ".*")}$`, "i").test(String(n))), { vertical });

    // From here on it is about tables.
    const needed = first !== "SELECT" || /\bfrom\b/i.test(text);
    if (needed && !this.database && !/^(START|BEGIN|COMMIT|ROLLBACK)$/.test(first)) return this.error("1046 (3D000)", "No database selected");
    const db = this.database ? m.read(this.database) : {};
    if (first === "BEGIN" || (first === "START" && second === "TRANSACTION")) {
      this.before = JSON.stringify(db);
      return this.fine();
    }
    if (first === "COMMIT" || first === "ROLLBACK") {
      if (first === "ROLLBACK" && this.before !== null) m.write(this.database, JSON.parse(this.before));
      this.before = null;
      return this.fine();
    }
    if (first === "SHOW" && second === "TABLES") return this.rows([`Tables_in_${this.database}`], Object.keys(db).sort().map((n) => [n]), { vertical });
    if (/^(DESC|DESCRIBE|EXPLAIN)$/.test(first) || (first === "SHOW" && second === "COLUMNS")) {
      const name = plain(words[first === "SHOW" ? 3 : 1] ?? "");
      if (!Object.hasOwn(db, name)) return this.error("1146 (42S02)", `Table '${this.database}.${name}' doesn't exist`);
      const row = (c: Column): Value[] => [c.name, typeName(c.type), c.notNull || c.primary ? "NO" : "YES", c.primary ? "PRI" : c.unique ? "UNI" : c.references ? "MUL" : "", c.default === undefined ? null : defaultText(c.default).replace(/^'(.*)'$/, "$1"), c.next !== undefined ? "auto_increment" : isNow(c.default) ? "DEFAULT_GENERATED" : ""];
      return this.rows(["Field", "Type", "Null", "Key", "Default", "Extra"], db[name].columns.map(row), { vertical });
    }
    if (first === "SHOW" && second === "CREATE") {
      const name = plain(words[3] ?? "");
      if (!Object.hasOwn(db, name)) return this.error("1146 (42S02)", `Table '${this.database}.${name}' doesn't exist`);
      return this.rows(["Table", "Create Table"], [[name, createText(name, db[name].columns)]], { vertical });
    }
    try {
      const r = execute(db, `${text};`, "mysql", { user: `${this.user}@localhost`, database: this.database, version: m.banner });
      if (this.database) m.write(this.database, db);
      return this.answer(r, vertical);
    } catch (e) {
      if (!(e instanceof SqlError)) throw e;
      if (e.kind !== "unsupported") return this.error(...complain(e, `${text};`, this.database, m.maria ? "MariaDB" : "MySQL"));
      this.failed = true;
      return [limits(e.info.name!)];
    }
  }

  private answer(r: Result, vertical: boolean) {
    if (r.columns) return this.rows(r.columns, r.rows!, { ...r, vertical });
    if (r.matched !== undefined) return this.fine(r.affected, `\nRows matched: ${r.matched}  Changed: ${r.affected}  Warnings: 0`);
    return this.fine(r.affected, r.tag.startsWith("INSERT") && r.affected > 1 ? `\nRecords: ${r.affected}  Duplicates: 0  Warnings: 0` : "");
  }

  /** Every statement of a text, up to the first mistake. */
  script(text: string): TerminalLine[] {
    const list: TerminalLine[] = [];
    for (const s of splitStatements(text)) {
      list.push(...this.statement(s.text));
      if (this.failed) break;
    }
    return list;
  }
}

const createText = (name: string, columns: Column[]) => {
  const parts = columns.map((c) => `  \`${c.name}\` ${typeName(c.type)}${c.notNull || c.primary ? " NOT NULL" : ""}${c.next !== undefined ? " AUTO_INCREMENT" : c.default !== undefined ? ` DEFAULT ${defaultText(c.default)}` : c.notNull || c.primary ? "" : " DEFAULT NULL"}`);
  const keys = columns.flatMap((c) => [...(c.primary ? [`  PRIMARY KEY (\`${c.name}\`)`] : []), ...(c.unique ? [`  UNIQUE KEY \`${c.name}\` (\`${c.name}\`)`] : []), ...(c.references ? [`  FOREIGN KEY (\`${c.name}\`) REFERENCES \`${c.references.table}\` (\`${c.references.column}\`)`] : [])]);
  return `CREATE TABLE \`${name}\` (\n${[...parts, ...keys].join(",\n")}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;
};

/** -uroot -psecret -h db: the password goes glued to its -p, and -p alone asks. */
const readLogin = (args: string[]) => {
  const asks = args.some((a) => a === "-p" || a === "--password");
  const f = parseFlags(args.filter((a) => a !== "-p" && a !== "--password"), { bool: "tBNsrvfE", value: "uphPDe", long: ["table", "batch", "skip-column-names", "silent", "version", "all-databases", "no-data", "single-transaction", "routines", "force"], longValue: ["user", "password", "host", "port", "database", "execute", "protocol", "default-character-set"] });
  return { asks, f };
};

function* connect(name: string, session: ContainerSession, io: ProcessIO, args: string[]): Running<{ server: MysqlServer; user: string; f: ReturnType<typeof parseFlags> } | null> {
  const { asks, f } = readLogin(args);
  const refuse = (text: string) => {
    io.write([err(text)]);
    return null;
  };
  const host = f.get("h", "host") ?? session.envVars.MYSQL_HOST;
  const port = Number(f.get("P", "port") ?? PORT);
  const user = f.get("u", "user") ?? (session.user.name || "root");
  let password = f.get("p", "password") ?? session.envVars.MYSQL_PWD ?? "";
  if (f.get("p", "password") !== undefined && !isMaria(session)) io.write([{ ...err(`${name}: [Warning] Using a password on the command line interface can be insecure.`), info: true }]);
  if (asks) password = isTerminal(session, io) ? (yield { ask: { prompt: "Enter password: ", secret: true } }) ?? "" : io.in?.line() ?? "";
  const local = !host || host === "localhost";
  const target = session.reach(host ?? "localhost", port);
  const head = name === "mysqladmin" ? `mysqladmin: connect to server at '${host ?? "localhost"}' failed\nerror: '` : "ERROR ";
  const tail = name === "mysqladmin" ? "'" : "";
  if (!target && !local && !session.lookup(host)) return refuse(`${head}2005 (HY000): Unknown ${isMaria(session) ? "" : "MySQL "}server host '${host}' (-2)${tail}`);
  if (!target) return refuse(`${head}${local ? "2002 (HY000): Can't connect to local MySQL server through socket '/var/run/mysqld/mysqld.sock' (2)" : `2003 (HY000): Can't connect to MySQL server on '${host}:${port}' (111)`}${tail}`);
  const server = new MysqlServer(target);
  const from = local || /^127\./.test(host!) ? "localhost" : session.vfs.getItem("/etc/hosts")?.content?.trim().split("\n").pop()?.split("\t")[0] ?? "%";
  const no = server.refuses(user, password, from);
  return no ? refuse(`${head}1045 (28000): ${no}${tail}`) : { server, user, f };
}

const mysql = (name: "mysql" | "mariadb") =>
  program(name, "MySQL command-line client", function* (args, session, io) {
    if (args.includes("--version") || args.includes("-V")) {
      io.write(lines([`${name}  Ver ${new MysqlServer(session).banner} for Linux on x86_64`]));
      return 0;
    }
    const c = yield* connect(name, session, io, args);
    if (!c) return 1;
    const { server: m, user, f } = c;
    const given = f.get("e", "execute");
    const typed = !io.in && given === undefined && isTerminal(session, io);
    const boxes = f.has("t", "table") || (!f.has("B", "batch") && (typed || (given !== undefined && isTerminal(session, io))));
    const client = new MysqlClient(m, user, "", boxes, !typed);
    const database = f.get("D", "database") ?? f.operands[0];
    if (database) {
      const said = client.use(database);
      if (client.failed) {
        io.write(said.map((l) => ({ ...l, content: l.content.replace(" at line 1", "") })));
        return 1;
      }
    }
    if (!typed) {
      const said = client.script(given ?? io.in?.rest() ?? "");
      io.write(f.has("N", "skip-column-names") ? said.map((l) => (l.type === "output" ? { ...l, content: l.content.split("\n").slice(1).join("\n") } : l)) : said);
      return Number(client.failed);
    }
    io.write([out(m.maria
      ? `Welcome to the MariaDB monitor.  Commands end with ; or \\g.\nYour MariaDB connection id is 3\nServer version: ${m.banner} mariadb.org binary distribution\n\nCopyright (c) 2000, 2018, Oracle, MariaDB Corporation Ab and others.\n\nType 'help;' or '\\h' for help. Type '\\c' to clear the current input statement.\n`
      : `Welcome to the MySQL monitor.  Commands end with ; or \\g.\nYour MySQL connection id is 8\nServer version: ${m.version} MySQL Community Server - GPL\n\nCopyright (c) 2000, 2023, Oracle and/or its affiliates.\n\nOracle is a registered trademark of Oracle Corporation and/or its\naffiliates. Other names may be trademarks of their respective\nowners.\n\nType 'help;' or '\\h' for help. Type '\\c' to clear the current input statement.\n`)]);
    yield* statementPrompt(io, {
      prompt: (open) => (open ? "    -> " : m.maria ? `MariaDB [${client.database || "(none)"}]> ` : "mysql> "),
      command: (line) => {
        if (/^(exit|quit|\\q)\s*;?$/i.test(line)) {
          io.write([out("Bye")]);
          return "stop";
        }
        // These work without a semicolon.
        const use = line.match(/^(?:use|\\u)\s+`?([\w-]+)`?\s*;?$/i);
        if (use) io.write(client.use(use[1]));
        return use || line === "" ? "done" : null;
      },
      run: (text) => {
        io.write(client.statement(text));
        return true;
      },
      end: "^DBye",
    });
    return 0;
  });

const dump = (name: string) =>
  program(name, "Write a database as SQL statements", function* (args, session, io) {
    const c = yield* connect(name, session, io, args);
    if (!c) return 2;
    const { server: m, f } = c;
    const names = f.has("all-databases") ? m.names.filter((n) => !["information_schema", "performance_schema", "sys", "mysql"].includes(n)) : f.operands.slice(0, 1);
    if (names.length === 0) {
      io.write([err(`Usage: ${name} [OPTIONS] database [tables]\nOR     ${name} [OPTIONS] --databases [OPTIONS] DB1 [DB2 DB3...]\nOR     ${name} [OPTIONS] --all-databases [OPTIONS]\nFor more options, use ${name} --help`)]);
      return 1;
    }
    for (const n of names) {
      if (!m.has(n)) {
        io.write([err(`${name}: Got error: 1049: Unknown database '${n}' when selecting the database`)]);
        return 2;
      }
      const quote = (v: Value, column: Column) => (typeof v === "string" && !isNumber(column.type) ? `'${v.replace(/'/g, "\\'")}'` : show(v));
      const wanted = f.has("all-databases") ? [] : f.operands.slice(1);
      const tables = Object.entries(m.read(n)).filter(([t]) => wanted.length === 0 || wanted.includes(t));
      io.write([out([
        `-- ${m.maria ? "MariaDB" : "MySQL"} dump ${m.version}  Distrib ${m.version}, for Linux (x86_64)\n--\n-- Host: ${f.get("h", "host") ?? "localhost"}    Database: ${n}\n-- ------------------------------------------------------\n-- Server version\t${m.banner}\n`,
        ...(f.has("all-databases") ? [`CREATE DATABASE IF NOT EXISTS \`${n}\`;\nUSE \`${n}\`;\n`] : []),
        ...tables.map(([t, x]) => `--\n-- Table structure for table \`${t}\`\n--\n\nDROP TABLE IF EXISTS \`${t}\`;\n${createText(t, x.columns)};\n${f.has("no-data") || x.rows.length === 0 ? "" : `\n--\n-- Dumping data for table \`${t}\`\n--\n\nINSERT INTO \`${t}\` VALUES ${written(x).map((r) => `(${r.map((v, i) => quote(v, x.columns[i])).join(",")})`).join(",")};\n`}`),
        `-- Dump completed on ${new Date().toISOString().slice(0, 19).replace("T", " ")}`,
      ].join("\n"))]);
    }
    return 0;
  });

/** `mysqladmin ping`: what health checks ask. */
const admin = (name: string) =>
  program(name, "Ask or tell something to the server", function* (args, session, io) {
    const c = yield* connect(name === "mariadb-admin" ? "mysqladmin" : name, session, io, args);
    if (!c) return 1;
    const [action] = c.f.operands;
    if (action === "ping") io.write([out("mysqld is alive")]);
    else if (action === "status") io.write([out("Uptime: 120  Threads: 2  Questions: 8  Slow queries: 0  Opens: 119  Flush tables: 3  Open tables: 38  Queries per second avg: 0.066")]);
    else if (action === "version") io.write([out(`${name}  Ver ${c.server.version} for Linux on x86_64`)]);
    else {
      io.write([note(`(${name} ${action ?? ""} is not simulated here: ping, status and version are)`)]);
      return 1;
    }
    return 0;
  });

/** `healthcheck.sh --connect --innodb_initialized`, of the mariadb image. */
const healthcheck = program("healthcheck.sh", "Whether MariaDB is well", function* (_args, session) {
  return session.reach("localhost", PORT) ? 0 : 1;
});

export const mysqlPrograms: Record<string, Command> = {
  mysqld: server("mysqld"), mariadbd: server("mariadbd"), mysql: mysql("mysql"), mariadb: mysql("mariadb"), mysqldump: dump("mysqldump"), "mariadb-dump": dump("mariadb-dump"),
  mysqladmin: admin("mysqladmin"), "mariadb-admin": admin("mariadb-admin"), "healthcheck.sh": healthcheck,
};
