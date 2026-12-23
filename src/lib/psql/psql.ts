/**
 * psql: it reads statements and backslash commands, sends the first to the
 * server and shows what it answers. This is its state and its main loop, after
 * mainloop.c and common.c of PostgreSQL 16; the backslash commands are in
 * commands.ts.
 */
import type { TerminalLine } from "@/types/types";
import { ConnectionLost, PgError, PgServer, PgSession, Waiter } from "../pg/server";
import type { Answer, Field, Report, Result } from "../pg/protocol";
import { Capture, Input, Interrupt, noteLine, ProcessIO, rawText, Running, settled } from "../process";
import { pager } from "../screen/pager";
import { hasScreen, sizeOf } from "../screen/frame";
import type { ShellSession } from "../ShellSession";
import { Incomplete, parse, SyntaxFailure } from "../syntax";
import { Catalog } from "./catalog";
import { runCommand } from "./commands";
import { draw, Table } from "./print";
import { describeReport, Verbosity } from "./report";
import { SqlScanner } from "./scan";
import { parseBoolean, printSettings, PrintSettings, PSQL_VERSION, pset, separators, Variables, versionNumber } from "./settings";

/** Where the real one would keep its socket. */
export const SOCKET_DIR = "/var/run/postgresql";
const SOCKET = `${SOCKET_DIR}/.s.PGSQL.5432`;
export const connectionProblem = (message: string) => `connection to server on socket "${SOCKET}" failed: ${message}`;

/** Types whose values go to the right: numbers and what is like them. */
const RIGHT = new Set([20, 21, 23, 26, 28, 29, 700, 701, 790, 1700, 5069]);
export const isRight = (f: Field) => RIGHT.has(f.type);

const COPY_IN = /^\s*copy\s(?:[^;'"]|'[^']*'|"[^"]*")*?\sfrom\s+(?:stdin|stdout|pstdin)\b/i;
/** Statements that open a transaction, or cannot be in one: with AUTOCOMMIT off they go as they are. */
const NO_BEGIN = /^\s*(?:abort|begin|start|commit|end|rollback|prepare\s+transaction|vacuum|cluster|(?:create|drop)\s+(?:database|tablespace)|alter\s+system|reindex\s+(?:database|system)|discard\s+all)\b/i;

/** What to do with the rows of a query, when it is not simply to print them. */
export interface How {
  /** \g FILE or |COMMAND. */
  to?: string;
  /** \g (format=csv). */
  print?: PrintSettings;
  /** \gset: the prefix. */
  gset?: string;
  gexec?: boolean;
  gdesc?: boolean;
  /** Printed by psql for itself: no title of the user, no tag. */
  title?: string;
}

/** Where output goes that is not the screen: a file, or a command that gets it all at the end. */
interface Target {
  name: string;
  file?: string;
  text: string;
}

export type Outcome = "ok" | "error" | "quit";
type IfState = "true" | "false" | "ignored" | "else-true" | "else-false";

/** Lines being read, from the keyboard or a file, and the statement they make. */
export class Feed {
  readonly scanner = new SqlScanner();
  readonly buffer = { text: "" };
  previous = "";
  lineNumber = 0;
  ifs: { state: IfState; length: number; parens: number }[] = [];

  constructor(
    readonly next: () => Running<string | null>,
    readonly file?: string,
    readonly interactive = false
  ) {}

  get active(): boolean {
    const state = this.ifs[this.ifs.length - 1]?.state;
    return state === undefined || state === "true" || state === "else-true";
  }
  reset(): void {
    this.previous = this.buffer.text || this.previous;
    this.buffer.text = "";
    this.scanner.reset();
  }
}

export class Psql {
  readonly variables = new Variables();
  readonly print: PrintSettings = printSettings();
  timing = false;
  session?: PgSession;
  /** Tables and columns, for Tab. */
  readonly catalog = new Catalog();
  /** Where results go after \o. */
  private target?: Target;
  /** The file or keyboard being read now. */
  feed?: Feed;
  /** The last error, for \errverbose. */
  lastError?: { report: Report; query: string };
  /** What \s shows: the lines typed. */
  history: string[] = [];

  constructor(
    readonly shell: ShellSession,
    readonly io: ProcessIO,
    readonly server: PgServer
  ) {}

  // ---- Output -----------------------------------------------------------------

  /** Standard output, whatever \o says. */
  say(text: string): void {
    if (text) this.io.write([rawText(text)]);
  }
  /** The place results go to: standard output, or what \o chose. */
  write(text: string): void {
    if (this.target) this.target.text += text;
    else this.say(text);
  }
  note(text: string): void {
    this.io.write([noteLine(text)]);
  }
  /** Something for the user, that `-q` leaves out. */
  tell(text: string): void {
    if (!this.variables.is("QUIET")) this.say(`${text}\n`);
  }

  private where(): string {
    return this.feed?.file ? `psql:${this.feed.file}:${this.feed.lineNumber}: ` : "";
  }
  /** An error of psql itself. */
  fail(message: string): false {
    this.io.write([rawText(`${this.where()}${this.feed?.file ? "error: " : ""}${message}\n`, "error")]);
    return false;
  }
  warn(message: string): void {
    this.stderr(`${this.where()}${this.feed?.file ? "warning: " : ""}${message}\n`);
  }
  /** Standard error, without it being a failure. */
  stderr(text: string): void {
    this.io.write([{ ...rawText(text, "error"), info: true } satisfies TerminalLine]);
  }

  /** Whether the output is the pane, where someone looks at it. */
  get onScreen(): boolean {
    return hasScreen(this.io) && this.io.in === null;
  }

  /** Show a table where results go: in the pager when it does not fit in the pane. */
  *show(table: Table, options = separators(this.print)): Running<void> {
    const screen = !this.target && this.onScreen;
    const { rows, columns } = sizeOf(this.shell);
    const { text, width } = draw(table, options, screen ? columns : 0);
    yield* this.page(text, width);
  }

  *page(text: string, width = 0): Running<void> {
    const { rows, columns } = sizeOf(this.shell);
    const height = text.split("\n").length - 1;
    const long = height >= rows && height >= this.print.pagerMinLines;
    if (this.target || !this.onScreen || this.print.pager === "off" || !(long || width > columns || this.print.pager === "always")) return this.write(text);
    const program = this.shell.envVars.PSQL_PAGER ?? this.shell.envVars.PAGER ?? "less";
    yield* pager(text, this.shell, { chop: /-\w*S|--chop/.test(program) });
  }

  /** \o, or \g with a file. Returns what is wrong, if anything. */
  open(name: string | undefined): Target | string | undefined {
    if (!name) return undefined;
    if (name.startsWith("|")) return { name, text: "" };
    const problem = this.shell.openForWrite(name, false);
    return problem ? `${name}: ${problem}` : { name, file: this.shell.resolvePath(name), text: "" };
  }
  *finish(target: Target): Running<void> {
    if (target.file) this.shell.append(target.file, target.text);
    else yield* this.runShell(target.name.slice(1), target.text);
  }
  *redirect(name: string | undefined): Running<boolean> {
    const next = this.open(name);
    yield* this.closeTarget();
    if (typeof next === "string") return this.fail(next);
    this.target = next;
    return true;
  }
  *closeTarget(): Running<void> {
    const old = this.target;
    this.target = undefined;
    if (old) yield* this.finish(old);
  }

  // ---- The shell ----------------------------------------------------------------

  /** Run a command of the shell. */
  *runShell(command: string, input?: string, out = this.io.out): Running<number> {
    try {
      const io = { ...this.io, out, in: input === undefined ? this.io.in : new Input(input) };
      const status = yield* this.io.interpreter.list(parse(command), io);
      this.shell.lastExit = status;
      return status;
    } catch (e) {
      if (!(e instanceof SyntaxFailure) && !(e instanceof Incomplete)) throw e;
      this.stderr(`sh: 1: ${e instanceof SyntaxFailure ? e.message : "Syntax error: unterminated quoted string"}\n`);
      return 2;
    }
  }

  /** What `command` prints, for backquotes. It has to end at once. */
  capture = (command: string): string => {
    const text = new Capture(this.io.out);
    const run = this.runShell(command, "", text);
    const step = run.next();
    if (!step.done) {
      run.return(0);
      this.note("Between backquotes only commands that end at once work here.");
    }
    return text.text;
  };

  // ---- The connection -------------------------------------------------------------

  /** Wait for the server, with what Ctrl+C can do meanwhile. */
  *wait<T>(promise: Promise<T>, waiter?: Waiter): Running<T> {
    let warned = false;
    for (;;) {
      try {
        return yield* settled(promise);
      } catch (e) {
        if (!(e instanceof Interrupt) || e.signal !== "INT") throw e;
        if (waiter?.giveUp) {
          this.stderr("Cancel request sent\n");
          waiter.giveUp();
        } else if (!this.server.canKill) this.note("This PostgreSQL cannot stop a query half way: wait for it to end.");
        else if (warned) {
          this.server.kill();
          this.killed = true;
        } else this.note("This PostgreSQL cannot stop a query half way. Wait for it, or press Ctrl+C again to restart the server as it was last saved, a moment ago.");
        warned = true;
      }
    }
  }
  private killed = false;

  private sayBlocked(): void {
    this.note("Waiting: another pane has a transaction open, and this PostgreSQL has one connection for all. End it there with COMMIT or ROLLBACK, or press Ctrl+C here.");
  }

  /** Returns what is wrong, if anything. */
  *connect(user: string, database: string): Running<string | null> {
    try {
      const waiter: Waiter = {};
      if (this.server.holder && this.server.holder !== this.session) this.sayBlocked();
      const before = this.session;
      const next = yield* this.wait(this.server.connect(user, database, waiter), waiter);
      this.session = next;
      if (before) yield* settled(before.close());
    } catch (e) {
      if (!(e instanceof PgError)) throw e;
      return `${connectionProblem(describeReport(e.report, "")).trimEnd()}`;
    }
    const version = (yield* settled(this.session.rows("SELECT current_setting('server_version'), version()")))[0];
    for (const [name, value] of [["DBNAME", database], ["USER", user], ["HOST", SOCKET_DIR], ["PORT", "5432"], ["ENCODING", "UTF8"], ["SERVER_VERSION_NAME", version[0]!], ["SERVER_VERSION_NUM", versionNumber(version[0]!)], ["VERSION", `PostgreSQL ${PSQL_VERSION}`]])
      this.variables.set(name, value);
    yield* settled(this.catalog.refresh(this.session));
    return null;
  }

  /** Leave: \o is closed and the transaction that was open is undone. */
  *end(): Running<void> {
    yield* this.closeTarget();
    if (this.session) yield* settled(this.session.close());
  }

  // ---- Queries ---------------------------------------------------------------------

  /** Rows psql needs for itself. Null after an error, which it has printed: whole, or only its first line. */
  *lookUp(sql: string, brief = false): Running<Result | null> {
    if (this.variables.get("ECHO_HIDDEN") !== "off") this.say(`********* QUERY **********\n${sql}\n**************************\n\n`);
    if (this.variables.get("ECHO_HIDDEN") === "noexec") return null;
    const answer = yield* this.exec(sql);
    if (!answer) return null;
    const [result] = answer.results;
    if (!result.error) return result;
    if (brief) this.fail(`${result.error.severity}:  ${result.error.message}`);
    else this.report(result.error, sql);
    return null;
  }

  /** Send something to the server. Null when there is no answer, with the reason printed. */
  *exec(sql: string, data?: string, describe = false): Running<Answer | null> {
    const { session } = this;
    if (!session) {
      this.fail("You are currently not connected to a database.");
      return null;
    }
    if (session.blocked) this.sayBlocked();
    try {
      const answer = yield* this.wait(describe ? session.describe(sql) : session.query(sql, data), session);
      this.status = answer.status;
      if (!describe && /\bpg_sleep(_for|_until)?\s*\(/i.test(sql)) this.note("This PostgreSQL runs inside the page, where pg_sleep comes back at once instead of waiting.");
      return answer;
    } catch (e) {
      if (e instanceof PgError) {
        this.report(e.report, sql);
        return null;
      }
      if (!(e instanceof ConnectionLost)) throw e;
      this.status = "I";
      this.fail("server closed the connection unexpectedly\n\tThis probably means the server terminated abnormally\n\tbefore or while processing the request.");
      this.stderr("The connection to the server was lost. Attempting reset: Succeeded.\n");
      if (this.killed) this.note("The databases are as they were last saved: check your last change.");
      this.killed = false;
      return null;
    }
  }
  /** Whether a transaction is open: I, T or E. */
  status: Answer["status"] = "I";

  report(r: Report, query: string): void {
    const isError = r.severity !== "NOTICE" && r.severity !== "WARNING" && r.severity !== "INFO" && r.severity !== "LOG";
    if (isError) {
      this.lastError = { report: r, query };
      this.variables.set("LAST_ERROR_MESSAGE", r.message);
      this.variables.set("LAST_ERROR_SQLSTATE", r.code);
    }
    const verbosity = this.variables.get("VERBOSITY") as Verbosity;
    const text = this.where() + describeReport(r, query, verbosity, this.variables.get("SHOW_CONTEXT") as "errors");
    if (isError) this.io.write([rawText(text, "error")]);
    else this.stderr(text);
  }

  private setResult(sqlstate: string, rows: string): void {
    this.variables.set("ERROR", sqlstate === "00000" ? "false" : "true");
    this.variables.set("SQLSTATE", sqlstate);
    this.variables.set("ROW_COUNT", rows);
  }

  /** Send a statement and show the answer. Returns whether it went well. */
  *send(sql: string, how: How = {}): Running<boolean> {
    const { variables } = this;
    if (variables.is("SINGLESTEP") && this.onScreen) {
      this.say(`***(Single step mode: verify command)*******************************************\n${sql}\n***(press return to proceed or enter x and return to cancel)********************\n`);
      if ((yield { ask: { prompt: "" } })?.startsWith("x")) return false;
    } else if (variables.get("ECHO") === "queries") this.say(`${sql}\n`);

    if (!variables.is("AUTOCOMMIT") && this.status === "I" && this.session && !NO_BEGIN.test(sql.replace(/^(?:\s|--.*\n|\/\*[^]*?\*\/)+/, ""))) if (!(yield* this.exec("BEGIN"))) return false;
    const rollback = variables.get("ON_ERROR_ROLLBACK");
    const guarded = this.status === "T" && (rollback === "on" || (rollback === "interactive" && this.feed?.interactive === true));
    if (guarded) yield* this.exec("SAVEPOINT pg_psql_temporary_savepoint");

    let data: string | undefined;
    let skip = false;
    if (COPY_IN.test(sql)) {
      const ready = yield* this.copyReady(sql);
      if (ready === null) return false;
      if (ready) data = yield* this.copyLines();
      // In a script, the data of a COPY that fails is not taken for statements.
      else if (!this.feed?.interactive) skip = true;
    }
    const from = performance.now();
    const answer = yield* this.exec(sql, data, how.gdesc);
    const took = performance.now() - from;
    if (!answer) {
      this.setResult("XX000", "0");
      return false;
    }
    let good = yield* this.answer(answer, sql, how);
    if (skip) yield* this.copyLines();
    if (this.timing) this.say(timeLine(took));
    for (const n of answer.notifications) this.write(`Asynchronous notification "${n.channel}"${n.payload ? ` with payload "${n.payload}"` : ""} received from server process with PID ${n.pid}.\n`);
    if (guarded) {
      // A COMMIT or a ROLLBACK took the savepoint with it.
      if (this.status === "E") yield* this.exec("ROLLBACK TO pg_psql_temporary_savepoint");
      else if (this.status === "T" && !/^\s*(?:savepoint|release|rollback)\b/i.test(sql)) yield* this.exec("RELEASE pg_psql_temporary_savepoint");
    }
    if (answer.results.some((r) => /^(?:CREATE|ALTER|DROP|SELECT INTO|SET|RESET|ROLLBACK)/.test(r.tag ?? "")) && this.status !== "E" && this.session) yield* settled(this.catalog.refresh(this.session));
    if (how.gexec && good) for (const row of answer.results.at(-1)?.rows ?? []) for (const cell of row) if (cell !== null) good = (yield* this.send(cell)) || (good && !variables.is("ON_ERROR_STOP"));
    return good;
  }

  private *answer({ results }: Answer, sql: string, how: How): Running<boolean> {
    if (how.gdesc && !results.some((r) => r.error || r.fields?.length)) {
      this.write("The command has no result, or the result has no columns.\n");
      return true;
    }
    const target = this.target;
    if (how.to !== undefined) {
      const opened = this.open(how.to);
      if (typeof opened === "string") return this.fail(opened);
      this.target = opened;
    }
    let good = true;
    for (const [i, result] of results.entries()) {
      // The notices of the next one come before this is printed.
      for (const r of [...(i === 0 ? result.notices : []), ...(results[i + 1]?.notices ?? [])]) this.report(r, sql);
      if (result.error) {
        this.report(result.error, sql);
        if (this.variables.get("ECHO") === "errors") this.stderr(`${this.where()}STATEMENT:  ${sql}\n`);
        this.setResult(result.error.code, "0");
        good = false;
        continue;
      }
      if (result.fields === undefined && result.tag === undefined) continue;
      this.setResult("00000", result.tag?.match(/ (\d+)$/)?.[1] ?? "0");
      if (i < results.length - 1 && !this.variables.is("SHOW_ALL_RESULTS")) continue;
      good = (yield* this.result(result, how)) && good;
    }
    if (how.to !== undefined) {
      const mine = this.target;
      this.target = target;
      if (mine && mine !== target) yield* this.finish(mine);
    }
    return good;
  }

  private *result(result: Result, how: How): Running<boolean> {
    const { fields, rows, tag, copied } = result;
    if (copied !== undefined) {
      this.write(copied);
      if (this.target && !how.to) this.tag(tag!);
      return true;
    }
    if (!fields) {
      this.tag(tag!);
      return true;
    }
    if (how.gdesc) return yield* this.describeColumns(fields);
    if (how.gexec) return true;
    if (how.gset !== undefined) {
      if (rows.length !== 1) return this.fail(rows.length === 0 ? "no rows returned for \\gset" : "more than one row returned for \\gset");
      for (const [i, field] of fields.entries()) {
        const value = rows[0][i];
        const problem = value === null ? this.variables.unset(how.gset + field.name) : this.variables.set(how.gset + field.name, value);
        if (problem) this.warn(`attempt to \\gset into specially treated variable "${how.gset + field.name}" ignored`);
      }
      return true;
    }
    const table: Table = { title: how.title ?? this.print.title, headers: fields.map((f) => f.name), right: fields.map(isRight), rows };
    yield* this.show(table, separators(how.print ?? this.print));
    // INSERT ... RETURNING shows its rows and says how many.
    if (/^(?:INSERT|UPDATE|DELETE|MERGE)/.test(tag ?? "")) this.tag(tag!);
    return true;
  }

  private tag(tag: string): void {
    if (this.variables.is("QUIET")) return;
    this.write(this.print.format === "html" && !this.print.tuplesOnly ? `<p>${tag}</p>\n` : `${tag}\n`);
  }

  private *describeColumns(fields: Field[]): Running<boolean> {
    const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
    const values = fields.map((f) => `(${quote(f.name)}, ${f.type}::oid, ${f.modifier})`).join(", ");
    const types = yield* this.lookUp(`SELECT name AS "Column", pg_catalog.format_type(tp, tpm) AS "Type"\nFROM (VALUES ${values}) s(name, tp, tpm)`);
    if (types) yield* this.show({ headers: ["Column", "Type"], right: [false, false], rows: types.rows });
    return types !== null;
  }

  // ---- COPY FROM STDIN ------------------------------------------------------------

  /** Whether the server would take data for this COPY. Asking for it first and failing later would be no help. */
  private *copyReady(sql: string): Running<boolean | null> {
    const inside = this.status === "T";
    if (inside) yield* this.exec("SAVEPOINT pg_psql_copy");
    const answer = yield* this.exec(sql);
    if (inside) yield* this.exec("ROLLBACK TO pg_psql_copy; RELEASE pg_psql_copy");
    if (!answer) return null;
    return answer.results[0]?.error?.code === "57014";
  }

  /** The lines after a COPY ... FROM STDIN, up to one with only \. */
  private *copyLines(): Running<string> {
    if (this.feed?.interactive) this.say("Enter data to be copied followed by a newline.\nEnd with a backslash and a period on a line by itself, or an EOF signal.\n");
    let data = "";
    for (;;) {
      const line = this.feed?.interactive ? yield { ask: { prompt: this.variables.get("PROMPT3") ?? "" } } : yield* this.feed!.next();
      if (line === null || line === undefined) return data;
      if (this.feed) this.feed.lineNumber++;
      if (line === "\\.") return data;
      data += `${line}\n`;
    }
  }

  // ---- The main loop ---------------------------------------------------------------

  private get stops(): boolean {
    return this.variables.is("ON_ERROR_STOP");
  }

  /** One line of input: runs the statements and commands that are complete. */
  *line(typed: string, feed: Feed): Running<Outcome> {
    const outer = this.feed;
    this.feed = feed;
    try {
      return yield* this.readLine(typed, feed);
    } finally {
      this.feed = outer;
    }
  }

  private *readLine(typed: string, feed: Feed): Running<Outcome> {
    feed.lineNumber++;
    let line = typed;
    if (line === "" && !feed.scanner.inQuote) return "ok";
    if (feed.interactive) {
      const said = yield* this.plainWord(line, feed);
      if (said) return said;
    } else if (this.variables.get("ECHO") === "all") this.say(`${line}\n`);

    const { buffer, scanner } = feed;
    let newline = buffer.text ? buffer.text.length + 1 : -1;
    if (buffer.text) buffer.text += "\n";
    let good = true;
    for (let at = 0; ; ) {
      const found = scanner.scan(line, at, buffer, this.variables.get);
      ({ line, at } = found);
      const { stop } = found;
      if (buffer.text.length === newline && stop !== "semicolon") buffer.text = buffer.text.slice(0, -1);
      newline = -1;
      if (stop === "semicolon" || (stop === "end" && this.variables.is("SINGLELINE") && buffer.text && scanner.prompt(false) === "-")) {
        const sql = buffer.text;
        feed.reset();
        if (feed.active) good = yield* this.send(sql);
        else if (feed.interactive) this.fail("query ignored; use \\endif or Ctrl-C to exit current \\if block");
      } else if (stop === "backslash") {
        const command = yield* runCommand(this, feed, line, at);
        at = command.at;
        good = command.result !== "error";
        if (command.result === "quit") return "quit";
        if (command.result === "send") {
          const sql = buffer.text;
          feed.reset();
          good = yield* this.send(sql, command.how);
        } else if (command.result === "edited") {
          // What came back from the editor is read as if it had been typed.
          line = buffer.text;
          at = 0;
          buffer.text = "";
          scanner.reset();
          const lines = line.replace(/\n$/, "").split("\n");
          for (const l of lines.slice(0, -1)) if ((yield* this.readLine(l, feed)) === "quit") return "quit";
          line = lines[lines.length - 1];
          if (buffer.text) buffer.text += "\n";
        }
      }
      if (!good && this.stops && !feed.interactive) return "error";
      if (stop === "end") return good ? "ok" : "error";
    }
  }

  /** help, exit and quit work without a backslash. */
  private *plainWord(line: string, feed: Feed): Running<Outcome | null> {
    const word = line.trim().replace(/;$/, "").trim().toLowerCase();
    if (!["help", "exit", "quit"].includes(word)) return null;
    if (feed.buffer.text) {
      if (feed.scanner.inQuote) this.say(word === "help" ? "" : "Use control-D to quit.\n");
      else this.say(word === "help" ? "Use \\? for help or press control-C to clear the input buffer.\n" : "Use \\q to quit.\n");
      return null;
    }
    if (word !== "help") return "quit";
    this.say(`You are using psql, the command-line interface to PostgreSQL.
Type:  \\copyright for distribution terms
       \\h for help with SQL commands
       \\? for help with psql commands
       \\g or terminate with semicolon to execute query
       \\q to quit
`);
    return "ok";
  }

  /** Run all of a text. Returns the exit status psql would have. */
  *run(content: string, file?: string): Running<number> {
    const input = new Input(content);
    const feed: Feed = new Feed(function* () {
      return input.line();
    }, file);
    for (let line = input.line(); line !== null; line = input.line()) {
      const outcome = yield* this.line(line, feed);
      if (outcome === "quit") return QUIT;
      if (outcome === "error" && this.stops) return 3;
    }
    return yield* this.finishFeed(feed);
  }

  /** The file ended: a last statement does not need its semicolon. */
  private *finishFeed(feed: Feed): Running<number> {
    const outer = this.feed;
    this.feed = feed;
    try {
      let good = true;
      if (feed.buffer.text && feed.active) good = yield* this.send(feed.buffer.text);
      if (feed.ifs.length > 0) {
        this.fail("reached EOF without finding closing \\endif(s)");
        if (this.stops) return 3;
      }
      return !good && this.stops ? 3 : 0;
    } finally {
      this.feed = outer;
    }
  }

  /** \i FILE. */
  *include(path: string): Running<boolean | "quit"> {
    const file = this.shell.readForRedirect(path);
    if ("error" in file) return this.fail(`${path}: ${file.error}`);
    const status = yield* this.run(file.content, path);
    return status === QUIT ? true : status === 0;
  }

  /** \pset, and the commands that stand for one. */
  setPrint(name: string, value: string | undefined): boolean {
    const r = pset(this.print, name, value);
    if ("problem" in r) return this.fail(r.problem);
    if (r.say) this.tell(r.say);
    return true;
  }

  boolean(value: string, name: string): boolean | undefined {
    const on = parseBoolean(value);
    if (on === undefined) this.fail(`unrecognized value "${value}" for "${name}": Boolean expected`);
    return on;
  }

  // ---- The prompt ------------------------------------------------------------------

  prompt(feed: Feed): string {
    const more = feed.scanner.prompt(feed.buffer.text === "");
    const template = this.variables.get(more === "=" ? "PROMPT1" : "PROMPT2") ?? "";
    const { variables } = this;
    const root = this.session?.superuser ? "#" : ">";
    const database = variables.get("DBNAME") ?? "";
    const values: Record<string, () => string> = {
      "/": () => database,
      "~": () => (database === variables.get("USER") ? "~" : database),
      n: () => this.session?.user ?? "",
      m: () => "[local]",
      M: () => "[local]",
      ">": () => "5432",
      "#": () => root,
      p: () => "",
      R: () => (!feed.active ? "@" : more !== "=" ? more : variables.is("SINGLELINE") ? "^" : this.session ? "=" : "!"),
      x: () => (!this.session ? "?" : { I: "", T: "*", E: "!" }[this.status]),
      l: () => String(feed.lineNumber + 1),
      w: () => "",
      "%": () => "%",
    };
    return template.replace(/%(?:\[|\]|([0-7]{3})|:([\w]+):|`([^`]*)`|([^]))/g, (_, octal, name, command, c) => {
      if (octal) return String.fromCharCode(parseInt(octal, 8));
      if (name) return variables.get(name) ?? "";
      if (command) return this.capture(command).trim();
      return values[c]?.() ?? "";
    });
  }
}

/** A script that ended with \q: not a failure. */
const QUIT = -1;
export const exitStatus = (status: number) => (status === QUIT ? 0 : status);

/** "Time: 1.234 ms", and in minutes when it took more than a second. */
const timeLine = (ms: number): string => {
  const plain = `Time: ${ms.toFixed(3)} ms`;
  if (ms < 1000) return `${plain}\n`;
  const seconds = ms / 1000;
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  const clock = `${String(parts[0]).padStart(2, "0")}:${parts[1].toFixed(3).padStart(6, "0")}`;
  return seconds < 3600 ? `${plain} (${clock})\n` : `${plain} (${String(Math.floor(seconds / 3600)).padStart(2, "0")}:${clock})\n`;
};
