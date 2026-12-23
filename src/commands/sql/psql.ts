/** The command psql: its options, and what it runs before it asks for more. */
import type { PgServer } from "@/lib/pg/server";
import { ProcessIO, Running } from "@/lib/process";
import { exitStatus, Feed, Psql } from "@/lib/psql/psql";
import { PsqlRepl } from "@/lib/psql/repl";
import { PSQL_VERSION } from "@/lib/psql/settings";
import { commandHelp, variableHelp } from "@/lib/psql/help";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { addressOf, complain, ready, readOptions } from "./client";
import { PSQL_USAGE } from "./usage";

const SPEC = {
  bool: "abeEqsSAHtxz0lX1",
  value: "cdfvoFPRT",
  long: ["list", "no-psqlrc", "single-transaction", "echo-all", "echo-errors", "echo-queries", "echo-hidden", "quiet", "single-step", "single-line", "no-align", "csv", "html", "tuples-only", "expanded", "field-separator-zero", "record-separator-zero"],
  longValue: ["command", "dbname", "file", "set", "variable", "output", "field-separator", "pset", "record-separator", "table-attr"],
};
/** Options that stand for a \set or a \pset. */
const SETS: Record<string, [name: string, value: string]> = { a: ["ECHO", "all"], b: ["ECHO", "errors"], e: ["ECHO", "queries"], E: ["ECHO_HIDDEN", "on"], q: ["QUIET", "on"], s: ["SINGLESTEP", "on"], S: ["SINGLELINE", "on"] };
const PRINTS: Record<string, [name: string, value?: string]> = { A: ["format", "unaligned"], csv: ["format", "csv"], H: ["format", "html"], t: ["tuples_only", "on"], x: ["expanded", "on"], z: ["fieldsep_zero", "on"], 0: ["recordsep_zero", "on"], F: ["fieldsep"], R: ["recordsep"], T: ["tableattr"] };
const SHORT: Record<string, string> = {
  "echo-all": "a", "echo-errors": "b", "echo-queries": "e", "echo-hidden": "E", quiet: "q", "single-step": "s", "single-line": "S", "no-align": "A", html: "H", "tuples-only": "t", expanded: "x", "field-separator-zero": "z", "record-separator-zero": "0",
  "field-separator": "F", "record-separator": "R", "table-attr": "T", command: "c", file: "f", set: "v", variable: "v", pset: "P", output: "o", dbname: "d", list: "l", "no-psqlrc": "X", "single-transaction": "1",
};

export const psqlCommand = (server: PgServer): Command => ({
  name: "psql",
  description: "Talk to PostgreSQL: SQL, and commands that start with \\",
  ownHelp: true,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const topic = args.find((a) => /^--help=/.test(a))?.slice(7);
    const f = readOptions("psql", topic ? [] : args, SPEC, PSQL_USAGE, session, io);
    if (!f) return;
    const psql = new Psql(session, { ...io }, server);
    if (topic) return void psql.say(topic === "variables" ? variableHelp() : topic === "commands" ? commandHelp(psql) : PSQL_USAGE);
    const given = f.given.map(([name, value]): [string, string | true] => [SHORT[name] ?? name, value]);
    const has = (name: string) => given.some(([n]) => n === name);

    // The first word is the database, and the second the user.
    const words = [...f.operands];
    const database = f.get("d", "dbname") ?? words.shift();
    const user = f.get("U", "username") ?? words.shift();
    for (const extra of words) psql.stderr(`psql: warning: extra command-line argument "${extra}" ignored\n`);
    const address = addressOf(session, f, database);
    if ("problem" in address) {
      complain(io, `psql: error: ${address.problem}`);
      return 2;
    }
    if (!(yield* ready("psql", server, io))) return 2;
    const who = user ?? address.user;
    const problem = yield* psql.connect(who, has("l") ? "postgres" : (address.database ?? who));
    if (problem) {
      complain(io, `psql: error: ${problem}`);
      return 2;
    }
    // What \cd and \setenv change is its own: the shell does not see it.
    const { cwd, envVars } = session;
    session.envVars = { ...envVars };
    try {
      return yield* start(psql, session, io, given);
    } finally {
      Object.assign(session, { cwd, envVars });
      // The pane may be closing: nobody would wait for the answer.
      void psql.session?.close();
    }
  },
});

/** The options, ~/.psqlrc and what was asked for; then the keyboard. Returns the exit status. */
function* start(psql: Psql, session: ShellSession, io: ProcessIO, given: [string, string | true][]): Running<number> {
  const has = (name: string) => given.some(([n]) => n === name);
  const quiet = psql.variables.get("QUIET")!;
  psql.variables.set("QUIET", "on");
  for (const [name, value] of given) {
    const print = name === "P" ? (String(value).split(/=(.*)/s).slice(0, 2) as [string, string?]) : PRINTS[name];
    if (print && !psql.setPrint(print[0], print[1] ?? (value === true ? undefined : value))) return 1;
    const set = name === "v" ? (String(value).split(/=(.*)/s).slice(0, 2) as [string, string?]) : SETS[name];
    const wrong = set && (name === "v" && set[1] === undefined ? psql.variables.unset(set[0]) : psql.variables.set(set[0], set[1] ?? ""));
    if (wrong) {
      complain(io, `psql: error: ${wrong}`);
      return 1;
    }
  }
  if (!has("q")) psql.variables.set("QUIET", quiet);
  const output = given.filter(([n]) => n === "o").pop()?.[1];
  if (typeof output === "string" && !(yield* psql.redirect(output))) return 1;

  if (has("l")) {
    yield* psql.line("\\l", new Feed(nothing));
    return 0;
  }
  const settings = `${session.user.home}/.psqlrc`;
  if (!has("X") && session.pathExists(settings)) yield* psql.include(settings);

  const actions = given.filter(([n]) => n === "c" || n === "f") as [string, string][];
  if (actions.length > 0) return yield* act(psql, session, io, actions, has("1"));
  if (io.in) {
    const status = exitStatus(yield* psql.run(io.in.rest()));
    yield* psql.closeTarget();
    return status;
  }
  if (!io.interpreter.isLive(io)) {
    // Nobody sees a prompt: it reads until Ctrl+D.
    const feed = new Feed(function* () {
      return (yield { ask: { prompt: "" } }) ?? null;
    });
    for (let line = yield* feed.next(); line !== null; line = yield* feed.next()) if ((yield* psql.line(line, feed)) === "quit") break;
    yield* psql.closeTarget();
    return 0;
  }
  psql.tell(`psql (${PSQL_VERSION}, server ${psql.variables.get("SERVER_VERSION_NAME")})\nType "help" for help.\n`);
  yield { attach: new PsqlRepl(psql, session, io) };
  yield* psql.closeTarget();
  return 0;
}

function* nothing(): Running<string | null> {
  return null;
}

/** -c and -f, in the order they were given. */
function* act(psql: Psql, session: ShellSession, io: ProcessIO, actions: [string, string][], together: boolean): Running<number> {
  let status = 0;
  if (together) yield* psql.exec("BEGIN");
  for (const [kind, text] of actions) {
    if (kind === "f") {
      const file = text === "-" ? { content: io.in?.rest() ?? "" } : session.readForRedirect(text);
      if ("error" in file) {
        complain(io, `psql: error: ${text}: ${file.error}`);
        status = 1;
      } else status = exitStatus(yield* psql.run(file.content, text === "-" ? "<stdin>" : text));
    } else if (/^\s*\\/.test(text)) status = (yield* psql.line(text.trimStart(), new Feed(nothing))) === "error" ? 1 : 0;
    // Variables are not replaced here: the text goes as it is.
    else status = (yield* psql.send(text)) ? 0 : 1;
    if (status !== 0 && psql.variables.is("ON_ERROR_STOP")) break;
  }
  if (together) yield* psql.exec(status === 0 || !psql.variables.is("ON_ERROR_STOP") ? "COMMIT" : "ROLLBACK");
  yield* psql.closeTarget();
  return status;
}
