/** Becoming someone else: sudo and su, and who may (visudo). */
import { Command } from "@/types/types";
import { findUser, ROOT, User } from "@/lib/access";
import { shadowOf } from "@/lib/accounts";
import type { Machine } from "@/lib/machine";
import { fits, isUsable } from "@/lib/passwords";
import type { ProcessIO, Running } from "@/lib/process";
import { hasScreen } from "@/lib/screen/frame";
import type { ShellSession } from "@/lib/ShellSession";
import { parseSudoers, permission, readSudoers, rulesFor, showProblem, SudoRule } from "@/lib/sudoers";
import { newFile } from "@/lib/vfs";
import { chosenEditor, openEditor } from "./editors";
import { ask, err, info, lines, note, parseFlags } from "./util";

/** Where sudo looks for programs, whatever PATH the user has (secure_path in /etc/sudoers). */
const SECURE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const SUDOERS = "/etc/sudoers";

/** Why a password is not going to help someone who has none. */
export const noPassword = (name: string) => note(`${name} has no password, so none would be right. Set one with: sudo passwd ${name}`);

const authLog = (session: ShellSession, who: string, text: string) => session.machine.journal.write({ who, text, auth: true });

/** Run a program as someone else. */
function* runAs(session: ShellSession, io: ProcessIO, user: User, words: string[], env: Record<string, string>, cwd = session.cwd): Running {
  const saved = { user: session.user, envVars: session.envVars, cwd: session.cwd };
  Object.assign(session, { user, envVars: { ...saved.envVars, HOME: user.home, USER: user.name, LOGNAME: user.name, ...env }, cwd });
  try {
    return yield* io.interpreter.call(words, io, { functions: false });
  } finally {
    Object.assign(session, saved);
  }
}

/** Open the shell of a user until they leave it, or let it read its commands when there is no keyboard. */
export function* openShell(session: ShellSession, io: ProcessIO, user: User, login: boolean, named = login): Running {
  if (io.in || !session.interactive) return yield* runAs(session, io, user, [shellOf(session, user.shell)], {}, login && session.vfs.isDir(user.home) ? user.home : session.cwd);
  const shell = session.openShell(user, login, named);
  yield { attach: shell };
  return shell.lastExit;
}

/** The program of a user's shell, or sh where that one is missing (Alpine has no bash). */
const shellOf = (session: ShellSession, path = "/bin/sh") => {
  const name = path.split("/").pop()!;
  return session.isProgram(name) ? name : "sh";
};

const cannotLogIn = (user: User) => /\/(nologin|false)$/.test(user.shell ?? "");

/** `su`, once it is known who asks. root needs no password. */
function* become(args: string[], session: ShellSession, io: ProcessIO, asker: User): Running<number | void> {
  // A lone - means --login wherever it is.
  const f = parseFlags(args.filter((a) => a !== "-"), { bool: "lmpP", value: "cs", long: ["login", "preserve-environment"], longValue: ["command", "shell"] });
  if (f.unknown) {
    io.write([err(`su: ${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\nTry 'su --help' for more information.`)]);
    return 1;
  }
  const login = args.includes("-") || f.has("l", "login");
  const name = f.operands[0] ?? "root";
  const user = findUser(session.vfs, name);
  if (!user) {
    io.write([err(`su: user ${name} does not exist or the user entry does not contain all the required fields`)]);
    return 1;
  }
  const { tty } = session.process;
  if (asker.uid !== 0) {
    const sealed = shadowOf(session.vfs, name)?.[1];
    const typed = yield* ask(io, "Password: ", true);
    if (!isUsable(sealed) || !fits(typed ?? "", sealed)) {
      authLog(session, "su", `FAILED SU (to ${name}) ${asker.name} on ${tty}`);
      io.write([err("su: Authentication failure"), ...(isUsable(sealed) ? [] : [noPassword(name)])]);
      return 1;
    }
  }
  if (cannotLogIn(user) && f.get("s", "shell") === undefined) {
    io.write([lines(["This account is currently not available."])[0]]);
    return 1;
  }
  authLog(session, "su", `(to ${name}) ${asker.name} on ${tty}`);
  const command = f.get("c", "command");
  if (command === undefined) return yield* openShell(session, io, user, login, login || user.uid !== 0);
  return yield* runAs(session, io, user, [shellOf(session, f.get("s", "shell") ?? user.shell), "-c", command, ...f.operands.slice(1)], {}, login && session.vfs.isDir(user.home) ? user.home : session.cwd);
}

export const su: Command = {
  name: "su",
  description: "Open a shell as another user",
  execute: () => [],
  run: (args: string[], session: ShellSession, io: ProcessIO) => become(args, session, io, session.user),
};

// ---- sudo ------------------------------------------------------------------------------

const USAGE = `usage: sudo -h | -K | -k | -V
usage: sudo -v [-ABkNnS] [-g group] [-h host] [-p prompt] [-u user]
usage: sudo -l [-ABkNnS] [-g group] [-h host] [-p prompt] [-U user]
            [-u user] [command [arg ...]]
usage: sudo [-ABbEHkNnPS] [-r role] [-t type] [-C num] [-D directory]
            [-g group] [-h host] [-p prompt] [-R directory] [-T timeout]
            [-u user] [VAR=value] [-i | -s] [command [arg ...]]
usage: sudo -e [-ABkNnS] [-r role] [-t type] [-C num] [-D directory]
            [-g group] [-h host] [-p prompt] [-R directory] [-T timeout]
            [-u user] file ...`;

const LONG: Record<string, string> = { user: "u", login: "i", shell: "s", list: "l", "other-user": "U", "non-interactive": "n", stdin: "S", "reset-timestamp": "k", "remove-timestamp": "K", validate: "v", "preserve-env": "E", "set-home": "H" };

interface SudoOptions {
  flags: Set<string>;
  user: string;
  /** Whose rules -l lists. */
  other?: string;
  env: Record<string, string>;
  command: string[];
  unknown?: string;
}

const readOptions = (args: string[]): SudoOptions => {
  const o: SudoOptions = { flags: new Set(), user: "root", env: {}, command: [] };
  let i = 0;
  for (; i < args.length && /^-./.test(args[i]); i++) {
    if (args[i] === "--") {
      i++;
      break;
    }
    const [long, value] = args[i].startsWith("--") ? args[i].slice(2).split(/=(.*)/s) : [];
    const letters = long === undefined ? args[i].slice(1) : LONG[long];
    if (!letters) return { ...o, unknown: args[i] };
    for (let j = 0; j < letters.length; j++) {
      const c = letters[j];
      if (!"uUislnSkKvEH".includes(c)) return { ...o, unknown: c };
      o.flags.add(c);
      if (c !== "u" && c !== "U") continue;
      const name = value ?? (letters.slice(j + 1) || args[++i] || "");
      if (c === "u") o.user = name;
      else o.other = name;
      break;
    }
  }
  for (; /^[A-Za-z_]\w*=/.test(args[i] ?? ""); i++) o.env[args[i].slice(0, args[i].indexOf("="))] = args[i].slice(args[i].indexOf("=") + 1);
  return { ...o, command: args.slice(i) };
};

/** Who typed their password lately, and in which terminal: sudo does not ask again for 15 minutes. */
const tickets = new WeakMap<Machine, Map<string, number>>();
const FRESH = 15 * 60_000;

const ticketsOf = (session: ShellSession) => {
  const known = tickets.get(session.machine) ?? new Map<string, number>();
  tickets.set(session.machine, known);
  return { all: known, key: `${session.user.name} ${session.process.tty}` };
};

/** Make sure it is them. Returns how many wrong passwords there were when it is not, or null. */
function* prove(session: ShellSession, io: ProcessIO, flags: Set<string>): Running<string | null> {
  const { name } = session.user;
  const { all, key } = ticketsOf(session);
  if (Date.now() - (all.get(key) ?? 0) < FRESH) return null;
  const sealed = shadowOf(session.vfs, name)?.[1];
  if (flags.has("n") || !isUsable(sealed)) {
    io.write([err("sudo: a password is required"), ...(flags.has("n") ? [] : [noPassword(name)])]);
    return "a password is required";
  }
  for (let tries = 1; ; tries++) {
    const prompt = `[sudo] password for ${name}: `;
    // It asks at the terminal: standard input is for the command.
    const typed = flags.has("S") ? yield* ask(io, prompt, true) : session.process.tty === "?" ? null : ((yield { ask: { prompt, secret: true } }) ?? null);
    if (typed === null) {
      io.write([err(session.process.tty === "?" ? "sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper\nsudo: a password is required" : "sudo: no password was provided\nsudo: a password is required")]);
      return "a password is required";
    }
    if (fits(typed, sealed)) break;
    if (tries === 3) {
      io.write([err("sudo: 3 incorrect password attempts")]);
      return "3 incorrect password attempts";
    }
    io.write([info("Sorry, try again.")]);
  }
  all.set(key, Date.now());
  return null;
}

const showRule = (r: SudoRule) => `    (${[r.runas.join(", "), ...(r.groups.length > 0 ? [r.groups.join(", ")] : [])].join(" : ")}) ${r.noPassword ? "NOPASSWD: " : ""}${r.commands.join(", ")}`;

/** Do something as if the user had another PATH. */
const withPath = <T>(session: ShellSession, path: string, look: () => T): T => {
  const saved = session.envVars;
  session.envVars = { ...saved, PATH: path };
  try {
    return look();
  } finally {
    session.envVars = saved;
  }
};

/** The rules, with those of one line of the file together. */
const showRules = (rules: SudoRule[]): string[] => {
  const rows: SudoRule[] = [];
  for (const r of rules) {
    const last = rows[rows.length - 1];
    if (last?.who === r.who && last.noPassword === r.noPassword && last.runas.join() === r.runas.join() && last.groups.join() === r.groups.join()) last.commands = [...last.commands, ...r.commands];
    else rows.push({ ...r });
  }
  return rows.map(showRule);
};

/** Settings one after another, in lines of 80 columns. */
const wrapped = (settings: string[]): string[] => {
  const rows: string[] = [];
  for (const [i, s] of settings.entries()) {
    const text = s.replace(/"/g, "").replace(/:/g, "\\:") + (i < settings.length - 1 ? "," : "");
    if (rows.length > 0 && rows[rows.length - 1].length + 1 + text.length <= 80) rows[rows.length - 1] += ` ${text}`;
    else rows.push(`    ${text}`);
  }
  return rows;
};

export const sudo: Command = {
  name: "sudo",
  description: "Run a command as root, or as another user",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { vfs, user: me } = session;
    const host = session.machine.journal.hostname;
    const fail = (text: string) => {
      io.write([err(text)]);
      return 1;
    };
    const o = readOptions(args);
    const has = (letter: string) => o.flags.has(letter);
    if (o.unknown) return fail(`sudo: ${o.unknown.startsWith("--") ? `unrecognized option '${o.unknown}'` : `invalid option -- '${o.unknown}'`}\n${USAGE}`);
    const { all, key } = ticketsOf(session);
    if (has("k") || has("K")) all.delete(key);
    const nothing = o.command.length === 0 && !has("i") && !has("s") && !has("l") && !has("v");
    if (nothing) return has("k") || has("K") ? undefined : fail(USAGE);
    const target: User | undefined = o.user === "root" ? ROOT : findUser(vfs, o.user.replace(/^#/, ""));
    if (!target) return fail(`sudo: unknown user ${o.user}\nsudo: error initializing audit plugin sudoers_audit`);
    if (!vfs.exists(SUDOERS) && me.uid !== 0) return fail(`sudo: unable to open ${SUDOERS}: No such file or directory\nsudo: no valid sudoers sources found, quitting\nsudo: error initializing audit plugin sudoers_audit`);

    const { rules, problems, defaults } = readSudoers(vfs);
    io.write(problems.map((p) => info(showProblem(p))));
    const mine = rulesFor(rules, me);
    const [program, ...rest] = o.command.length > 0 ? o.command : ["/bin/bash"];
    const found = withPath(session, SECURE_PATH, () => session.whereIs(program));
    const path = found ?? program;
    const asked = [path, ...rest].join(" ");
    const about = `TTY=${session.process.tty} ; PWD=${session.cwd} ; USER=${target.name} ; COMMAND=${asked}`;
    const log = (text: string) => authLog(session, "sudo", `${me.name.padStart(8)} : ${text}`);

    if (has("l") && o.command.length === 0) {
      const other = o.other === undefined ? me : findUser(vfs, o.other);
      if (!other) return fail(`sudo: unknown user ${o.other}`);
      if (other.name !== me.name && !permission(rules, me, ROOT, "list", []).allowed) return fail(`Sorry, user ${me.name} is not allowed to execute 'list' as root on ${host}.`);
      if (me.uid !== 0 && mine.length > 0 && mine.every((r) => !r.noPassword) && (yield* prove(session, io, o.flags))) return 1;
      const theirs = rulesFor(rules, other);
      if (theirs.length === 0) {
        if (other.name === me.name) return fail(`Sorry, user ${me.name} may not run sudo on ${host}.`);
        io.write(lines([`User ${other.name} is not allowed to run sudo on ${host}.`]));
        return;
      }
      io.write(lines([...(defaults.length > 0 ? [`Matching Defaults entries for ${other.name} on ${host}:`, ...wrapped(defaults), ""] : []), `User ${other.name} may run the following commands on ${host}:`, ...showRules(theirs)]));
      return;
    }

    const { allowed, password } = has("v") ? { allowed: me.uid === 0 || mine.length > 0, password: me.uid !== 0 && !mine.some((r) => r.noPassword) } : permission(rules, me, target, path, rest);
    // Someone without a password is told no at once, instead of three times wrong.
    if (password && (allowed || isUsable(shadowOf(vfs, me.name)?.[1]))) {
      const wrong = yield* prove(session, io, o.flags);
      if (wrong) {
        log(`${wrong} ; ${about}`);
        return 1;
      }
    }
    if (!allowed) {
      if (has("l")) return 1;
      log(`${mine.length > 0 ? "command not allowed" : "user NOT in sudoers"} ; ${about}`);
      return fail(mine.length > 0 ? `Sorry, user ${me.name} is not allowed to execute '${asked}' as ${target.name} on ${host}.` : `${me.name} is not in the sudoers file.`);
    }
    if (has("v")) return;
    if (has("l")) return void io.write(lines([asked]));

    log(about);
    const noted = `pam_unix(sudo:session): session`;
    authLog(session, "sudo", `${noted} opened for user ${target.name}(uid=${target.uid}) by ${me.name}(uid=${me.uid})`);
    if (o.command.length === 0) {
      if (has("i") && cannotLogIn(target)) {
        io.write(lines(["This account is currently not available."]));
        return 1;
      }
      return yield* openShell(session, io, target, has("i"), true);
    }
    // Its shell takes the place of this one, so it cannot run inside.
    if (path === "/usr/bin/su") return yield* become(rest, session, io, target);
    try {
      if (!found && !has("i") && !has("s")) return fail(`sudo: ${program}: command not found`);
      const home = has("i") && vfs.isDir(target.home) ? target.home : session.cwd;
      return yield* runAs(session, io, target, has("i") || has("s") ? [shellOf(session, has("i") ? target.shell : session.envVars.SHELL), "-c", o.command.map((w) => w.replace(/[^\w$-]/g, "\\$&")).join(" ")] : o.command, { PATH: SECURE_PATH, SUDO_USER: me.name, ...o.env }, home);
    } finally {
      authLog(session, "sudo", `${noted} closed for user ${target.name}`);
    }
  },
};

// ---- visudo ------------------------------------------------------------------------------

const WHAT_NOW = `Options are:
  (e)dit sudoers file again
  e(x)it without saving changes to sudoers file
  (Q)uit and save changes to sudoers file (DANGER!)
`;

export const visudo: Command = {
  name: "visudo",
  description: "Edit /etc/sudoers, checking it before it is saved",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { vfs } = session;
    const f = parseFlags(args, { bool: "chqsV", value: "f", long: ["check", "quiet", "strict"], longValue: ["file"] });
    const fail = (text: string) => {
      io.write([err(text)]);
      return 1;
    };
    if (f.unknown) return fail(`visudo: ${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\nusage: visudo [-chqsV] [[-f] sudoers ]`);
    const path = session.resolvePath(f.get("f", "file") ?? f.operands[0] ?? SUDOERS);

    if (f.has("c", "check")) {
      if (!session.can(path, "r")) return fail(`visudo: unable to open ${path}: ${session.getFile(path) ? "Permission denied" : session.whyMissing(path)}`);
      const { problems, files } = readSudoers(vfs, path);
      if (problems.length === 0) return void (f.has("q", "quiet") || io.write(lines(files.map((name) => `${name}: parsed OK`))));
      if (!f.has("q", "quiet")) io.write(problems.map((p) => err(showProblem(p))));
      return 1;
    }

    if (session.user.uid !== 0) return fail(`visudo: ${path}: Permission denied`);
    if (io.in !== null || !hasScreen(io)) return fail("visudo: the output is not a terminal");
    const before = vfs.stat(path)?.content;
    const copy = `${path}.tmp`;
    vfs.put(copy, newFile("", before ?? "", "root", "-rwx------"));
    const save = (text: string) => {
      if (before === undefined) vfs.put(path, newFile("", text, "root", "-r--r-----"));
      else vfs.writeFile(path, text);
    };
    try {
      for (;;) {
        yield* openEditor(session, chosenEditor(session, session.envVars.SUDO_EDITOR), copy);
        const text = vfs.stat(copy)?.content ?? "";
        if (text === (before ?? "")) return void io.write([info(`visudo: ${copy} unchanged`)]);
        const { problems } = parseSudoers(text, path);
        if (problems.length === 0) return save(text);
        io.write(problems.map((p) => err(showProblem(p))));
        for (let answer = ""; answer !== "e"; ) {
          answer = ((yield { ask: { prompt: "What now? " } }) ?? "x").trim()[0] ?? "";
          if (answer === "x") return;
          if (answer === "Q") return save(text);
          if (answer !== "e") io.write(lines([WHAT_NOW]));
        }
      }
    } finally {
      vfs.remove(copy);
    }
  },
};
