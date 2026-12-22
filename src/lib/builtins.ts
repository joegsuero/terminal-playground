/**
 * Commands that are part of the shell because they change it: variables,
 * control flow, `read`, `source`. Programs live in commands/linux.
 */
import { printf } from "@/commands/linux/print";
import { evaluate } from "./arith";
import { check } from "./condition";
import type { Interpreter } from "./interpreter";
import type { Job } from "./jobs";
import { jobLine } from "./ShellSession";
import { isArray, itemsOf, keysOf, textOfVar, Value, withItem } from "./variables";
import { Exit, IO, Interrupt, LoopControl, Pause, rawText, Return, Running, ShellError } from "./process";

export type Builtin = (args: string[], shell: Interpreter, io: IO) => Running<number | void>;

const NAME = /^[A-Za-z_]\w*$/;

const say = (io: IO, text: string) => io.out.write(rawText(text + "\n"));
const complain = (shell: Interpreter, io: IO, text: string) => {
  io.err.write(rawText(`${shell.where()}${text}\n`, "error"));
};

const quote = (v: string) => (/^[\w@%+=:,./-]+$/.test(v) ? v : `'${v.replace(/'/g, "'\\''")}'`);
/** A value the way `export -p` and `declare -p` print it. */
const double = (v: string) => `"${v.replace(/(["\\$`])/g, "\\$1")}"`;

/** ([0]="a" [1]="b"), the way `declare -p` prints an array. */
const listed = (v: Value) => {
  const items = itemsOf(v);
  return `(${keysOf(v).map((k, i) => `[${k}]=${double(items[i])}`).join(" ")})`;
};

const numeric = (shell: Interpreter, io: IO, name: string, arg: string | undefined, fallback: number): number => {
  if (arg === undefined) return fallback;
  if (/^-?\d+$/.test(arg)) return parseInt(arg, 10);
  complain(shell, io, `${name}: ${arg}: numeric argument required`);
  throw new Exit(2);
};

/** test and [: evaluated on words the shell already expanded. */
const condition = (name: string, args: string[], shell: Interpreter, io: IO): number => {
  try {
    return Number(!check(args.map((text) => ({ text })), shell.sh.conditionScope, false));
  } catch (e) {
    if (!(e instanceof ShellError)) throw e;
    complain(shell, io, `${name}: ${e.message}`);
    return 2;
  }
};

/** NAME or NAME=value for export, local, declare and readonly. */
const declare = (cmd: string, args: string[], shell: Interpreter, io: IO, apply: (name: string, value: string | undefined) => void): number => {
  let status = 0;
  for (const a of args) {
    const eq = a.indexOf("=");
    const append = eq > 0 && a[eq - 1] === "+";
    const name = eq === -1 ? a : a.slice(0, append ? eq - 1 : eq);
    if (!NAME.test(name)) {
      complain(shell, io, `${cmd}: \`${a}': not a valid identifier`);
      status = 1;
      continue;
    }
    const old = shell.sh.getVar(name);
    const value = eq === -1 ? undefined : (append ? textOfVar(old) ?? "" : "") + a.slice(eq + 1);
    apply(name, value);
  }
  return status;
};

/** Let time pass until the job wants to go on, and move it. */
function* turn(shell: Interpreter, job: Job): Running<void> {
  yield { wait: Math.max(0, job.due - Date.now()) };
  shell.sh.jobs.step(job);
}

/** Give a job the keyboard, as if it had been started without the `&`. */
function* foreground(shell: Interpreter, job: Job): Running {
  const { jobs } = shell.sh;
  jobs.foreground = job;
  job.state = "Running";
  try {
    // It goes on from what it was waiting for: a moment, a line, a key.
    let pause: Pause | undefined = job.pause;
    if (pause && !("ask" in pause) && !("frame" in pause)) pause = { wait: Math.max(0, job.due - Date.now()) };
    let answer = pause && (yield pause);
    while (job.state === "Running") {
      const { done, value } = job.body.next(answer);
      if (done) {
        job.state = "Done";
        job.code = value as number;
        shell.sh.machine.end(job.process.pid);
      } else {
        job.pause = value as Pause;
        answer = yield job.pause;
      }
    }
  } catch (e) {
    if (e instanceof Interrupt) jobs.kill(job, "INT");
    jobs.forget(job);
    throw e;
  } finally {
    if (jobs.foreground === job) jobs.foreground = undefined;
  }
  jobs.forget(job);
  return job.code;
}

export const builtins: Record<string, Builtin> = {
  *":"() {},
  *true() {},
  *false() {
    return 1;
  },

  *exit(args, shell, io) {
    throw new Exit(numeric(shell, io, "exit", args[0], shell.sh.lastExit) & 255);
  },
  *return(args, shell, io) {
    throw new Return(numeric(shell, io, "return", args[0], shell.sh.lastExit) & 255);
  },
  *break(args, shell, io) {
    throw new LoopControl("break", Math.max(1, numeric(shell, io, "break", args[0], 1)));
  },
  *continue(args, shell, io) {
    throw new LoopControl("continue", Math.max(1, numeric(shell, io, "continue", args[0], 1)));
  },
  *shift(args, shell, io) {
    const n = numeric(shell, io, "shift", args[0], 1);
    if (n > shell.sh.positional.length) return 1;
    shell.sh.positional = shell.sh.positional.slice(n);
  },

  *set(args, shell, io) {
    const { sh } = shell;
    if (args.length === 0) {
      const all = { ...sh.envVars, ...sh.shellVars };
      for (const name of Object.keys(all).sort()) {
        const v = all[name];
        say(io, `${name}=${isArray(v) ? listed(v) : quote(v)}`);
      }
      return;
    }
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--") {
        sh.positional = args.slice(i + 1);
        return;
      }
      if (!/^[-+]./.test(a)) {
        sh.positional = args.slice(i);
        return;
      }
      const names = [...a.slice(1)].flatMap((c) => {
        if (c !== "o") return [c];
        const long = args[++i];
        return [{ errexit: "e", nounset: "u", xtrace: "x", noglob: "f" }[long] ?? long];
      });
      for (const n of names) {
        if (a[0] === "-") sh.options.add(n);
        else sh.options.delete(n);
      }
    }
  },

  *export(args, shell, io) {
    const { sh } = shell;
    const names = args.filter((a) => !/^-/.test(a));
    if (names.length === 0) {
      for (const [k, v] of Object.entries(sh.envVars).sort()) say(io, `declare -x ${k}=${double(v)}`);
      return;
    }
    if (args.includes("-n")) {
      for (const n of names) {
        if (!(n in sh.envVars)) continue;
        const v = sh.envVars[n];
        delete sh.envVars[n];
        sh.shellVars[n] = v;
      }
      return;
    }
    return declare("export", names, shell, io, (name, value) => {
      const old = sh.getVar(name);
      delete sh.shellVars[name];
      const v = value ?? textOfVar(old);
      if (v !== undefined) sh.envVars[name] = v;
    });
  },
  *unset(args, shell, io) {
    for (const name of args) {
      if (name === "-v") continue;
      if (args[0] !== "-f") {
        const item = name.match(/^(\w+)\[(.+)\]$/);
        if (item && isArray(shell.sh.getVar(item[1]))) {
          shell.sh.setVar(item[1], withItem(shell.sh.getVar(item[1]), item[2], undefined));
          continue;
        }
        if (shell.sh.readonly.has(name)) {
          complain(shell, io, `unset: ${name}: cannot unset: readonly variable`);
          return 1;
        }
        delete shell.sh.envVars[name];
        delete shell.sh.shellVars[name];
      }
      delete shell.sh.functions[name];
    }
  },
  *local(args, shell, io) {
    if (shell.sh.locals.length === 0) {
      complain(shell, io, "local: can only be used in a function");
      return 1;
    }
    return declare("local", args.filter((a) => !a.startsWith("-")), shell, io, (name, value) => {
      shell.sh.declareLocal(name);
      shell.sh.setVar(name, value ?? "");
    });
  },
  *declare(args, shell, io) {
    const flags = args.filter((a) => a.startsWith("-")).join("");
    const names = args.filter((a) => !a.startsWith("-"));
    if (flags.includes("p") || names.length === 0) {
      let status = 0;
      for (const name of names.length ? names : Object.keys({ ...shell.sh.envVars, ...shell.sh.shellVars }).sort()) {
        const v = shell.sh.getVar(name);
        if (v === undefined) {
          complain(shell, io, `declare: ${name}: not found`);
          status = 1;
        } else if (isArray(v)) say(io, `declare ${v instanceof Map ? "-A" : "-a"} ${name}=${listed(v)}`);
        else say(io, `declare ${name in shell.sh.envVars ? "-x" : "--"} ${name}=${double(v)}`);
      }
      return status;
    }
    if (flags.includes("f")) return names.every((n) => Object.hasOwn(shell.sh.functions, n)) ? 0 : 1;
    return declare("declare", names, shell, io, (name, value) => {
      if (shell.sh.locals.length > 0) shell.sh.declareLocal(name);
      const v = value !== undefined && flags.includes("i") ? String(evaluate(value, shell.sh.arithScope)) : value;
      if (flags.includes("x")) {
        delete shell.sh.shellVars[name];
        shell.sh.envVars[name] = v ?? "";
      } else if (v !== undefined) shell.sh.setVar(name, v);
      else if (flags.includes("A") && !(shell.sh.getVar(name) instanceof Map)) shell.sh.setVar(name, new Map());
      else if (flags.includes("a") && shell.sh.getVar(name) === undefined) shell.sh.setVar(name, []);
    });
  },
  *readonly(args, shell, io) {
    return declare("readonly", args.filter((a) => !a.startsWith("-")), shell, io, (name, value) => {
      if (value !== undefined) shell.sh.setVar(name, value);
      shell.sh.readonly.add(name);
    });
  },

  *let(args, shell) {
    let n = 0;
    for (const a of args) n = evaluate(a, shell.sh.arithScope);
    return Number(n === 0);
  },
  *test(args, shell, io) {
    return condition("test", args, shell, io);
  },
  *"["(args, shell, io) {
    if (args[args.length - 1] !== "]") {
      complain(shell, io, "[: missing `]'");
      return 2;
    }
    return condition("[", args.slice(0, -1), shell, io);
  },

  *eval(args, shell, io) {
    return yield* shell.source(args.join(" "), io);
  },
  *source(args, shell, io) {
    const [path, ...rest] = args;
    if (!path) {
      complain(shell, io, "source: filename argument required");
      return 2;
    }
    const text = shell.sh.readForRedirect(path);
    if ("error" in text) {
      complain(shell, io, `${path}: ${text.error}`);
      return 1;
    }
    const saved = shell.sh.positional;
    if (rest.length > 0) shell.sh.positional = rest;
    try {
      return yield* shell.source(text.content, io);
    } catch (e) {
      if (e instanceof Return) return e.code;
      throw e;
    } finally {
      shell.sh.positional = saved;
    }
  },
  *exec(args, shell, io) {
    if (args.length === 0) return;
    throw new Exit(yield* shell.call(args, io));
  },
  *command(args, shell, io) {
    if (args[0] === "-v" || args[0] === "-V") {
      let status = 0;
      for (const name of args.slice(1)) {
        const found = shell.sh.locate(name);
        if (!found) status = 1;
        else say(io, args[0] === "-V" ? found.description : found.kind === "alias" ? `alias ${name}='${shell.sh.aliases[name]}'` : found.path ?? name);
      }
      return status;
    }
    return args.length > 0 ? yield* shell.call(args, io, { functions: false }) : undefined;
  },
  *type(args, shell, io) {
    let status = 0;
    const kindOnly = args[0] === "-t";
    for (const name of args.filter((a) => !a.startsWith("-"))) {
      const found = shell.sh.locate(name);
      if (found) say(io, kindOnly ? found.kind : found.description);
      else {
        if (!kindOnly) complain(shell, io, `type: ${name}: not found`);
        status = 1;
      }
    }
    return status;
  },

  *read(args, shell, io) {
    const { sh } = shell;
    let prompt = "";
    let rawMode = false;
    let secret = false;
    let array: string | undefined;
    const names: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (!/^-[a-zA-Z]/.test(a)) {
        names.push(a);
        continue;
      }
      for (let j = 1; j < a.length; j++) {
        if (a[j] === "r") rawMode = true;
        else if (a[j] === "s") secret = true;
        else {
          // -p, -a, -n, -t and -d take a value, glued or in the next word.
          const value = a.slice(j + 1) || (args[++i] ?? "");
          if (a[j] === "p") prompt = value;
          if (a[j] === "a") array = value;
          break;
        }
      }
    }

    let line: string | null | undefined;
    if (io.in) line = io.in.line();
    else if (sh.interactive) {
      line = yield { ask: { prompt, secret } };
      if (secret) shell.screen.write(rawText("\n"));
    } else line = null;
    if (line === null || line === undefined) {
      for (const n of names) sh.setVar(n, "");
      return 1;
    }
    if (!rawMode) line = line.replace(/\\(.)/g, "$1");

    const ifs = sh.getVar("IFS");
    const separators = typeof ifs === "string" ? ifs : " \t\n";
    const blank = [...separators].filter((c) => /\s/.test(c)).join("");
    const set = (s: string) => `[${s.replace(/[\\\]^-]/g, "\\$&")}]`;
    if (blank) line = line.replace(new RegExp(`^${set(blank)}+|${set(blank)}+$`, "g"), "");
    const visible = [...separators].filter((c) => !/\s/.test(c)).join("");
    const separator = !separators ? null : new RegExp(visible ? `${blank ? set(blank) + "*" : ""}${set(visible)}${blank ? set(blank) + "*" : ""}` : `${set(blank)}+`);

    if (array !== undefined) {
      sh.setVar(array, line === "" ? [] : separator ? line.split(separator) : [line]);
      return;
    }
    const targets = names.length > 0 ? names : ["REPLY"];
    let rest = line;
    targets.forEach((name, i) => {
      const m = i < targets.length - 1 && separator ? separator.exec(rest) : null;
      if (i < targets.length - 1) {
        sh.setVar(name, m ? rest.slice(0, m.index) : rest);
        rest = m ? rest.slice(m.index + m[0].length) : "";
      } else sh.setVar(name, rest);
    });
  },

  *trap(args, shell, io) {
    const { traps } = shell.sh;
    if (args.length === 0 || args[0] === "-p") {
      for (const [signal, command] of Object.entries(traps)) say(io, `trap -- '${command}' ${signal === "EXIT" ? signal : `SIG${signal}`}`);
      return;
    }
    const [command, ...signals] = args;
    for (const s of signals) {
      const name = s === "0" ? "EXIT" : s === "2" ? "INT" : s.replace(/^SIG/, "").toUpperCase();
      if (command === "-") delete traps[name];
      else traps[name] = command;
    }
  },

  *mapfile(args, shell, io) {
    const trim = args.includes("-t");
    const name = args.filter((a) => !a.startsWith("-"))[0] ?? "MAPFILE";
    const text = io.in ? io.in.rest() : yield* shell.typed();
    shell.sh.setVar(name, (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).map((l) => (trim ? l.replace(/\n$/, "") : l)));
  },
  *printf(args, shell, io) {
    if (args[0] !== "-v") {
      const lines = printf.execute(args, shell.sh);
      for (const line of lines) (line.type === "error" ? io.err : io.out).write(line);
      return Number(lines.some((l) => l.type === "error"));
    }
    const text = printf.execute(args.slice(2), shell.sh).map((l) => l.content).join("");
    shell.sh.arithScope.set(args[1], text);
  },

  *jobs(args, shell, io) {
    const all = shell.sh.jobs.all();
    if (args.includes("-p")) all.forEach((j) => say(io, String(j.process.pid)));
    else all.forEach((j, i) => say(io, jobLine(j, i === all.length - 1 ? "+" : i === all.length - 2 ? "-" : " ", args.includes("-l"))));
    const alive = shell.sh.jobs.alive();
    all.filter((j) => !alive.includes(j)).forEach((j) => shell.sh.jobs.forget(j));
  },
  *fg(args, shell, io) {
    const job = shell.sh.jobs.find(args[0] ?? "%+");
    if (!job || !shell.sh.jobs.alive().includes(job)) {
      complain(shell, io, `fg: ${args[0] ?? "current"}: no such job`);
      return 1;
    }
    say(io, job.command);
    return yield* foreground(shell, job);
  },
  *bg(args, shell, io) {
    const job = shell.sh.jobs.find(args[0] ?? "%+");
    if (job?.state === "Stopped") {
      say(io, `[${job.id}]+ ${job.command} &`);
      shell.sh.jobs.resume(job);
      return;
    }
    complain(shell, io, job ? `bg: job ${job.id} already in background` : `bg: ${args[0] ?? "current"}: no such job`);
    return Number(!job);
  },
  *wait(args, shell, io) {
    let code = 0;
    for (const spec of args.length > 0 ? args : shell.sh.jobs.running().map((j) => `%${j.id}`)) {
      const job = shell.sh.jobs.find(spec);
      if (!job) {
        complain(shell, io, /^\d+$/.test(spec) ? `wait: pid ${spec} is not a child of this shell` : `wait: ${spec}: no such job`);
        code = 127;
        continue;
      }
      while (job.state === "Running") yield* turn(shell, job);
      if (args.length > 0) code = job.code;
      if (!shell.sh.interactive || shell.sh.script) shell.sh.jobs.forget(job);
    }
    return code;
  },

  // Accepted so that scripts using them run; there is nothing to do here.
  *hash() {},
  *ulimit(_args, _shell, io) {
    say(io, "unlimited");
  },
};

builtins["."] = builtins.source;
builtins.readarray = builtins.mapfile;
builtins.typeset = builtins.declare;
