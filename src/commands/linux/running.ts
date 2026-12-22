/** Running a command in another way: with a time limit, less priority, or without a terminal. */
import { Interrupt, Pause, ProcessIO, Running, Screen, Sink, textOf, waitOf } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { signalName, SIGNALS } from "./processes";
import { err, info, lines, parseFlags } from "./util";

const hint = (cmd: string) => `Try '${cmd} --help' for more information.`;

/** Run what follows the options. Status 127 when it does not exist. */
const start = function* (cmd: string, argv: string[], session: ShellSession, io: ProcessIO): Running {
  if (session.isProgram(argv[0])) return yield* io.interpreter.call(argv, io, { functions: false });
  io.write([err(`${cmd}: failed to run command ‘${argv[0]}’: No such file or directory`)]);
  return 127;
};

/** Options first, then a command with its own options: parse only what is ours. */
const splitCommand = (args: string[], valued: string) => {
  let i = 0;
  while (i < args.length && /^-./.test(args[i]) && args[i] !== "--") i += args[i].length === 2 && valued.includes(args[i][1]) ? 2 : 1;
  return { own: args.slice(0, i), rest: args.slice(args[i] === "--" ? i + 1 : i) };
};

/**
 * A program that starts another in its place, like nice, is that other one from
 * then on: change its line in the table of processes. Only a job has its own.
 */
const become = (session: ShellSession, args: string[], change: { command?: string; nice?: number }) => {
  const own = session.machine.list().find((p) => p.command === args.join(" ") && p.tty === session.process.tty);
  if (own) Object.assign(own, change);
};

// ---- timeout -----------------------------------------------------------------------------

const seconds = (text: string): number | null => {
  const m = text.match(/^(\d+\.?\d*|\.\d+)([smhd]?)$/);
  return m ? Number(m[1]) * { "": 1, s: 1, m: 60, h: 3600, d: 86_400 }[m[2]]! : null;
};

/** Let something run until a moment. Returns its status, or undefined if it was still going. */
const until = function* (body: Running, end: number): Generator<Pause, number | undefined, string | null | undefined> {
  let answer: string | null | undefined;
  for (;;) {
    const step = body.next(answer);
    if (step.done) return step.value;
    const wait = waitOf(step.value as Pause);
    const left = end - Date.now();
    try {
      if (wait === undefined) answer = yield step.value as Pause;
      else {
        yield { wait: Math.max(0, Math.min(wait, left)) };
        if (wait > left) return undefined;
      }
    } catch (e) {
      // Ctrl+C is for what is running too.
      body.throw(e);
      throw e;
    }
    if (Date.now() >= end) return undefined;
  }
};

const timeout: Command = {
  name: "timeout",
  description: "Run a command, and stop it if it takes too long",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    const { own, rest } = splitCommand(args, "sk");
    const f = parseFlags(own, { bool: "vf", value: "sk", long: ["verbose", "preserve-status", "foreground"], longValue: ["signal", "kill-after"] });
    const wrong = (message: string) => {
      io.write([err(message + hint("timeout"))]);
      return 125;
    };
    if (f.unknown) return wrong(`timeout: ${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\n`);
    const [limit, ...argv] = rest;
    if (limit === undefined || argv.length === 0) return wrong("");
    const bad = [limit, f.get("k", "kill-after")].find((t) => t !== undefined && seconds(t) === null);
    if (bad !== undefined) return wrong(`timeout: invalid time interval ‘${bad}’\n`);
    const signal = signalName(f.get("s", "signal") ?? "TERM");
    if (!signal) return wrong(`timeout: ‘${f.get("s", "signal")}’: invalid signal\n`);
    const body = start("timeout", argv, session, io);
    const time = seconds(limit)! * 1000;
    const code = yield* until(body, time === 0 ? Infinity : Date.now() + time);
    if (code !== undefined) return code;
    if (f.has("v", "verbose")) io.write([info(`timeout: sending signal ${signal} to command ‘${argv[0]}’`)]);
    try {
      body.throw(new Interrupt());
    } catch (e) {
      if (!(e instanceof Interrupt)) throw e;
    }
    return signal === "KILL" || f.has("preserve-status") ? 128 + SIGNALS.indexOf(signal) : 124;
  },
};

// ---- nice, renice ------------------------------------------------------------------------

const priorities = new WeakMap<ShellSession, number>();
const bounded = (n: number) => Math.max(-20, Math.min(19, n));

const nice: Command = {
  name: "nice",
  description: "Run a command with less priority",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    const now = priorities.get(session) ?? session.process.nice ?? 0;
    if (args.length === 0) {
      io.write(lines([String(now)]));
      return 0;
    }
    // -5 is an old way to write -n 5.
    const modern = args.map((a, i) => (i === 0 && /^--?\d+$/.test(a) ? `-n${a.slice(1)}` : a));
    const { own, rest } = splitCommand(modern, "n");
    const f = parseFlags(own, { bool: "", value: "n", long: [], longValue: ["adjustment"] });
    const wrong = (message: string) => {
      io.write([err(`nice: ${message}`)]);
      return 125;
    };
    if (f.unknown) return wrong(`invalid option -- '${f.unknown}'\n${hint("nice")}`);
    const by = f.get("n", "adjustment") ?? "10";
    if (!/^[-+]?\d+$/.test(by)) return wrong(`invalid adjustment ‘${by}’`);
    if (rest.length === 0) return wrong(`a command must be given with an adjustment\n${hint("nice")}`);
    const allowed = Number(by) >= 0 || session.user.uid === 0;
    if (!allowed) io.write([info("nice: cannot set niceness: Permission denied")]);
    const wanted = allowed ? bounded(now + Number(by)) : now;
    become(session, ["nice", ...args], { command: rest.join(" "), nice: wanted });
    priorities.set(session, wanted);
    try {
      return yield* start("nice", rest, session, io);
    } finally {
      priorities.set(session, now);
    }
  },
};

const renice: Command = {
  name: "renice",
  description: "Change the priority of a process that is running",
  execute: (args, session: ShellSession) => {
    const words = args.filter((a) => a !== "-p" && a !== "--pid");
    if (words[0] === "-n" || words[0] === "--priority") words.shift();
    const [priority, ...targets] = words;
    if (priority === undefined || targets.length === 0) return [err(`renice: not enough arguments\n${hint("renice")}`)];
    if (!/^[-+]?\d+$/.test(priority)) return [err(`renice: invalid priority '${priority}'\n${hint("renice")}`)];
    return targets.flatMap((t) => {
      if (!/^\d+$/.test(t)) return [err(`renice: bad process ID value: ${t}`)];
      const p = session.machine.get(Number(t));
      if (!p) return [err(`renice: failed to get priority for ${t} (process ID): No such process`)];
      const [old, next] = [p.nice ?? 0, bounded(Number(priority))];
      if (session.user.uid !== 0 && (p.user !== session.user.name || next < old)) return [err(`renice: failed to set priority for ${t} (process ID): ${p.user !== session.user.name ? "Operation not permitted" : "Permission denied"}`)];
      p.nice = next;
      return lines([`${t} (process ID) old priority ${old}, new priority ${next}`]);
    });
  },
};

// ---- nohup, setsid -------------------------------------------------------------------------

const nohup: Command = {
  name: "nohup",
  description: "Run a command that goes on when you leave",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    if (args.length === 0) {
      io.write([err(`nohup: missing operand\n${hint("nohup")}`)]);
      return 125;
    }
    become(session, ["nohup", ...args], { command: args.join(" ") });
    let output: Sink = io.out;
    if (io.out instanceof Screen) {
      // What would go to the terminal goes to a file.
      const file = ["nohup.out", `${session.user.home}/nohup.out`].find((path) => session.openForWrite(path, true) === null);
      if (!file) {
        io.write([err(`nohup: failed to open 'nohup.out': ${session.whyMissing("nohup.out")}`)]);
        return 125;
      }
      session.setPermissions(file, "-rw-------");
      const path = session.resolvePath(file);
      io.write([info(`nohup: ignoring input and appending output to '${file}'`)]);
      output = { write: (line) => session.append(path, textOf(line)) };
    }
    const quiet: ProcessIO = { ...io, out: output, err: io.err instanceof Screen || output !== io.out ? output : io.err, write: (list) => list.forEach((l) => (l.type === "error" ? io.err : output).write(l)) };
    if (session.isProgram(args[0])) return yield* io.interpreter.call(args, quiet, { functions: false });
    io.write([err(`nohup: failed to run command '${args[0]}': No such file or directory`)]);
    return 127;
  },
};

const setsid: Command = {
  name: "setsid",
  description: "Run a command in a session of its own",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    const { rest } = splitCommand(args, "");
    if (rest.length > 0) return yield* start("setsid", rest, session, io);
    io.write([err(`setsid: no command specified\n${hint("setsid")}`)]);
    return 1;
  },
};

export const running: Record<string, Command> = { timeout, nice, renice, nohup, setsid };
