/**
 * The database server of the SQL tab. PostgreSQL in a browser is one process
 * with one connection to one database, and here several panes use it: this
 * gives each its own session, one at a time.
 *
 * What a session has set (its user, its settings) is put back when its turn
 * comes. While one has a transaction open nobody else gets a turn. To answer in
 * another database, PostgreSQL starts again on the same files.
 */
import { Answer, decode, describe, query, Report } from "./protocol";

/** A running PostgreSQL. */
export interface Backend {
  /** Send messages and get what it answers. Fails when the process ends. */
  exec(message: Uint8Array): Promise<Uint8Array>;
  /** Its files, whole. They can still be had when it has crashed. */
  dump(): Promise<Blob>;
  close(): Promise<void>;
  /** End it in the middle of a query, if that is possible. */
  kill?(): void;
}

export interface StartOptions {
  /** The files to start on: what `dump` or `compress` gave. Without them, new ones. */
  data?: Blob;
  database: string;
}

/** The files of the server, and a database that is in them: the one it was in. */
export interface Saved {
  data: Blob;
  database: string;
}

/** Where the databases are kept for the next visit. */
export interface Store {
  load(): Promise<Saved | null>;
  save(saved: Saved): Promise<void>;
}

export interface ServerOptions {
  start(options: StartOptions): Promise<Backend>;
  compress(data: Blob): Promise<Blob>;
  store?: Store;
  /** Run on a new server, with the database it is for. */
  seed?: { database: string; sql: string };
}

/** What the server says instead of answering. */
export class PgError extends Error {
  constructor(readonly report: Report) {
    super(report.message);
  }
}
/** The process ended while it was working. */
export class ConnectionLost extends Error {}

const fatal = (code: string, message: string) => new PgError({ severity: "FATAL", code, message });
const failure = (code: string, message: string, detail?: string): Report => ({ severity: "ERROR", code, message, detail });

const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;
export const identifier = (name: string) => `"${name.replace(/"/g, '""')}"`;

const ADMIN = "postgres";
/** The database that is always there. */
const FIRST = "postgres";
/** How long the prompt has to be idle before the files are kept. */
const SAVE_AFTER = 400;

const DROP = /^\s*drop\s+database\s+(?:if\s+exists\s+)?(?:"((?:[^"]|"")+)"|([\w$]+))/i;

/** Someone who may have to wait for another session. `giveUp` ends the wait. */
export interface Waiter {
  giveUp?: () => void;
}

export class PgSession implements Waiter {
  /** Settings to put back when its turn comes. */
  settings: [name: string, value: string][] = [["application_name", "psql"]];
  role = "none";
  /** What the server said of its settings: TimeZone, DateStyle... */
  parameters: Record<string, string> = {};
  giveUp?: () => void;

  constructor(
    private readonly server: PgServer,
    readonly user: string,
    readonly database: string,
    readonly superuser: boolean
  ) {}

  /** Another session has a transaction open: a query would wait for it. */
  get blocked(): boolean {
    return this.server.holder !== undefined && this.server.holder !== this;
  }

  query(sql: string, data?: string): Promise<Answer> {
    return this.server.run(this, sql, query(sql, data));
  }

  /** The columns a query would return. */
  describe(sql: string): Promise<Answer> {
    return this.server.run(this, sql, describe(sql));
  }

  /** The rows of a query that cannot fail. */
  async rows(sql: string): Promise<(string | null)[][]> {
    const [result] = (await this.query(sql)).results;
    if (result.error) throw new PgError(result.error);
    return result.rows;
  }

  close(): Promise<void> {
    return this.server.disconnect(this);
  }
}

export class PgServer {
  private backend?: Backend;
  private starting?: Promise<void>;
  /** The database the process is in. */
  private database = FIRST;
  private readonly sessions = new Set<PgSession>();
  /** Whose settings the process has now. */
  private active?: PgSession;
  /** Who has a transaction open. */
  holder?: PgSession;
  private waiting: (() => void)[] = [];
  /** One thing at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  /** The files as they were last kept, and the place of the log they reach. */
  private kept?: Saved;
  private keptUpTo = "";
  private saving?: ReturnType<typeof setTimeout>;
  /** One save after another: compressing takes a while, and an old one must not end last. */
  private lastSave: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: ServerOptions) {}

  get running(): boolean {
    return this.backend !== undefined;
  }

  /** Whether a query that is running can be ended by force. */
  get canKill(): boolean {
    return this.backend?.kill !== undefined;
  }

  /** Start it, if it is not running. After a failure it can be tried again. */
  start(): Promise<void> {
    return (this.starting ??= this.boot().catch((e) => {
      this.starting = undefined;
      this.backend = undefined;
      throw e instanceof LoadError ? e : new LoadError(e instanceof Error ? e.message : String(e));
    }));
  }

  private async boot(): Promise<void> {
    const { store } = this.options;
    const saved = (await store?.load().catch(() => null)) ?? undefined;
    if (saved) {
      try {
        await this.open(saved.data, saved.database);
        this.kept = saved;
        this.keptUpTo = await this.logPosition();
        return;
      } catch (e) {
        // Files that do not open would lock the visitor out: start over, unless it is PostgreSQL that did not arrive.
        if (e instanceof LoadError) throw e;
      }
    }
    await this.create();
    this.saveSoon();
  }

  /** A new server, with what it is made with. */
  private async create(): Promise<void> {
    const { seed } = this.options;
    await this.open(undefined, FIRST);
    if (!seed) return;
    await this.raw(`CREATE DATABASE ${identifier(seed.database)} STRATEGY file_copy`);
    await this.moveTo(seed.database);
    await this.raw(seed.sql);
    await this.raw("VACUUM ANALYZE");
  }

  private async open(data: Blob | undefined, database: string): Promise<void> {
    if (this.closed) throw new ConnectionLost();
    this.backend = await this.options.start({ data, database });
    // Closed while it was starting.
    if (this.closed) await this.backend.close();
    this.database = database;
    this.active = undefined;
  }

  /** Go to another database: the same files, another process. */
  private async moveTo(database: string): Promise<void> {
    if (this.database === database) return;
    const data = await this.backend!.dump();
    await this.backend!.close();
    await this.open(data, database);
  }

  /** Run SQL of our own. */
  private async raw(sql: string): Promise<(string | null)[][]> {
    const { results } = decode(await this.backend!.exec(query(sql)));
    const failed = results.find((r) => r.error);
    if (failed) throw new PgError(failed.error!);
    return results.flatMap((r) => r.rows);
  }

  /** Start a session, or say why not in the server's words. */
  async connect(user: string, database: string, waiter: Waiter = {}): Promise<PgSession> {
    await this.start();
    return this.inTurn(waiter, async () => {
      await this.leave();
      const [role] = await this.raw(`SELECT rolcanlogin, rolsuper FROM pg_roles WHERE rolname = ${literal(user)}`);
      if (!role) throw fatal("28000", `role "${user}" does not exist`);
      if (role[0] !== "t") throw fatal("28000", `role "${user}" is not permitted to log in`);
      const [db] = await this.raw(`SELECT datallowconn, has_database_privilege(${literal(user)}, oid, 'CONNECT') FROM pg_database WHERE datname = ${literal(database)}`);
      if (!db) throw fatal("3D000", `database "${database}" does not exist`);
      if (db[0] !== "t") throw fatal("55000", `database "${database}" is not currently accepting connections`);
      if (db[1] !== "t") throw new PgError({ ...fatal("42501", `permission denied for database "${database}"`).report, detail: "User does not have CONNECT privilege." });
      const session = new PgSession(this, user, database, role[1] === "t");
      this.sessions.add(session);
      await this.enter(session);
      return session;
    });
  }

  disconnect(session: PgSession): Promise<void> {
    if (!this.sessions.delete(session)) return Promise.resolve();
    session.giveUp?.();
    return this.enqueue(async () => {
      if (!this.backend || this.closed) return;
      if (this.holder === session) {
        await this.raw("ROLLBACK");
        this.release();
      }
      if (this.active !== session) return;
      await this.leave();
      // Temporary tables and prepared statements are the connection's, which stays.
      if (this.sessions.size === 0) await this.raw("DISCARD ALL");
      this.saveSoon();
    }).catch(() => {
      // It died meanwhile. Whoever asks next starts it again.
    });
  }

  /** Run something for a session when its turn comes. */
  run(session: PgSession, sql: string, message: Uint8Array): Promise<Answer> {
    return this.inTurn(session, async () => {
      if (this.active !== session) {
        await this.leave();
        await this.enter(session);
      }
      const inUse = this.usersOf(sql, session);
      if (inUse) return inUse;
      const answer = decode(await this.guarded(() => this.backend!.exec(message)));
      Object.assign(session.parameters, answer.parameters);
      if (answer.status !== "I") this.holder = session;
      else {
        this.release();
        this.saveSoon();
      }
      return answer;
    });
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const done = this.queue.then(work);
    this.queue = done.catch(() => {});
    return done;
  }

  // ---- Waiting for another session ----------------------------------------------

  /**
   * Run something when no other session has a transaction open. The wait is
   * outside the queue, for whoever has it must be able to end it.
   */
  private async inTurn<T>(who: Waiter, work: () => Promise<T>): Promise<T> {
    const free = () => !this.holder || this.holder === who;
    for (;;) {
      while (!free()) {
        await new Promise<void>((done, stop) => {
          this.waiting.push(done);
          who.giveUp = () => stop(new PgError(failure("57014", "canceling statement due to user request")));
        });
        who.giveUp = undefined;
      }
      // One that was in the queue before may have opened a transaction.
      const done = await this.enqueue(async () => (free() ? { value: await work() } : null));
      if (done) return done.value;
    }
  }

  private release(): void {
    this.holder = undefined;
    for (const go of this.waiting.splice(0)) go();
  }

  /** DROP DATABASE of one that another session is in: only this server knows about them. */
  private usersOf(sql: string, session: PgSession): Answer | null {
    const [, quoted, plain] = sql.match(DROP) ?? [];
    const name = quoted?.replace(/""/g, '"') ?? plain?.toLowerCase();
    const others = name === undefined ? 0 : [...this.sessions].filter((s) => s !== session && s.database === name).length;
    if (others === 0 || session.database === name || /\bforce\b/i.test(sql)) return null;
    const detail = others === 1 ? "There is 1 other session using the database." : `There are ${others} other sessions using the database.`;
    return { results: [{ notices: [], rows: [], error: failure("55006", `database "${name}" is being accessed by other users`, detail) }], status: "I", parameters: {}, notifications: [] };
  }

  // ---- Whose turn it is ------------------------------------------------------------

  /** Take a session's settings off the process, and remember them. */
  private async leave(): Promise<void> {
    const session = this.active;
    this.active = undefined;
    if (!session) return;
    const rows = await this.raw("SELECT name, setting FROM pg_settings WHERE source = 'session' UNION ALL SELECT 'role', current_setting('role')");
    session.role = rows.pop()![1]!;
    session.settings = rows as [string, string][];
    // RESET would not do: the process has no user to go back to.
    await this.raw(`SET SESSION AUTHORIZATION ${ADMIN}; RESET ALL`);
  }

  private async enter(session: PgSession): Promise<void> {
    await this.moveTo(session.database);
    const set = [...session.settings.map(([name, value]) => `set_config(${literal(name)}, ${literal(value)}, false)`)];
    if (set.length > 0) await this.raw(`SELECT ${set.join(", ")}`);
    if (session.user !== ADMIN) await this.raw(`SET SESSION AUTHORIZATION ${identifier(session.user)}`);
    if (session.role !== "none") await this.raw(`SET ROLE ${identifier(session.role)}`);
    this.active = session;
  }

  // ---- When the process ends --------------------------------------------------------

  /** Run it, and if PostgreSQL dies of it, start it again. */
  private async guarded(work: () => Promise<Uint8Array>): Promise<Uint8Array> {
    try {
      return await work();
    } catch {
      if (this.closed) throw new ConnectionLost();
      const dead = this.backend!;
      const { database } = this;
      this.backend = undefined;
      this.release();
      // Its files are as after a power cut, which PostgreSQL can recover from. When they went with it, the last ones kept.
      const data = await dead.dump().catch(() => this.kept?.data);
      if (data) await this.open(data, FIRST);
      else await this.create();
      const [there] = await this.raw(`SELECT 1 FROM pg_database WHERE datname = ${literal(database)}`);
      if (there) await this.moveTo(database);
      throw new ConnectionLost();
    }
  }

  /** End the query that is running, and the server with it. */
  kill(): void {
    this.backend?.kill?.();
  }

  // ---- Keeping the files -----------------------------------------------------------

  private async logPosition(): Promise<string> {
    return (await this.raw("SELECT pg_current_wal_insert_lsn()"))[0][0]!;
  }

  /** Keep the files once nobody has asked for anything for a moment. */
  private saveSoon(): void {
    if (!this.options.store || this.closed) return;
    clearTimeout(this.saving);
    this.saving = setTimeout(() => void this.save(), SAVE_AFTER);
  }

  /** Keep the files now, if they changed. */
  save(): Promise<void> {
    clearTimeout(this.saving);
    return (this.lastSave = this.lastSave.then(() => this.keep()));
  }

  private async keep(): Promise<void> {
    const { store, compress } = this.options;
    if (!store) return;
    let at = "";
    let database = "";
    const files = await this.enqueue(async () => {
      if (!this.backend || this.holder) return undefined;
      if ((await this.logPosition()) === this.keptUpTo) return undefined;
      await this.raw("SELECT pg_switch_wal()");
      await this.raw("CHECKPOINT");
      at = await this.logPosition();
      ({ database } = this);
      return this.backend.dump();
    }).catch(() => undefined);
    if (!files || this.closed) return;
    const data = await compress(files).catch(() => undefined);
    if (!data || this.closed) return;
    const saved = { data, database };
    this.kept = saved;
    this.keptUpTo = at;
    await store.save(saved).catch(() => {});
  }

  /** End it for good. Nothing more is kept. */
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.saving);
    this.backend?.kill?.();
    await this.queue;
    await this.backend?.close().catch(() => {});
  }
}

/** PostgreSQL could not be loaded or started: there is no network, no WebAssembly, no memory. */
export class LoadError extends Error {}
