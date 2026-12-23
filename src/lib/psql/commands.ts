/** The backslash commands of psql. Those about the catalog (\d and its family) are in describe.ts. */
import { openEditor, chosenEditor } from "@/commands/linux/editors";
import { copy } from "./copy";
import { DESCRIBES, findDescribe, showSource } from "./describe";
import { commandHelp, sqlHelp, variableHelp } from "./help";
import { describeReport } from "./report";
import { connectionProblem, Feed, How, Psql, SOCKET_DIR } from "./psql";
import { Arguments, commandName } from "./scan";
import { listPset, parseBoolean, PrintSettings, pset } from "./settings";
import type { Running } from "../process";

const COPYRIGHT = `PostgreSQL Database Management System
(also known as Postgres, formerly known as Postgres95)

Portions Copyright (c) 1996-2023, PostgreSQL Global Development Group

Portions Copyright (c) 1994, The Regents of the University of California

Permission to use, copy, modify, and distribute this software and its
documentation for any purpose, without fee, and without a written agreement
is hereby granted, provided that the above copyright notice and this
paragraph and the following two paragraphs appear in all copies.

IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR
DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING
LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS
DOCUMENTATION, EVEN IF THE UNIVERSITY OF CALIFORNIA HAS BEEN ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.

THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS
ON AN "AS IS" BASIS, AND THE UNIVERSITY OF CALIFORNIA HAS NO OBLIGATIONS TO
PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.

`;

/** What the main loop does next. */
export interface Done {
  result: "ok" | "error" | "quit" | "send" | "edited";
  how?: How;
}
type Body = (psql: Psql, args: Arguments, feed: Feed, name: string) => Done["result"] | boolean | void | Done | Running<Done["result"] | boolean | void | Done>;

/** \g, \gset and the like run the last query again when there is nothing typed. */
const again = (feed: Feed) => {
  if (!feed.buffer.text.trim()) feed.buffer.text = feed.previous;
};

const setting = (name: string): Body => (psql, args) => psql.setPrint(name, args.text());
const toggle = (name: string, on: string, off: string): Body => (psql) => psql.setPrint(name, psql.print[name as "format"] === on ? off : on);

/** \g and \gx: options in parentheses, then a file. */
const go = (expanded: boolean): Body => (psql, args, feed) => {
  const print: PrintSettings = { ...psql.print, ...(expanded && { expanded: "on" as const }) };
  let to = args.file();
  if (to?.startsWith("(")) {
    const words = [to.slice(1)];
    while (words[words.length - 1] !== undefined && !words[words.length - 1].endsWith(")")) {
      const word = args.text();
      if (word === undefined) return psql.fail(`\\g: missing right parenthesis`);
      words.push(word);
    }
    for (const option of words.map((w) => w.replace(/\)$/, "")).filter(Boolean)) {
      const [, name, value] = option.match(/^([^=]*)(?:=([^]*))?$/)!;
      const r = pset(print, name, value);
      if ("problem" in r) return psql.fail(r.problem);
    }
    to = args.file();
  }
  again(feed);
  return { result: "send", how: { to, print } };
};

const echo = (write: (psql: Psql, text: string) => void): Body => (psql, args) => {
  const words: string[] = [];
  let newline = "\n";
  for (let a = args.next(); a; a = args.next()) {
    if (words.length === 0 && a.text === "-n" && !a.quoted && newline) newline = "";
    else words.push(a.text);
  }
  write(psql, words.join(" ") + newline);
};

/** Edit a text in the editor the user chose. */
function* edit(psql: Psql, text: string, line?: number): Running<string> {
  const { shell } = psql;
  const path = `/tmp/psql.edit.${shell.pid}.sql`;
  shell.createFile(path, text ? (text.endsWith("\n") ? text : `${text}\n`) : "");
  yield* openEditor(shell, chosenEditor(shell, shell.envVars.PSQL_EDITOR), path, line);
  const file = shell.readForRedirect(path);
  shell.removeItem(path);
  return "content" in file ? file.content : text;
}

const expression = (psql: Psql, args: Arguments): boolean => {
  const text = args.all().join(" ");
  const value = parseBoolean(text);
  if (value === undefined) psql.fail(`unrecognized value "${text}" for "\\if expression": Boolean expected`);
  return value ?? false;
};

const COMMANDS: Record<string, Body> = {
  // General
  q: () => "quit",
  copyright: (psql) => psql.say(COPYRIGHT),
  errverbose: (psql) => {
    const { lastError } = psql;
    if (!lastError) return psql.say("There is no previous error.\n");
    psql.fail(describeReport(lastError.report, lastError.query, "verbose", "always").trimEnd());
    return true;
  },
  g: go(false),
  gx: go(true),
  gset: (psql, args, feed) => {
    again(feed);
    return { result: "send", how: { gset: args.text() ?? "" } };
  },
  gexec: (_, _args, feed) => {
    again(feed);
    return { result: "send", how: { gexec: true } };
  },
  gdesc: (_, _args, feed) => {
    again(feed);
    return { result: "send", how: { gdesc: true } };
  },
  *watch(psql, args, feed) {
    let [seconds, times] = [2, Infinity];
    again(feed);
    const sql = feed.buffer.text;
    // Whatever happens, the query is not left waiting.
    feed.reset();
    for (const a of args.all()) {
      const [, name, value] = a.match(/^(?:([ic]\w*)=)?(.*)$/)!;
      const number = Number(value);
      if (value === "" || Number.isNaN(number) || number < 0 || (name?.startsWith("c") && !(number > 0))) return psql.fail(name?.startsWith("c") ? `\\watch: incorrect iteration count "${value}"` : `\\watch: incorrect interval value "${value}"`);
      if (name?.startsWith("c")) times = number;
      else seconds = number;
    }
    if (!sql) return psql.fail("\\watch cannot be used with an empty query");
    for (let i = 0; i < times; i++) {
      if (i > 0) yield { wait: seconds * 1000 };
      if (!(yield* psql.send(sql, { title: `${psql.print.title ? `${psql.print.title}\t` : ""}${ctime(new Date())} (every ${seconds}s)\n` }))) return false;
    }
  },

  // Help
  "?": (psql, args) => {
    const topic = args.text();
    return psql.page(topic === "variables" ? variableHelp() : commandHelp(psql));
  },
  h: (psql, args) => psql.page(sqlHelp(args.whole().replace(/;$/, ""), psql.shell.columns ?? 80)),

  // Query buffer
  p: (psql, _, feed) => psql.say(feed.buffer.text ? `${feed.buffer.text}\n` : feed.previous ? `${feed.previous}\n` : "Query buffer is empty.\n"),
  r: (psql, _, feed) => {
    feed.buffer.text = "";
    feed.scanner.reset();
    psql.tell("Query buffer reset (cleared).");
  },
  s: (psql, args) => {
    const text = psql.history.map((l) => `${l}\n`).join("");
    const file = args.text();
    if (!file) return psql.page(text);
    const problem = psql.shell.openForWrite(file, false);
    if (problem) return psql.fail(`could not save history to file "${file}": ${problem}`);
    psql.shell.createFile(file, text);
    psql.tell(`Wrote history to file "${file}".`);
  },
  *w(psql, args, feed) {
    const file = args.file();
    if (!file) return psql.fail("\\w: missing required argument");
    const text = `${feed.buffer.text || feed.previous}\n`;
    if (file.startsWith("|")) return void (yield* psql.runShell(file.slice(1), text));
    const problem = psql.shell.openForWrite(file, false);
    return problem ? psql.fail(`${file}: ${problem}`) : psql.shell.createFile(file, text);
  },
  *e(psql, args, feed) {
    if (!psql.onScreen) return psql.fail("\\e: there is no terminal to edit in");
    const [first, second] = [args.text(), args.text()];
    const line = [first, second].find((a) => /^\d+$/.test(a ?? ""));
    const file = first && first !== line ? first : undefined;
    if (file) {
      yield* openEditor(psql.shell, chosenEditor(psql.shell, psql.shell.envVars.PSQL_EDITOR), file, line === undefined ? undefined : Number(line));
      const read = psql.shell.readForRedirect(file);
      if ("error" in read) return true;
      feed.buffer.text = read.content;
    } else feed.buffer.text = yield* edit(psql, feed.buffer.text || feed.previous, line === undefined ? undefined : Number(line));
    if (!feed.buffer.text.trim()) feed.buffer.text = "";
    else psql.say(`${feed.buffer.text.trimEnd()}\n`);
    return "edited";
  },

  // Input and output
  copy: (psql, args) => copy(psql, args.whole()),
  echo: echo((psql, text) => psql.say(text)),
  qecho: echo((psql, text) => psql.write(text)),
  warn: echo((psql, text) => psql.stderr(text)),
  *i(psql, args, feed, name) {
    const file = args.text();
    if (!file) return psql.fail(`\\${name}: missing required argument`);
    const beside = name.startsWith("ir") || name === "include_relative" ? feed.file?.match(/^.*\//)?.[0] : undefined;
    const r = yield* psql.include(beside && !file.startsWith("/") ? beside + file : file);
    return r === "quit" ? true : r;
  },
  *o(psql, args) {
    return yield* psql.redirect(args.file());
  },

  // Conditional
  if: (psql, args, feed) => {
    feed.ifs.push({ state: feed.active ? (expression(psql, args) ? "true" : "false") : "ignored", length: feed.buffer.text.length, parens: feed.scanner.parens });
  },
  elif: (psql, args, feed) => {
    const top = feed.ifs[feed.ifs.length - 1];
    if (!top) return psql.fail("\\elif: no matching \\if");
    if (top.state.startsWith("else")) return psql.fail("\\elif: cannot occur after \\else");
    leaveBranch(feed);
    top.state = top.state === "false" ? (expression(psql, args) ? "true" : "false") : "ignored";
  },
  else: (psql, _, feed) => {
    const top = feed.ifs[feed.ifs.length - 1];
    if (!top) return psql.fail("\\else: no matching \\if");
    if (top.state.startsWith("else")) return psql.fail("\\else: cannot occur after \\else");
    leaveBranch(feed);
    top.state = top.state === "false" ? "else-true" : "else-false";
  },
  endif: (psql, _, feed) => {
    if (feed.ifs.length === 0) return psql.fail("\\endif: no matching \\if");
    leaveBranch(feed);
    feed.ifs.pop();
  },

  // Formatting
  a: toggle("format", "aligned", "unaligned"),
  C: setting("title"),
  f: setting("fieldsep"),
  H: toggle("format", "html", "aligned"),
  pset: (psql, args) => {
    const [name, value] = [args.text(), args.text()];
    if (name !== undefined) return psql.setPrint(name, value);
    psql.say(listPset(psql.print));
  },
  t: setting("tuples_only"),
  T: setting("tableattr"),
  x: setting("expanded"),

  // Connection
  *c(psql, args) {
    let [database, user, host, port] = args.all("name");
    const url = database?.match(/^postgres(?:ql)?:\/\/(?:([^:@/]+)(?::[^@]*)?@)?([^:/?]*)(?::(\d+))?(?:\/([^?]*))?/);
    if (url) [user, host, port, database] = [url[1], url[2], url[3], url[4]];
    const pick = (value: string | undefined, now: string) => (value === undefined || value === "-" || value === "" ? now : value);
    const { variables } = psql;
    const elsewhere = pick(host, SOCKET_DIR);
    if (![SOCKET_DIR, "localhost", "127.0.0.1"].includes(elsewhere) || pick(port, "5432") !== "5432") return psql.fail(`${unreachable(elsewhere, pick(port, "5432"))}\nPrevious connection kept`);
    const problem = yield* psql.connect(pick(user, psql.session?.user ?? variables.get("USER")!), pick(database, psql.session?.database ?? variables.get("DBNAME")!));
    if (problem) return psql.fail(`${problem}\nPrevious connection kept`);
    psql.status = "I";
    psql.tell(`You are now connected to database "${psql.session!.database}" as user "${psql.session!.user}".`);
  },
  conninfo: (psql) => psql.say(`You are connected to database "${psql.session!.database}" as user "${psql.session!.user}" via socket in "${SOCKET_DIR}" at port "5432".\n`),
  encoding: (psql, args) => {
    const name = args.text();
    if (!name) return psql.say("UTF8\n");
    return /^utf-?8$/i.test(name) || psql.fail(`${name}: invalid encoding name or conversion procedure not found`);
  },
  *password(psql, args) {
    const user = args.text("name") ?? psql.session!.user;
    const first = yield { ask: { prompt: `Enter new password for user "${user}": `, secret: true } };
    if (first === null) return;
    const second = yield { ask: { prompt: "Enter it again: ", secret: true } };
    if (first !== second) return psql.fail("Passwords didn't match.");
    psql.note("Nothing was changed: nobody asks for a password here, and yours is better kept to yourself.");
  },

  // Operating system
  cd: (psql, args) => {
    const { shell } = psql;
    const dir = args.text() ?? shell.user.home;
    if (!shell.isDirectory(dir)) return psql.fail(`\\cd: could not change directory to "${dir}": ${shell.pathExists(dir) ? "Not a directory" : shell.whyMissing(dir)}`);
    shell.setCurrentPath(shell.resolvePath(dir));
  },
  getenv: (psql, args) => {
    const [name, from] = [args.text(), args.text()];
    if (!name || !from) return psql.fail("\\getenv: missing required argument");
    const value = psql.shell.envVars[from];
    const problem = value === undefined ? null : psql.variables.set(name, value);
    return problem ? psql.fail(problem) : true;
  },
  setenv: (psql, args) => {
    const [name, value] = [args.text(), args.text()];
    if (!name) return psql.fail("\\setenv: missing required argument");
    if (name.includes("=")) return psql.fail(`\\setenv: environment variable name must not contain "="`);
    if (value === undefined) delete psql.shell.envVars[name];
    else psql.shell.envVars[name] = value;
  },
  timing: (psql, args) => {
    const value = args.text();
    const on = value === undefined ? !psql.timing : psql.boolean(value, "\\timing");
    if (on !== undefined) psql.timing = on;
    psql.tell(`Timing is ${psql.timing ? "on" : "off"}.`);
    return on !== undefined;
  },
  *"!"(psql, args) {
    const command = args.whole();
    if (!command) psql.note("For a shell, leave with \\q and come back with `psql`. \\! COMMAND runs one command.");
    else yield* psql.runShell(command);
  },

  // Variables
  *prompt(psql, args) {
    const words = args.all().filter((w) => w !== "-1");
    const name = words.pop();
    if (!name) return psql.fail("\\prompt: missing required argument");
    const value = psql.io.in ? psql.io.in.line() : yield { ask: { prompt: words.join(" ") } };
    const problem = psql.variables.set(name, value ?? "");
    return problem ? psql.fail(problem) : true;
  },
  set: (psql, args) => {
    const name = args.text();
    if (name === undefined) return psql.say(psql.variables.list());
    const values = args.all();
    const problem = psql.variables.set(name, values.join(""));
    return problem ? psql.fail(problem) : true;
  },
  unset: (psql, args) => {
    const name = args.text();
    if (!name) return psql.fail("\\unset: missing required argument");
    const problem = psql.variables.unset(name);
    return problem ? psql.fail(problem) : true;
  },
};
const ALIASES: Record<string, string> = { quit: "q", help: "h", print: "p", reset: "r", write: "w", edit: "e", include: "i", ir: "i", include_relative: "i", out: "o", connect: "c" };

/** The branch that ends leaves nothing of what it had not finished. */
const leaveBranch = (feed: Feed) => {
  const top = feed.ifs[feed.ifs.length - 1];
  if (feed.active) top.length = feed.buffer.text.length;
  else {
    feed.buffer.text = feed.buffer.text.slice(0, top.length);
    feed.scanner.parens = top.parens;
  }
};

export const unreachable = (host: string, port: string): string => {
  if (host.startsWith("/")) return connectionProblem("No such file or directory\n\tIs the server running locally and accepting connections on that socket?").replace(/"[^"]*"/, `"${host}/.s.PGSQL.${port}"`);
  if (host === "localhost" || host === "127.0.0.1") return `connection to server at "${host}" (127.0.0.1), port ${port} failed: Connection refused\n\tIs the server running on that host and accepting TCP/IP connections?`;
  return `could not translate host name "${host}" to address: Name or service not known`;
};

const DAYS = "Sun Mon Tue Wed Thu Fri Sat".split(" ");
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
/** Wed Dec 23 03:07:30 2026 */
const ctime = (d: Date) => `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2)} ${d.toTimeString().slice(0, 8)} ${d.getFullYear()}`;

export const COMMAND_NAMES = [...Object.keys(COMMANDS), "connect", "ir", ...Object.keys(DESCRIBES), "sf", "sv", "ef", "ev"].sort();

const find = (name: string): Body | undefined => {
  const known = COMMANDS[name] ?? COMMANDS[ALIASES[name]];
  if (known) return known;
  if (/^s[fv]\+?$/.test(name))
    return function* (psql, args) {
      return (yield* showSource(psql, name, args.whole())) !== false;
    };
  if (/^e[fv]$/.test(name))
    return function* (psql, args, feed) {
      const text = yield* showSource(psql, `s${name[1]}`, args.whole(), true);
      if (typeof text !== "string") return false;
      feed.buffer.text = yield* edit(psql, text);
      return true;
    };
  return findDescribe(name);
};

/** Run the command that starts at `at`, just after its backslash. */
export function* runCommand(psql: Psql, feed: Feed, line: string, at: number): Running<Done & { at: number }> {
  const { name, at: after } = commandName(line, at);
  const args = new Arguments(line, after, psql.variables.get, psql.capture, (problem) => psql.fail(problem));
  if (!feed.active && !["if", "elif", "else", "endif"].includes(name)) {
    if (feed.interactive) psql.fail(`\\${name} command ignored; use \\endif or Ctrl-C to exit current \\if block`);
    args.finish();
    return { at: args.at, result: "ok" };
  }
  const body = find(name);
  if (!body) {
    psql.fail(`invalid command \\${name}`);
    if (feed.interactive) psql.stderr("Try \\? for help.\n");
    args.all();
    args.finish();
    return { at: args.at, result: "error" };
  }
  const started = body(psql, args, feed, name);
  const answer = typeof started === "object" && "next" in started ? yield* started : started;
  const done: Done = typeof answer === "object" ? answer : { result: answer === false ? "error" : answer === true || answer === undefined ? "ok" : (answer as Done["result"]) };
  for (const extra of done.result === "error" ? (args.finish(), []) : args.finish()) psql.warn(`\\${name}: extra argument "${extra}" ignored`);
  return { ...done, result: args.broken ? "error" : done.result, at: args.at };
}
