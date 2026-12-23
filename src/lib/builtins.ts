/**
 * Commands that are part of the shell because they change it: variables,
 * control flow, `read`, `source`. Programs live in commands/linux.
 */
import { printf } from "@/commands/linux/print";
import { evaluate } from "./arith";
import { check } from "./condition";
import type { Interpreter } from "./interpreter";
import type { Job } from "./jobs";
import { jobLine, SHELL_COMMANDS, type ShellSession } from "./ShellSession";
import { LONG_OPTIONS, optionRow, SET_OPTIONS, SHOPTS } from "./shellOptions";
import { functionText, letterFlags, quoteText, splitFields } from "./shellText";
import { isArray, itemsOf, keysOf, textOfVar, Value, withItem } from "./variables";
import { cd } from "@/commands/linux/cd";
import { strftime } from "./strftime";
import { Exit, Input, IO, Interrupt, LoopControl, Pause, rawText, Return, Running, ShellError, SIGNALS } from "./process";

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

/** Let time pass until one of the jobs wants to go on, and move it. */
function* turn(shell: Interpreter, list: Job[]): Running<void> {
  const next = list.reduce((a, b) => (b.due < a.due ? b : a));
  yield { wait: Math.max(0, next.due - Date.now()) };
  if (next.due <= Date.now()) shell.sh.jobs.step(next);
}

/** /home/user/a -> ~/a, as pushd and dirs show it. */
const shorter = (sh: ShellSession, path: string) => {
  const home = sh.envVars.HOME ?? "";
  return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
};
const stackText = (sh: ShellSession) => [sh.cwd, ...sh.dirStack].map((d) => shorter(sh, d)).join(" ");

/** cd for pushd and popd, which put their own name in its complaints. */
const go = (shell: Interpreter, io: IO, name: string, path: string): boolean => {
  const problem = cd.execute([path], shell.sh).find((l) => l.type === "error");
  if (problem) complain(shell, io, problem.content.replace("bash: cd:", `${name}:`));
  return !problem;
};

const signalTable = () => {
  const names = Object.keys(SIGNALS);
  return names.map((n, i) => `${String(SIGNALS[n]).padStart(2)}) SIG${n}${(i + 1) % 5 === 0 || i === names.length - 1 ? "\n" : "\t"}`).join("").trimEnd();
};

/** Fill the times of a format of printf, and take their arguments away. */
const withTimes = (args: string[], at: number, startedAt: number): string[] => {
  const rest = args.slice(at + 1);
  let n = 0;
  const template = args[at].replace(/%(%|\(([^)]*)\)T|[-+ 0#]*[\d*]*(?:\.[\d*]*)?[a-zA-Z])/g, (whole, all: string, format?: string) => {
    if (all === "%") return whole;
    if (format === undefined) {
      n++;
      return whole;
    }
    const [when = "-1"] = rest.splice(n, 1);
    const date = when === "-1" ? new Date() : when === "-2" ? new Date(startedAt) : new Date(Number(when) * 1000);
    return strftime(format || "%X", date).replace(/%/g, "%%").replace(/\\/g, "\\\\");
  });
  return [...args.slice(0, at), template, ...rest];
};

/** The line `declare -p` prints for a variable, or undefined when there is none. */
const declaration = (sh: ShellSession, name: string): string | undefined => {
  const v = sh.shellVars[name] ?? sh.envVars[name];
  if (v === undefined) return sh.attributes[name] || sh.readonly.has(name) ? `declare -${letterFlags(sh, name)} ${name}` : undefined;
  const letters = letterFlags(sh, name) || "-";
  // An associative array has a space before its last parenthesis.
  return `declare -${letters} ${name}=${isArray(v) ? listed(v).replace(/\)$/, v instanceof Map && v.size > 0 ? " )" : ")") : double(v)}`;
};

/** declare, local and typeset: they are one, but for where the variable lives. */
const declareAll = (cmd: "declare" | "local", args: string[], shell: Interpreter, io: IO): number => {
  const { sh } = shell;
  const flags = args.filter((a) => /^-[a-zA-Z]/.test(a)).join("").replace(/-/g, "");
  const off = args.filter((a) => /^\+[a-zA-Z]/.test(a)).join("").replace(/\+/g, "");
  const names = args.filter((a) => !/^[-+][a-zA-Z]/.test(a) && a !== "--");
  const bad = [...flags].find((c) => !"aAfFgiIlnprtux".includes(c));
  if (bad) {
    complain(shell, io, `${cmd}: -${bad}: invalid option`);
    io.err.write(rawText(`${cmd}: usage: ${cmd === "local" ? "local [option] name[=value] ..." : "declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]"}\n`, "error"));
    return 2;
  }
  if (/[fF]/.test(flags)) {
    let status = 0;
    for (const n of names.length > 0 ? names : Object.keys(sh.functions).sort()) {
      if (!Object.hasOwn(sh.functions, n)) status = 1;
      else say(io, flags.includes("F") ? (names.length > 0 ? n : `declare -f ${n}`) : functionText(n, sh.functions[n]));
    }
    return status;
  }
  if (flags.includes("p") || names.length === 0) {
    let status = 0;
    const wanted = names.length > 0 ? names : Object.keys({ ...sh.envVars, ...sh.shellVars }).filter((n) => [...flags].every((c) => c === "p" || letterFlags(sh, n).includes(c))).sort();
    for (const name of wanted) {
      const text = declaration(sh, name);
      if (text) say(io, names.length === 0 && flags === "" ? text.replace(/^declare -\S+ /, "") : text);
      else {
        complain(shell, io, `${cmd}: ${name}: not found`);
        status = 1;
      }
    }
    return status;
  }
  const inside = sh.locals.length > 0 && !flags.includes("g");
  return declare(cmd, names, shell, io, (name, value) => {
    if (inside) sh.declareLocal(name);
    const kept = [...(sh.attributes[name] ?? "")].filter((c) => !off.includes(c));
    const wants = [...flags].filter((c) => "ilun".includes(c));
    // The two cases exclude each other.
    const how = [...new Set([...kept.filter((c) => !(wants.includes("l") && c === "u") && !(wants.includes("u") && c === "l")), ...wants])].join("");
    if (how) sh.attributes[name] = how;
    else delete sh.attributes[name];
    if (flags.includes("x")) {
      const text = value ?? textOfVar(sh.shellVars[name]) ?? sh.envVars[name];
      delete sh.shellVars[name];
      if (text !== undefined) sh.envVars[name] = sh.shaped(text, how);
    } else if (how.includes("n") && value !== undefined) sh.shellVars[name] = value;
    else if (flags.includes("A") && !(sh.shellVars[name] instanceof Map)) sh.setVar(name, new Map());
    else if (flags.includes("a") && !isArray(sh.shellVars[name])) sh.setVar(name, sh.shellVars[name] === undefined ? [] : [String(sh.shellVars[name])]);
    else if (value !== undefined) sh.setVar(name, value);
    else if (cmd === "local" && inside && sh.shellVars[name] === undefined && !how) sh.shellVars[name] = "";
    if (off.includes("x") && Object.hasOwn(sh.envVars, name)) {
      sh.shellVars[name] = sh.envVars[name];
      delete sh.envVars[name];
    }
    if (flags.includes("r")) sh.readonly.add(name);
  });
};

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
        jobs.rest(job, value as Pause);
        answer = yield value as Pause;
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
      for (const name of Object.keys(sh.functions).sort()) say(io, functionText(name, sh.functions[name]));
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
      const on = a[0] === "-";
      for (const c of a.slice(1)) {
        let option = c;
        if (c === "o") {
          const long = args[++i];
          if (long === undefined) {
            for (const name of SET_OPTIONS) {
              const is = sh.options.has(LONG_OPTIONS[name] ?? name);
              say(io, on ? optionRow(name, is) : `set ${is ? "-" : "+"}o ${name}`);
            }
            return;
          }
          if (!SET_OPTIONS.includes(long)) {
            complain(shell, io, `set: ${long}: invalid option name`);
            return 2;
          }
          option = LONG_OPTIONS[long] ?? long;
        } else if (!Object.values(LONG_OPTIONS).includes(c)) {
          complain(shell, io, `set: ${a[0]}${c}: invalid option`);
          io.err.write(rawText("set: usage: set [-abefhkmnptuvxBCEHPT] [-o option-name] [--] [-] [arg ...]\n", "error"));
          return 2;
        }
        if (on) sh.options.add(option);
        else sh.options.delete(option);
      }
    }
  },

  *shopt(args, shell, io) {
    const { sh } = shell;
    const flags = args.filter((a) => /^-/.test(a)).join("");
    const names = args.filter((a) => !/^-/.test(a));
    // -o: the options of `set -o`, with the way of asking of shopt.
    const [known, set, key] = flags.includes("o") ? [SET_OPTIONS, sh.options, (n: string) => LONG_OPTIONS[n] ?? n] as const : [SHOPTS, sh.shopts, (n: string) => n] as const;
    let status = 0;
    const valid = names.filter((n) => {
      if (known.includes(n)) return true;
      complain(shell, io, `shopt: ${n}: invalid shell option name`);
      status = 1;
      return false;
    });
    const change = flags.includes("s") || flags.includes("u");
    if (change && names.length > 0) {
      for (const n of valid) {
        if (flags.includes("s")) set.add(key(n));
        else set.delete(key(n));
      }
      return status;
    }
    for (const n of names.length > 0 ? valid : known) {
      const on = set.has(key(n));
      if (change && on !== flags.includes("s")) continue;
      if (names.length > 0 && !on) status = 1;
      if (!flags.includes("q")) say(io, flags.includes("p") ? (flags.includes("o") ? `set ${on ? "-" : "+"}o ${n}` : `shopt ${on ? "-s" : "-u"} ${n}`) : optionRow(n, on));
    }
    return status;
  },

  *export(args, shell, io) {
    const { sh } = shell;
    const names = args.filter((a) => !/^-/.test(a));
    if (names.length === 0) {
      for (const k of Object.keys(sh.envVars).sort()) say(io, declaration(sh, k)!);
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
      if (/^-[vfn]$/.test(name)) continue;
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
        const target = args[0] === "-n" ? name : shell.sh.targetOf(name);
        const known = shell.sh.getVar(target) !== undefined;
        delete shell.sh.envVars[target];
        delete shell.sh.shellVars[target];
        delete shell.sh.attributes[target];
        // A name that is both only loses the variable.
        if (known) continue;
      }
      delete shell.sh.functions[name];
    }
  },
  *local(args, shell, io) {
    if (shell.sh.locals.length === 0) {
      complain(shell, io, "local: can only be used in a function");
      return 1;
    }
    return declareAll("local", args, shell, io);
  },
  *declare(args, shell, io) {
    return declareAll("declare", args, shell, io);
  },
  *readonly(args, shell, io) {
    const { sh } = shell;
    const names = args.filter((a) => !a.startsWith("-"));
    if (names.length === 0) {
      for (const n of [...sh.readonly].sort()) say(io, declaration(sh, n) ?? `declare -r ${n}`);
      return;
    }
    return declare("readonly", names, shell, io, (name, value) => {
      if (value !== undefined) sh.setVar(name, value);
      sh.readonly.add(name);
    });
  },

  *let(args, shell, io) {
    if (args.length === 0) {
      complain(shell, io, "let: expression expected");
      return 1;
    }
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
    let i = 0;
    for (; /^-[acl]/.test(args[i] ?? ""); i++) if (args[i].endsWith("a")) i++;
    const command = args.slice(i);
    if (command.length === 0) return;
    const { sh } = shell;
    if (!command[0].includes("/") && !sh.isProgram(command[0])) {
      complain(shell, io, `exec: ${command[0]}: not found`);
      // A script ends there; whoever is typing keeps the shell.
      if (sh.script && !sh.shopts.has("execfail")) throw new Exit(127);
      return 127;
    }
    throw new Exit(yield* shell.call(command, io, { functions: false }));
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
  *builtin(args, shell, io) {
    if (args.length === 0) return;
    if (Object.hasOwn(builtins, args[0]) || SHELL_COMMANDS.has(args[0])) return yield* shell.call(args, io, { functions: false });
    complain(shell, io, `builtin: ${args[0]}: not a shell builtin`);
    return 1;
  },
  *type(args, shell, io) {
    let status = 0;
    const { sh } = shell;
    const flags = args.filter((a) => a.startsWith("-")).join("");
    const kindOnly = flags.includes("t");
    for (const name of args.filter((a) => !a.startsWith("-"))) {
      const found = sh.locate(name);
      if (flags.includes("p") || flags.includes("P")) {
        const path = flags.includes("P") || found?.kind === "file" ? sh.whereIs(name) : undefined;
        if (path) say(io, path);
        else if (!found || flags.includes("P")) status = 1;
        continue;
      }
      if (found) say(io, kindOnly ? found.kind : found.kind === "function" ? `${found.description}\n${functionText(name, sh.functions[name])}` : found.description);
      if (found && flags.includes("a") && found.kind !== "file") {
        if (found.kind !== "builtin" && (Object.hasOwn(builtins, name) || SHELL_COMMANDS.has(name))) say(io, kindOnly ? "builtin" : `${name} is a shell builtin`);
        const path = sh.whereIs(name);
        if (path) say(io, kindOnly ? "file" : `${name} is ${path}`);
      }
      if (found) continue;
      if (!kindOnly) complain(shell, io, `type: ${name}: not found`);
      status = 1;
    }
    return status;
  },

  *read(args, shell, io) {
    const { sh } = shell;
    const given: Record<string, string> = {};
    const flags = new Set<string>();
    const names: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--") {
        names.push(...args.slice(i + 1));
        break;
      }
      if (!/^-./.test(a)) {
        names.push(a);
        continue;
      }
      for (let j = 1; j < a.length; j++) {
        if ("rse".includes(a[j])) flags.add(a[j]);
        else if ("adnNptui".includes(a[j])) {
          // They take a value, glued or in the next word.
          given[a[j]] = a.slice(j + 1) || (args[++i] ?? "");
          break;
        } else {
          complain(shell, io, `read: -${a[j]}: invalid option`);
          io.err.write(rawText("read: usage: read [-ers] [-a array] [-d delim] [-i text] [-n nchars] [-N nchars] [-p prompt] [-t timeout] [-u fd] [name ...]\n", "error"));
          return 2;
        }
      }
    }
    const refuse = (text: string) => {
      complain(shell, io, `read: ${text}`);
      return 1;
    };
    const wrong = names.find((n) => !NAME.test(n) && !/^\w+\[.+\]$/.test(n));
    if (wrong !== undefined) return refuse(`\`${wrong}': not a valid identifier`);
    const exact = given.N !== undefined;
    const count = given.N ?? given.n;
    if (count !== undefined && !/^\d+$/.test(count)) return refuse(`${count}: invalid number`);
    if (given.t !== undefined && !/^\d*\.?\d*$/.test(given.t)) return refuse(`${given.t}: invalid timeout specification`);
    const wait = given.t === undefined ? undefined : Number(given.t) * 1000;

    let source = io.in;
    if (given.u !== undefined) {
      const fd = given.u === "0" ? io.in : io.fds?.[Number(given.u)];
      if (fd === undefined || (fd !== null && !(fd instanceof Input))) return refuse(`${given.u}: invalid file descriptor: Bad file descriptor`);
      source = fd as Input | null;
    }
    // -t 0 only asks whether there is something to read.
    if (wait === 0) return Number(!source || source.ended);

    const end = exact ? "\0\0" : given.d === undefined ? "\n" : given.d === "" ? "\0" : given.d[0];
    let line = "";
    let status = 0;
    if (source) {
      // A backslash at the end of a line joins it to the next one.
      for (let more = true; more; ) {
        const got = source.upTo(end, count === undefined ? undefined : Number(count) - line.length);
        if (!got || !got.whole) status = 1;
        line += got?.text ?? "";
        more = !flags.has("r") && count === undefined && status === 0 && /(^|[^\\])(\\\\)*\\$/.test(line);
        if (more) line = line.slice(0, -1);
      }
    } else if (sh.interactive) {
      const secret = flags.has("s");
      const typed = yield { ask: { prompt: given.p ?? "", secret, ...(count !== undefined && { chars: Number(count) }) }, ...(wait !== undefined && { wait }) };
      // Enter was not shown, so the line is still open.
      if (secret && count === undefined && typed !== undefined) shell.screen.write(rawText("\n"));
      if (typed === null || typed === undefined) status = typed === undefined ? 142 : 1;
      line = typed ?? "";
    } else status = 1;

    // What a backslash protects is neither a separator nor a space to trim.
    const kept: string[] = [];
    if (!flags.has("r")) line = line.replace(/\\([^])/g, (_, c: string) => `\u0001${kept.push(c) - 1}\u0002`);
    // eslint-disable-next-line no-control-regex
    const whole = (s: string) => s.replace(/\u0001(\d+)\u0002/g, (_, n) => kept[Number(n)]);
    const set = (name: string, value: string) => sh.arithScope.set(name, whole(value));
    const ifs = textOfVar(sh.getVar("IFS")) ?? " \t\n";
    if (given.a !== undefined) {
      const words = splitFields(line, ifs).filter((w): w is string => w !== null);
      sh.setVar(given.a, line === "" ? [] : words.map(whole));
      return status;
    }
    if (names.length === 0 || exact) {
      set(names[0] ?? "REPLY", line);
      for (const n of names.slice(1)) sh.setVar(n, "");
      return status;
    }
    const blank = [...ifs].filter((c) => /[ \t\n]/.test(c)).join("");
    const trim = (s: string) => {
      let [from, to] = [0, s.length];
      while (from < to && blank.includes(s[from])) from++;
      while (to > from && blank.includes(s[to - 1])) to--;
      return s.slice(from, to);
    };
    let rest = trim(line);
    names.forEach((name, i) => {
      const at = i < names.length - 1 ? [...rest].findIndex((c) => ifs.includes(c)) : -1;
      if (at < 0) {
        // The last one takes all that is left, but for one separator at its end.
        const fields = splitFields(rest, ifs);
        set(name, fields.length === 2 && fields[1] === null ? fields[0] ?? "" : rest);
        rest = "";
        return;
      }
      set(name, rest.slice(0, at));
      rest = rest.slice(at);
      // Spaces around one separator go with it.
      rest = trim(rest);
      if (rest !== "" && ifs.includes(rest[0])) rest = trim(rest.slice(1));
    });
    return status;
  },

  *getopts(args, shell, io) {
    const { sh } = shell;
    const [spec, name, ...given] = args;
    if (name === undefined) {
      complain(shell, io, "getopts: usage: getopts optstring name [arg ...]".replace("getopts: ", ""));
      return 2;
    }
    const words = given.length > 0 ? given : sh.positional;
    const silent = spec.startsWith(":");
    const index = Math.max(1, Number(textOfVar(sh.getVar("OPTIND")) ?? 1) || 1);
    // Where in a word like -abc it is. A new OPTIND starts again.
    if (sh.optionAt.index !== index) sh.optionAt = { index, at: 1 };
    const word = words[index - 1];
    const done = (next: number) => {
      sh.setVar("OPTIND", String(next));
      sh.optionAt = { index: next, at: 1 };
    };
    if (word === undefined || !/^-./.test(word) || word === "--") {
      if (word === "--") done(index + 1);
      sh.setVar(name, "?");
      return 1;
    }
    const letter = word[sh.optionAt.at];
    const at = spec.indexOf(letter);
    const last = sh.optionAt.at === word.length - 1;
    delete sh.shellVars.OPTARG;
    if (at < 0 || letter === ":") {
      if (last) done(index + 1);
      else sh.optionAt.at++;
      sh.setVar(name, "?");
      if (silent) sh.setVar("OPTARG", letter);
      else if (sh.getVar("OPTERR") !== "0") io.err.write(rawText(`${sh.script ?? "bash"}: illegal option -- ${letter}\n`, "error"));
      return 0;
    }
    if (spec[at + 1] !== ":") {
      if (last) done(index + 1);
      else sh.optionAt.at++;
      sh.setVar(name, letter);
      return 0;
    }
    const value = last ? words[index] : word.slice(sh.optionAt.at + 1);
    done(index + (last && value !== undefined ? 2 : 1));
    if (value === undefined) {
      sh.setVar(name, silent ? ":" : "?");
      if (silent) sh.setVar("OPTARG", letter);
      else io.err.write(rawText(`${sh.script ?? "bash"}: option requires an argument -- ${letter}\n`, "error"));
      return 0;
    }
    sh.setVar(name, letter);
    sh.setVar("OPTARG", value);
    return 0;
  },

  *pushd(args, shell, io) {
    const { sh } = shell;
    const stay = args[0] === "-n";
    const [target] = stay ? args.slice(1) : args;
    const all = [sh.cwd, ...sh.dirStack];
    if (target === undefined || /^[-+]\d+$/.test(target)) {
      if (all.length === 1) {
        complain(shell, io, target === undefined ? "pushd: no other directory" : "pushd: directory stack empty");
        return 1;
      }
      const n = target === undefined ? 1 : target[0] === "+" ? Number(target) : all.length - 1 + Number(target);
      if (n < 0 || n >= all.length) {
        complain(shell, io, `pushd: ${target}: directory stack index out of range`);
        return 1;
      }
      // Without a number the first two change places; with one, the whole list turns.
      const turned = target === undefined ? [all[1], all[0], ...all.slice(2)] : [...all.slice(n), ...all.slice(0, n)];
      if (!stay && !go(shell, io, "pushd", turned[0])) return 1;
      sh.dirStack = turned.slice(1);
    } else if (stay) sh.dirStack = [sh.resolvePath(target), ...sh.dirStack];
    else {
      const before = sh.cwd;
      if (!go(shell, io, "pushd", target)) return 1;
      sh.dirStack = [before, ...sh.dirStack];
    }
    say(io, stackText(sh));
  },
  *popd(args, shell, io) {
    const { sh } = shell;
    const stay = args[0] === "-n";
    const [target = "+0"] = stay ? args.slice(1) : args;
    if (sh.dirStack.length === 0) {
      complain(shell, io, "popd: directory stack empty");
      return 1;
    }
    const n = target[0] === "-" ? sh.dirStack.length + Number(target) : Number(target);
    if (!/^[-+]\d+$/.test(target) || n < 0 || n > sh.dirStack.length) {
      complain(shell, io, /^[-+]\d+$/.test(target) ? `popd: ${target}: directory stack index out of range` : `popd: ${target}: invalid argument`);
      return 1;
    }
    if (n > 0 || stay) sh.dirStack = sh.dirStack.filter((_, i) => i !== Math.max(0, n - 1));
    else {
      if (!go(shell, io, "popd", sh.dirStack[0])) return 1;
      sh.dirStack = sh.dirStack.slice(1);
    }
    say(io, stackText(sh));
  },
  *dirs(args, shell, io) {
    const { sh } = shell;
    const flags = args.filter((a) => /^-[a-z]/.test(a)).join("");
    if (flags.includes("c")) {
      sh.dirStack = [];
      return;
    }
    const all = [sh.cwd, ...sh.dirStack].map((d) => (flags.includes("l") ? d : shorter(sh, d)));
    const index = args.find((a) => /^[-+]\d+$/.test(a));
    if (index !== undefined) {
      const n = index[0] === "+" ? Number(index) : all.length - 1 + Number(index);
      if (all[n] === undefined) {
        complain(shell, io, `dirs: ${index.slice(1)}: directory stack index out of range`);
        return 1;
      }
      say(io, all[n]);
    } else if (flags.includes("v")) all.forEach((d, i) => say(io, `${String(i).padStart(2)}  ${d}`));
    else say(io, all.join(flags.includes("p") ? "\n" : " "));
  },

  *trap(args, shell, io) {
    const { traps } = shell.sh;
    const names = ["EXIT", ...Object.keys(SIGNALS)];
    const known = (s: string) => {
      const name = /^\d+$/.test(s) ? names.find((n) => (SIGNALS[n] ?? 0) === Number(s)) : s.toUpperCase().replace(/^SIG/, "");
      return name && (names.includes(name) || ["ERR", "DEBUG", "RETURN"].includes(name)) ? name : undefined;
    };
    if (args[0] === "-l") {
      say(io, signalTable());
      return;
    }
    const shown = (name: string) => (["EXIT", "ERR", "DEBUG", "RETURN"].includes(name) ? name : `SIG${name}`);
    const order = (n: string) => (n === "EXIT" ? 0 : SIGNALS[n] ?? 100);
    let status = 0;
    const each = (list: string[], act: (name: string) => void) => {
      for (const s of list) {
        const name = known(s);
        if (name) act(name);
        else {
          complain(shell, io, `trap: ${s}: invalid signal specification`);
          status = 1;
        }
      }
      return status;
    };
    const print = (name: string) => traps[name] !== undefined && say(io, `trap -- ${quoteText(traps[name])} ${shown(name)}`);
    if (args.length === 0 || (args[0] === "-p" && args.length === 1)) {
      Object.keys(traps).sort((a, b) => order(a) - order(b)).forEach(print);
      return;
    }
    if (args[0] === "-p") return each(args.slice(1), print);
    const list = args[0] === "--" ? args.slice(1) : args;
    // With a single word it goes back to the usual, as with "-".
    if (list.length === 1) return each(list, (name) => delete traps[name]);
    const [command, ...signals] = list;
    return each(signals, (name) => {
      if (command === "-") delete traps[name];
      else traps[name] = command;
    });
  },

  *mapfile(args, shell, io) {
    const given: Record<string, string> = {};
    const names: string[] = [];
    let trim = false;
    for (let i = 0; i < args.length; i++) {
      const m = args[i].match(/^-([dnOsuCc])(.*)$/);
      if (args[i] === "-t") trim = true;
      else if (m) given[m[1]] = m[2] || (args[++i] ?? "");
      else names.push(args[i]);
    }
    const fd = given.u === undefined ? io.in : io.fds?.[Number(given.u)] ?? null;
    const text = fd instanceof Input ? fd.rest() : yield* shell.typed();
    const end = given.d === undefined ? "\n" : given.d[0] ?? "\0";
    const pieces = text.split(end).map((l, i, all) => (i < all.length - 1 && !trim ? l + end : l));
    if (pieces[pieces.length - 1] === "") pieces.pop();
    const from = Number(given.s ?? 0);
    const list = pieces.slice(from, given.n && given.n !== "0" ? from + Number(given.n) : undefined);
    const name = names[0] ?? "MAPFILE";
    const origin = Number(given.O ?? 0);
    const value = given.O === undefined ? list : list.reduce<Value | undefined>((v, l, i) => withItem(v, String(origin + i), l), shell.sh.getVar(name)) ?? [];
    shell.sh.setVar(name, value);
  },
  *printf(args, shell, io) {
    // %(%F)T: a time. -1 is now, and so is nothing.
    const at = args[0] === "-v" ? 2 : 0;
    if (/%\([^)]*\)T/.test(args[at] ?? "")) args = withTimes(args, at, shell.sh.startedAt);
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
  *disown(args, shell, io) {
    const { jobs } = shell.sh;
    const all = args.includes("-a") ? jobs.alive() : args.includes("-r") ? jobs.running() : null;
    const specs = args.filter((a) => !/^-[ahr]+$/.test(a));
    let status = 0;
    const found = all ?? (specs.length > 0 ? specs : ["%+"]).flatMap((spec) => {
      const job = jobs.find(spec);
      if (job && jobs.alive().includes(job)) return [job];
      complain(shell, io, `disown: ${specs.length > 0 ? spec : "current"}: no such job`);
      status = 1;
      return [];
    });
    // -h: it stays in the list, but nobody ends it when the pane closes.
    for (const job of found) jobs.disown(job, args.some((a) => /^-\w*h/.test(a)));
    return status;
  },
  *wait(args, shell, io) {
    let code = 0;
    const next = args[0] === "-n";
    if (next) args = args.slice(1);
    const { jobs } = shell.sh;
    if (next) {
      const list = args.length > 0 ? args.flatMap((a) => jobs.find(a) ?? []) : jobs.all();
      if (list.length === 0) return 127;
      while (list.every((j) => j.state === "Running")) yield* turn(shell, list);
      const ended = list.find((j) => j.state !== "Running")!;
      jobs.forget(ended);
      return ended.code;
    }
    if (args.length === 0) {
      while (jobs.running().length > 0) yield* turn(shell, jobs.running());
      if (!shell.sh.interactive || shell.sh.script) for (const j of [...jobs.all()]) if (j.state !== "Stopped") jobs.forget(j);
      return 0;
    }
    for (const spec of args) {
      const job = shell.sh.jobs.find(spec);
      if (!job) {
        complain(shell, io, /^\d+$/.test(spec) ? `wait: pid ${spec} is not a child of this shell` : `wait: ${spec}: no such job`);
        code = 127;
        continue;
      }
      while (job.state === "Running") yield* turn(shell, jobs.running());
      code = job.code;
      if (!shell.sh.interactive || shell.sh.script) shell.sh.jobs.forget(job);
    }
    return code;
  },

  *times(_args, shell, io) {
    const used = ((Date.now() - shell.sh.startedAt) / 1000) * 0.0001;
    say(io, [used, used / 2].map((n) => `0m${n.toFixed(3)}s`).join(" ") + "\n0m0.004s 0m0.002s");
  },
  *caller(args, shell, io) {
    const at = shell.sh.calls[Number(args[0] ?? 0)];
    if (!at) return 1;
    say(io, args[0] === undefined ? `${at.line} ${shell.sh.script ?? "NULL"}` : `${at.line} ${shell.sh.calls[Number(args[0]) + 1]?.name ?? "main"} ${shell.sh.script ?? "main"}`);
  },
  *suspend(_args, shell, io) {
    complain(shell, io, "suspend: cannot suspend a login shell");
    return 1;
  },
  *enable(_args, shell, io) {
    for (const n of [...Object.keys(builtins), ...SHELL_COMMANDS].sort()) say(io, `enable ${n}`);
  },

  // Accepted so that scripts using them run; there is nothing to do here.
  *hash() {},
  *ulimit(args, _shell, io) {
    const all: [string, string, string][] = [["core file size", "(blocks, -c)", "0"], ["data seg size", "(kbytes, -d)", "unlimited"], ["file size", "(blocks, -f)", "unlimited"], ["max locked memory", "(kbytes, -l)", "1048576"], ["open files", "(-n)", "1024"], ["pipe size", "(512 bytes, -p)", "8"], ["stack size", "(kbytes, -s)", "8192"], ["cpu time", "(seconds, -t)", "unlimited"], ["max user processes", "(-u)", "31485"], ["virtual memory", "(kbytes, -v)", "unlimited"]];
    if (args.includes("-a")) return void all.forEach(([name, unit, value]) => say(io, `${name.padEnd(name.length > 20 ? 0 : 20)} ${unit.padStart(22)} ${value}`));
    const one = all.find(([, unit]) => args.some((a) => /^-[a-z]$/.test(a) && unit.includes(a)));
    // Setting a limit is accepted, and there is nothing it would limit.
    if (!args.some((a) => /^(\d+|unlimited|hard|soft)$/.test(a))) say(io, one ? one[2] : "unlimited");
  },
};

builtins["."] = builtins.source;
builtins.readarray = builtins.mapfile;
builtins.typeset = builtins.declare;
