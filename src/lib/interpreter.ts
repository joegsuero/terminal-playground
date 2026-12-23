/**
 * Runs the tree syntax.ts builds: expansions, redirections, pipelines, control
 * flow, functions and scripts. It works on a ShellSession, which holds the
 * state (cwd, variables, aliases) and the file system the commands see.
 */
import { page } from "@/commands/linux/help";
import type { TerminalLine } from "@/types/types";
import { evaluate } from "./arith";
import { builtins } from "./builtins";
import { check, Operand } from "./condition";
import { escapeGlob, globRegex, globSource, hasGlob, unescapeGlob } from "./glob";
import {
  Capture,
  Exit,
  Input,
  Interrupt,
  IO,
  isNote,
  LoopControl,
  noteLine,
  nowhere,
  rawText,
  Return,
  Running,
  ShellError,
  Sink,
  textOf,
} from "./process";
import { SHELL_COMMANDS, type ShellSession } from "./ShellSession";
import { BINARY, programIn } from "./vfs";
import { itemAt, itemsOf, keysOf, textOfVar, Value, withItem } from "./variables";
import { Assignment, List, literal, makeWord, Node, parse, Part, Pipeline, Redirection, SyntaxFailure, Word } from "./syntax";

/** Commands a line may run without pausing before it is taken for an endless loop. */
const MAX_STEPS = 20_000;
/** Status of a line that was stopped, like one ended with Ctrl+C. */
const STOPPED = 130;

const SHELLS = new Set(["bash", "sh", "/bin/bash", "/bin/sh", "/usr/bin/bash", "/usr/bin/sh", "dash", "zsh"]);
const BIN = /^\/(usr\/)?(local\/)?s?bin\/([^/]+)$/;

interface Field {
  text: string;
  pattern: string;
}

export class Interpreter {
  /** Inside a condition (if, while, &&), where `set -e` does not apply. */
  private conditional = 0;
  private steps = 0;
  private callDepth = 0;
  /** Why what the last command wrote was lost (/dev/full). */
  private unwritten = "";
  /** The program that runs now, for the list of processes. */
  current = "";
  /** Exit status of the last $(...), which is the status of a bare assignment. */
  private substitutionStatus = 0;

  constructor(
    readonly sh: ShellSession,
    /** The pane. Commands may only run live, or ask, when they write here. */
    readonly screen: Sink
  ) {}

  // ---- Messages -------------------------------------------------------------

  /** "bash: " at the prompt, "script.sh: line 3: " in a script. */
  where(): string {
    // `sh -c` has no script to name, and small shells do not count its lines.
    if (this.sh.shellName !== "bash" && [undefined, "sh"].includes(this.sh.script)) return "/bin/sh: ";
    return this.sh.script ? `${this.sh.script}: line ${this.sh.lineNumber}: ` : `${this.sh.shellName}: `;
  }

  error(io: IO, message: string) {
    io.err.write({ ...rawText(message + "\n", "error") });
  }

  private countStep() {
    if (++this.steps > MAX_STEPS) throw new ShellError("stopped: this ran for too long without a pause (an endless loop?)", STOPPED);
  }

  // ---- Lists and pipelines ----------------------------------------------------

  *list(list: List, io: IO): Running {
    let status = 0;
    for (let i = 0; i < list.length; i++) {
      const { pipeline, then } = list[i];
      const before = list[i - 1]?.then;
      if ((before === "&&" && status !== 0) || (before === "||" && status === 0)) continue;

      // `a && b &` leaves the whole chain running.
      if (before !== "&&" && before !== "||") {
        const end = list.findIndex((item, k) => k >= i && (item.then === ";" || item.then === "&"));
        if (list[end]?.then === "&") {
          this.background(list.slice(i, end + 1), io);
          this.sh.lastExit = status = 0;
          i = end;
          continue;
        }
      }

      const tested = then === "&&" || then === "||";
      if (tested) this.conditional++;
      try {
        status = yield* this.pipeline(pipeline, io);
      } finally {
        if (tested) this.conditional--;
      }
      this.sh.lastExit = status;
      if (status !== 0 && this.sh.options.has("e") && !tested && !pipeline.negate && this.conditional === 0) throw new Exit(status);
    }
    return status;
  }

  /** Run something without waiting for it, in a copy of the shell. */
  private background(list: List, io: IO) {
    const child = this.sh.fork();
    const shell = new Interpreter(child, this.screen);
    const items: List = list.map((item, i) => (i === list.length - 1 ? { ...item, then: ";" } : item));
    const command = list.map((item) => item.pipeline.src + (item.then === "&" ? "" : ` ${item.then} `)).join("").trim();
    // A job cannot read the keyboard.
    const inner: IO = { ...io, in: io.in ?? new Input("") };
    const announce = (line: string) => io.err.write({ ...rawText(line + "\n", "error"), info: true });
    const body = shell.isolated(() => shell.list(items, inner), inner);
    this.sh.startJob(command, body, this.sh.interactive && !this.sh.script ? announce : undefined);
  }

  *pipeline(p: Pipeline, io: IO): Running {
    let status = 0;
    if (p.nodes.length === 1) status = yield* this.node(p.nodes[0], io);
    else {
      let input = io.in;
      let failed = 0;
      for (let i = 0; i < p.nodes.length; i++) {
        const last = i === p.nodes.length - 1;
        const pipe = new Capture(this.screen);
        const stage: IO = { in: input, out: last ? io.out : pipe, err: io.err };
        // Every stage is a subshell: `cd` or an assignment in it does not stick.
        status = yield* this.isolated(() => this.node(p.nodes[i], stage), stage);
        if (status !== 0) failed = status;
        input = new Input(pipe.text);
      }
      if (this.sh.options.has("pipefail")) status = failed;
    }
    return p.negate ? Number(status === 0) : status;
  }

  /** Run something in a subshell: what it changes in the shell is undone after. */
  *isolated(body: () => Running, io: IO): Running {
    const saved = this.sh.saveState();
    try {
      return yield* body();
    } catch (e) {
      if (e instanceof Exit || e instanceof Return) return e.code;
      if (!(e instanceof ShellError) || e.code === STOPPED) throw e;
      this.error(io, this.where() + e.message);
      return e.code;
    } finally {
      this.sh.restoreState(saved);
    }
  }

  // ---- Commands ---------------------------------------------------------------

  *node(n: Node, io: IO): Running {
    this.countStep();
    this.sh.lineNumber = n.line;
    let inner = io;
    if (n.redirections.length > 0 && !(n.kind === "simple" && n.words.length === 0)) {
      const redirected = yield* this.redirect(n.redirections, io);
      if (!redirected) return 1;
      inner = redirected;
    }

    switch (n.kind) {
      case "simple": {
        this.unwritten = "";
        const status = yield* this.simple(n, inner);
        if (!this.unwritten) return status;
        const name = n.words[0]?.raw ?? "";
        this.error(io, `${Object.hasOwn(builtins, name) || SHELL_COMMANDS.has(name) ? this.where() : ""}${name}: write error: ${this.unwritten}`);
        this.unwritten = "";
        return 1;
      }
      case "group":
        return yield* this.list(n.body, inner);
      case "subshell":
        return yield* this.isolated(() => this.list(n.body, inner), inner);
      case "if":
        for (const b of n.branches) if ((yield* this.condition(b.test, inner)) === 0) return yield* this.list(b.body, inner);
        return n.otherwise ? yield* this.list(n.otherwise, inner) : 0;
      case "while": {
        let status = 0;
        while (((yield* this.condition(n.test, inner)) === 0) !== n.until) {
          const turn = yield* this.turn(n.body, inner);
          status = turn.status;
          if (turn.stop) break;
        }
        return status;
      }
      case "for": {
        let status = 0;
        const items = n.items ? yield* this.words(n.items, inner) : [...this.sh.positional];
        for (const item of items) {
          this.sh.setVar(n.name, item);
          const turn = yield* this.turn(n.body, inner);
          status = turn.status;
          if (turn.stop) break;
        }
        return status;
      }
      case "cfor": {
        let status = 0;
        yield* this.arithmetic(n.init, inner);
        while (n.test.trim() === "" || (yield* this.arithmetic(n.test, inner)) !== 0) {
          const turn = yield* this.turn(n.body, inner);
          status = turn.status;
          if (turn.stop) break;
          yield* this.arithmetic(n.step, inner);
        }
        return status;
      }
      case "case": {
        const subject = yield* this.text(n.subject, inner);
        for (const c of n.clauses) {
          for (const p of c.patterns) {
            if (globRegex(yield* this.pattern(p, inner)).test(subject)) return yield* this.list(c.body, inner);
          }
        }
        return 0;
      }
      case "function":
        this.sh.functions[n.name] = n.body;
        return 0;
      case "arith":
        return Number((yield* this.arithmetic(n.src, inner)) === 0);
      case "test": {
        const operands: Operand[] = [];
        for (const w of n.words) {
          const operator = /^(&&|\|\||[()<>])$/.test(w.raw);
          operands.push({ text: yield* this.text(w, inner), pattern: yield* this.pattern(w, inner), operator });
        }
        return Number(!check(operands, this.sh.conditionScope, true));
      }
    }
  }

  /** Run a list as the test of an if or a loop. */
  *condition(list: List, io: IO): Running {
    this.conditional++;
    try {
      return yield* this.list(list, io);
    } finally {
      this.conditional--;
    }
  }

  /** One turn of a loop, minding break and continue. */
  private *turn(body: List, io: IO): Running<{ status: number; stop: boolean }> {
    try {
      // A loop with an empty test never reaches node(), so count it here too.
      this.countStep();
      return { status: yield* this.list(body, io), stop: false };
    } catch (e) {
      if (!(e instanceof LoopControl)) throw e;
      if (e.levels > 1) {
        e.levels--;
        throw e;
      }
      return { status: 0, stop: e.kind === "break" };
    }
  }

  *arithmetic(src: string, io: IO): Running {
    // $(...) and ${...} inside are expanded first, like in double quotes.
    const text = /[$`]/.test(src) ? yield* this.text(makeWord('"' + src.replace(/"/g, "") + '"'), io) : src;
    return evaluate(text, this.sh.arithScope);
  }

  /** An index as written: any text in an associative array, arithmetic elsewhere. */
  private *key(v: Value | undefined, index: string, io: IO): Running<string> {
    return v instanceof Map ? index : String(yield* this.arithmetic(index, io));
  }

  private *assign(a: Assignment, io: IO, exported = false) {
    const old = this.sh.getVar(a.name);
    if (Array.isArray(a.value)) {
      const items = yield* this.words(a.value, io);
      const assoc = old instanceof Map;
      let value: Value = a.append && old !== undefined ? old : assoc ? new Map() : [];
      let next = Array.isArray(value) ? value.length : 0;
      for (const item of items) {
        const keyed = item.match(/^\[([^\]]+)\]=([^]*)$/);
        const key = !keyed ? String(next) : assoc ? keyed[1] : String(yield* this.arithmetic(keyed[1], io));
        value = withItem(value, key, keyed ? keyed[2] : item);
        next = Number(key) + 1;
      }
      this.sh.setVar(a.name, value);
      return;
    }
    let value = yield* this.text(a.value, io, true);
    if (a.index) {
      const key = yield* this.key(old, yield* this.text(a.index, io), io);
      this.sh.setVar(a.name, withItem(old, key, (a.append ? itemAt(old, key) ?? "" : "") + value));
      return;
    }
    if (a.append) value = (textOfVar(old) ?? "") + value;
    if (exported) this.sh.envVars[a.name] = value;
    else this.sh.setVar(a.name, value);
  }

  private *simple(n: Node & { kind: "simple" }, io: IO): Running {
    this.substitutionStatus = 0;
    const argv = yield* this.words(n.words, io);

    if (argv.length === 0) {
      for (const a of n.assignments) yield* this.assign(a, io);
      // `> file` on its own creates the file, and its failure is the status.
      if (n.redirections.length > 0 && !(yield* this.redirect(n.redirections, io))) return 1;
      return this.substitutionStatus;
    }

    if (this.sh.options.has("x")) {
      const quoted = argv.map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w}'`));
      io.err.write({ ...rawText(`+ ${quoted.join(" ")}\n`, "error"), info: true });
    }

    if (n.declared) {
      const status = yield* this.call(argv, io);
      for (const a of n.declared) yield* this.assign(a, io);
      return status;
    }
    if (n.assignments.length === 0) return yield* this.call(argv, io);
    // NAME=value command: the variable exists only for that command.
    const { envVars, shellVars } = this.sh;
    const saved = n.assignments.map(({ name }) => ({ name, env: envVars[name], value: shellVars[name] }));
    for (const a of n.assignments) {
      yield* this.assign(a, io, true);
      delete this.sh.shellVars[a.name];
    }
    try {
      return yield* this.call(argv, io);
    } finally {
      for (const { name, env, value } of saved) {
        delete this.sh.envVars[name];
        delete this.sh.shellVars[name];
        if (env !== undefined) this.sh.envVars[name] = env;
        if (value !== undefined) this.sh.shellVars[name] = value;
      }
    }
  }

  /** Run a command that is already split into words. */
  *call(argv: string[], io: IO, options: { functions?: boolean } = {}): Running {
    const [name, ...args] = argv;

    const fn = options.functions === false ? undefined : this.sh.functions[name];
    if (fn) return yield* this.callFunction(fn, args, io);

    if (Object.hasOwn(builtins, name)) return ((yield* builtins[name](args, this, io)) as number | undefined) ?? 0;

    const known = name.match(BIN)?.[3] ?? name;
    const command = this.sh.findCommand(name) ?? (known !== name && !this.sh.ownsPrograms && (this.sh.getFile(name)?.content ?? BINARY).startsWith(BINARY) ? this.sh.findCommand(known) : undefined);
    if (command) {
      this.current = argv.join(" ");
      this.sh.announce(this.current);
      this.sh.status = undefined;
      let failed = false;
      const write = (lines: TerminalLine[]) => {
        for (const l of lines) {
          if (l.type === "error" && !l.info) failed = true;
          if (isNote(l)) this.screen.write(l);
          // The shell's own commands say where in the script they were.
          else if (l.type === "error" && l.content.startsWith("bash: ") && SHELL_COMMANDS.has(name)) io.err.write({ ...l, content: this.where() + l.content.slice(6) });
          else (l.type === "error" ? io.err : io.out).write(l);
        }
      };
      const status = () => this.sh.status ?? Number(failed);

      if (args.length === 1 && args[0] === "--help" && name !== "echo" && !command.ownHelp) {
        io.out.write(rawText(page(command.name, command.description).join("\n") + "\n"));
        return 0;
      }

      if (command.run) {
        const code = (yield* command.run(args, this.sh, { ...io, write, interpreter: this })) as number | undefined;
        return code ?? status();
      }

      const live = this.isLive(io) && command.follow ? command.follow(args, this.sh) : null;
      if (live) {
        write(live.lines);
        if (!live.stream) return status();
        const stream = live.stream;
        try {
          let next: number | null = stream.delay;
          while (next !== null) {
            yield { wait: next };
            this.steps = 0;
            const tick = stream.tick();
            write(tick.lines);
            next = tick.next;
          }
          return status();
        } catch (e) {
          if (e instanceof Interrupt) write(stream.interrupt());
          throw e;
        }
      }

      let input = io.in?.rest();
      if (io.in === null && this.isLive(io, true) && command.readsKeyboard?.(args)) input = yield* this.typed();
      write(command.execute(args, this.sh, this.sh.commandHistory, input));
      return status();
    }

    return yield* this.runFile(name, args, io);
  }

  /** Whether output goes straight to the pane, so the command may take its time. */
  isLive(io: IO, anyOutput = false): boolean {
    return this.sh.interactive && (anyOutput || io.out === this.screen);
  }

  /** Lines typed until Ctrl+D: what `cat` and friends read with no file. */
  *typed(): Running<string> {
    let text = "";
    for (;;) {
      const line = yield { ask: { prompt: "" } };
      if (line === null || line === undefined) return text;
      text += line + "\n";
    }
  }

  private *callFunction(body: Node, args: string[], io: IO): Running {
    if (this.callDepth > 200) throw new ShellError("maximum function nesting level exceeded");
    const { positional } = this.sh;
    this.sh.positional = args;
    this.sh.locals.push({});
    this.callDepth++;
    try {
      return yield* this.node(body, io);
    } catch (e) {
      if (e instanceof Return) return e.code;
      throw e;
    } finally {
      this.callDepth--;
      this.sh.positional = positional;
      this.sh.dropLocals();
    }
  }

  // ---- Scripts ------------------------------------------------------------------

  /** Run a program that is a file: ./script.sh, or a name found in $PATH. */
  private *runFile(name: string, args: string[], io: IO): Running {
    let path = name;
    if (!name.includes("/")) {
      const found = this.sh.findProgram(name);
      if (!found) {
        const offer = this.sh.interactive && !this.sh.script ? this.sh.offerFor(name) : undefined;
        if (offer) {
          this.error(io, offer);
          return 127;
        }
        this.error(io, `${this.sh.script || this.sh.shellName !== "bash" ? this.where() : ""}${name}: ${this.sh.shellName === "bash" ? "command not found" : "not found"}`);
        const hint = this.sh.hintFor(name);
        if (hint) this.screen.write(noteLine(hint));
        return 127;
      }
      path = found;
    }
    const file = this.sh.getFile(path);
    const refuse = (reason: string, code: number) => {
      this.error(io, `${this.where()}${name}: ${reason}`);
      return code;
    };
    if (!file) return refuse("No such file or directory", 127);
    if (file.type === "directory") return refuse("Is a directory", 126);
    if (!this.sh.can(path, "x")) return refuse("Permission denied", 126);

    if (file.content?.startsWith(BINARY)) {
      const program = programIn(file.content);
      if (program && Object.hasOwn(builtins, program)) return yield* this.call([program, ...args], io, { functions: false });
      this.screen.write(noteLine(`(${name.split("/").pop()} is installed, but this playground cannot run it)`));
      return 0;
    }
    const shebang = (file.content ?? "").match(/^#!\s*(\S+)(?:[ \t]+(\S+))?/);
    const program = shebang ? (shebang[1].endsWith("/env") ? shebang[2] : shebang[1]) : "bash";
    if (program && !SHELLS.has(program)) {
      const base = program.split("/").pop()!;
      if (this.sh.findCommand(base)) return yield* this.call([base, path, ...args], io);
      this.error(io, shebang![1].endsWith("/env") ? `/usr/bin/env: '${program}': No such file or directory` : `${this.where()}${name}: ${program}: bad interpreter: No such file or directory`);
      return 127;
    }
    return yield* this.script(file.content ?? "", name, args, io);
  }

  /** Run source text as a script: a new shell with its own $0, $1... */
  *script(source: string, name: string, args: string[], io: IO): Running {
    if (this.callDepth > 50) throw new ShellError("too many nested scripts");
    this.callDepth++;
    try {
      return yield* this.isolated(() => {
        // Only exported variables cross into a new shell; aliases and functions do not.
        this.sh.shellVars = {};
        this.sh.functions = {};
        this.sh.aliases = {};
        this.sh.options = new Set();
        this.sh.positional = args;
        this.sh.script = name;
        this.sh.traps = {};
        return this.withExitTrap(this.source(source, io), io);
      }, io);
    } finally {
      this.callDepth--;
    }
  }

  /** Run a script and then what it left in `trap ... EXIT`. */
  private *withExitTrap(body: Running, io: IO): Running {
    let status: number;
    try {
      status = yield* body;
    } catch (e) {
      if (e instanceof Exit) status = e.code;
      else if (e instanceof ShellError && e.code !== STOPPED) {
        this.error(io, this.where() + e.message);
        status = e.code;
      } else if (e instanceof Interrupt && this.sh.traps.INT !== undefined) {
        yield* this.source(this.sh.traps.INT, io);
        status = STOPPED;
      } else {
        if (e instanceof Interrupt && this.sh.traps.EXIT) yield* this.source(this.sh.traps.EXIT, io);
        throw e;
      }
    }
    const { EXIT } = this.sh.traps;
    if (EXIT) {
      this.sh.lastExit = status;
      yield* this.source(EXIT, io);
    }
    return status;
  }

  /** Parse and run text in the current shell. */
  *source(source: string, io: IO): Running {
    let program: List;
    try {
      program = parse(source, (name) => this.sh.aliases[name]);
    } catch (e) {
      if (!(e instanceof SyntaxFailure)) throw e;
      this.error(io, this.where() + e.message);
      return 2;
    }
    return yield* this.list(program, io);
  }

  // ---- Redirections ---------------------------------------------------------------

  private *redirect(list: Redirection[], io: IO): Running<IO | null> {
    const fds: Record<number, Sink | Input | null> = { 0: io.in, 1: io.out, 2: io.err };
    for (const r of list) {
      if (r.op === "heredoc") {
        fds[0] = new Input(yield* this.text(r.target, io));
        continue;
      }
      if (r.op === "herestring") {
        fds[0] = new Input((yield* this.text(r.target, io)) + "\n");
        continue;
      }
      if (r.op === "dup") {
        const to = literal(r.target)!;
        if (to !== "-" && fds[Number(to)] === undefined) {
          this.error(io, `${this.where()}${to}: Bad file descriptor`);
          return null;
        }
        const target = to === "-" ? (r.fd === 0 ? new Input("") : nowhere) : fds[Number(to)];
        // Errors sent to the output are output from then on.
        fds[r.fd as number] = r.fd === 2 && target === this.screen ? { write: (line) => this.screen.write(line.type === "error" ? { ...line, type: "output" } : line) } : target;
        continue;
      }
      const names = yield* this.words([r.target], io);
      if (names.length !== 1) {
        this.error(io, `${this.where()}${r.target.raw}: ambiguous redirect`);
        return null;
      }
      const path = names[0];
      if (r.op === "<") {
        if (path === "/dev/null") fds[0] = new Input("");
        else if (path !== "/dev/stdin" && !this.isOwnTerminal(path)) {
          const text = this.sh.readForRedirect(path);
          if ("error" in text) {
            this.error(io, `${this.where()}${path}: ${text.error}`);
            return null;
          }
          fds[0] = new Input(text.content);
        }
        continue;
      }
      let sink: Sink;
      if (path === "/dev/null") sink = nowhere;
      else if (path === "/dev/stdout") sink = fds[1] as Sink;
      else if (path === "/dev/stderr") sink = fds[2] as Sink;
      else if (this.isOwnTerminal(path)) sink = this.screen;
      else {
        const problem = this.sh.openForWrite(path, r.op === ">>");
        if (problem) {
          this.error(io, `${this.where()}${path}: ${problem}`);
          return null;
        }
        const absolute = this.sh.resolvePath(path);
        sink = {
          write: (line) => {
            if (isNote(line)) this.screen.write(line);
            else if (!this.sh.append(absolute, textOf(line))) this.unwritten = this.sh.problem;
          },
        };
      }
      if (r.fd === "both") fds[1] = fds[2] = sink;
      else fds[r.fd] = sink;
    }
    return { in: fds[0] as Input | null, out: fds[1] as Sink, err: fds[2] as Sink };
  }

  private isOwnTerminal(path: string): boolean {
    const device = path.startsWith("/dev/") ? this.sh.getFile(path)?.device : undefined;
    return device !== undefined && (device === "tty" || device === this.sh.process.tty);
  }

  // ---- Expansion ------------------------------------------------------------------

  /** Expand words into arguments: variables, $(...), splitting and file names. */
  *words(words: Word[], io: IO): Running<string[]> {
    const out: string[] = [];
    for (const w of words) for (const f of yield* this.fields(w, io)) out.push(...this.fileNames(f));
    return out;
  }

  /** Expand a word to one string, without splitting or matching files. */
  *text(w: Word, io: IO, assignment = false): Running<string> {
    let out = "";
    for (const [i, p] of w.parts.entries()) {
      if (p.t === "text") out += i === 0 && !p.quoted ? this.tilde(p.v, assignment) : p.v;
      else {
        const v = yield* this.value(p, io);
        out += Array.isArray(v) ? v.join(" ") : v;
      }
    }
    return out;
  }

  /** Expand a word to a pattern: what was quoted only matches itself. */
  *pattern(w: Word, io: IO): Running<string> {
    let out = "";
    for (const p of w.parts) {
      const v = p.t === "text" ? p.v : yield* this.value(p, io);
      const s = Array.isArray(v) ? v.join(" ") : v;
      out += p.quoted ? escapeGlob(s) : s;
    }
    return out;
  }

  private tilde(text: string, assignment = false): string {
    const home = this.sh.envVars.HOME ?? "/";
    const expand = (s: string) => s.replace(/^~(?=\/|$)/, home).replace(/^~root(?=\/|$)/, "/root").replace(/^~\+(?=\/|$)/, this.sh.cwd);
    return assignment ? text.split(":").map(expand).join(":") : expand(text);
  }

  private *fields(w: Word, io: IO): Running<Field[]> {
    const done: Field[] = [];
    let open: Field | null = null;
    let vanished = false; // "$@" with no arguments: not even an empty word
    const add = (text: string, quoted: boolean) => {
      open ??= { text: "", pattern: "" };
      open.text += text;
      open.pattern += quoted ? escapeGlob(text) : text;
    };
    const close = () => {
      if (open && !(vanished && open.text === "")) done.push(open);
      open = null;
    };

    for (const [i, p] of w.parts.entries()) {
      if (p.t === "text") {
        add(i === 0 && !p.quoted ? this.tilde(p.v) : p.v, p.quoted);
        continue;
      }
      const v = yield* this.value(p, io);
      if (Array.isArray(v)) {
        // "$@": one field per item, glued to what is around them.
        if (v.length === 0) vanished = true;
        v.forEach((item, n) => {
          if (n > 0) close();
          if (p.quoted) add(item, true);
          else split(item);
        });
      } else if (p.quoted) add(v, true);
      else split(v);
    }
    close();
    return done;

    /** An unquoted value falls apart at spaces and line breaks. */
    function split(value: string) {
      const pieces = value.split(/[ \t\n]+/);
      pieces.forEach((piece, n) => {
        if (n > 0) close();
        if (piece !== "") add(piece, false);
      });
    }
  }

  /** Match a field against the file system. With no match it stays as it is. */
  private fileNames(f: Field): string[] {
    if (!hasGlob(f.pattern) || this.sh.options.has("f")) return [f.text];
    const segments = f.pattern.split("/");
    let found: string[] = [""];
    segments.forEach((segment, i) => {
      const last = i === segments.length - 1;
      const next: string[] = [];
      for (const base of found) {
        if (!hasGlob(segment)) {
          const path = base + unescapeGlob(segment);
          if (segment === "" ? base === "" || this.sh.isDirectory(base) : this.sh.pathExists(path)) next.push(last ? path : path + "/");
          continue;
        }
        const regex = globRegex(segment);
        const names = this.sh
          .getDirectory(base === "" ? "." : base)
          .filter((it) => (segment.startsWith(".") || !it.name.startsWith(".")) && regex.test(it.name) && (last || it.type === "directory" || (it.type === "link" && this.sh.isDirectory(base + it.name))))
          .map((it) => it.name)
          .sort((a, b) => a.localeCompare(b));
        next.push(...names.map((n) => base + n + (last ? "" : "/")));
      }
      found = next;
    });
    return found.length > 0 ? found : [f.text];
  }

  private *value(p: Part & { t: "param" | "command" | "arith" }, io: IO): Running<string | string[]> {
    if (p.t === "arith") return String(yield* this.arithmetic(p.src, io));
    if (p.t === "param") return yield* this.param(p.expr, p.quoted, io);

    const capture = new Capture(this.screen);
    const interactive = this.sh.interactive;
    const inner: IO = { in: io.in, out: capture, err: io.err };
    this.substitutionStatus = yield* this.isolated(() => this.source(p.src, inner), inner);
    this.sh.interactive = interactive;
    this.sh.lastExit = this.substitutionStatus;
    return capture.text.replace(/\n+$/, "");
  }

  /** ${...}: a variable and whatever is done to it. */
  private *param(expr: string, quoted: boolean, io: IO): Running<string | string[]> {
    if (/^#./.test(expr) && !/^#[?#%=+:-]/.test(expr)) {
      const item = expr.match(/^#(\w+)\[([^@*\]]+)\]$/);
      if (item) {
        const v = this.lookup(item[1]);
        return String((itemAt(v, yield* this.key(v, yield* this.text(makeWord(item[2]), io), io)) ?? "").length);
      }
      const v = this.lookup(expr.replace(/^#|\[[@*]\]$/g, ""));
      if (/\]$/.test(expr) || expr === "#@" || expr === "#*") return String(itemsOf(v).length);
      return String((textOfVar(v) ?? "").length);
    }
    const m = expr.match(/^(!?)([A-Za-z_]\w*|\d+|[?$!#@*-])(?:\[([^\]]+)\])?([\s\S]*)$/);
    if (!m) throw new ShellError(`\${${expr}}: bad substitution`);
    const [, indirect, name, index, rest] = m;

    let value: string | string[] | undefined;
    if (index === "@" || index === "*") {
      value = (indirect ? keysOf : itemsOf)(this.lookup(name));
    } else if (index !== undefined) {
      const v = this.lookup(name);
      value = itemAt(v, yield* this.key(v, yield* this.text(makeWord(index), io), io));
    } else {
      const v = this.lookup(name);
      value = name === "@" || name === "*" ? itemsOf(v) : textOfVar(v);
      if (indirect && typeof value === "string") value = textOfVar(this.lookup(value));
    }

    const joined = name === "*" || index === "*";
    const finish = (v: string | string[]) => (Array.isArray(v) && joined && quoted ? v.join(" ") : v);

    if (rest === "") {
      if (value === undefined && this.sh.options.has("u")) throw new ShellError(`${name}: unbound variable`);
      return finish(value ?? "");
    }

    const op = rest.match(/^(:?[-=+?]|##?|%%?|\/[/#%]?|\^\^?|,,?|:)([\s\S]*)$/);
    if (!op) throw new ShellError(`\${${expr}}: bad substitution`);
    const [, sign, arg] = op;
    const isEmpty = value === undefined || (sign.startsWith(":") && (Array.isArray(value) ? value.length === 0 : value === ""));
    const word = () => this.text(makeWord(arg), io);

    switch (sign.replace(/^:(?=.)/, "")) {
      case "-":
        return isEmpty ? yield* word() : finish(value!);
      case "=":
        if (!isEmpty) return finish(value!);
        {
          const v = yield* word();
          this.sh.setVar(name, v);
          return v;
        }
      case "+":
        return isEmpty ? "" : yield* word();
      case "?":
        if (isEmpty) throw new ShellError(`${name}: ${(yield* word()) || "parameter null or not set"}`);
        return finish(value!);
    }

    const each = (fn: (s: string) => string) => finish(Array.isArray(value) ? value.map(fn) : fn(value ?? ""));

    if (sign === ":") {
      const [from, length] = arg.split(":");
      const start = yield* this.arithmetic(from, io);
      const count = length === undefined ? undefined : yield* this.arithmetic(length, io);
      const cut = <T extends string | string[]>(v: T): T => {
        const at = start < 0 ? Math.max(0, v.length + start) : start;
        return v.slice(at, count === undefined ? undefined : count < 0 ? count : at + count) as T;
      };
      return Array.isArray(value) ? finish(cut(value)) : cut(value ?? "");
    }
    if (sign[0] === "^" || sign[0] === ",") {
      const change = (s: string) => (sign[0] === "^" ? s.toUpperCase() : s.toLowerCase());
      return each((s) => (sign.length === 2 ? change(s) : change(s.charAt(0)) + s.slice(1)));
    }
    if (sign[0] === "/") {
      // ${name/pattern/replacement}
      let slash = 0;
      while (slash < arg.length && arg[slash] !== "/") slash += arg[slash] === "\\" ? 2 : 1;
      const source = globSource(yield* this.pattern(makeWord(arg.slice(0, slash)), io));
      const replacement = yield* this.text(makeWord(arg.slice(slash + 1)), io);
      if (source === "") return each((s) => s);
      const anchored = sign === "/#" ? `^${source}` : sign === "/%" ? `${source}$` : source;
      return each((s) => s.replace(new RegExp(anchored, sign === "//" ? "g" : ""), () => replacement));
    }
    // # and ## cut from the front, % and %% from the end; doubled is the longest match.
    const pattern = yield* this.pattern(makeWord(arg), io);
    const longest = sign.length === 2;
    if (sign[0] === "#") return each((s) => s.replace(new RegExp(`^${globSource(pattern, longest)}`), ""));
    const whole = globRegex(pattern);
    return each((s) => {
      const cuts = Array.from({ length: s.length + 1 }, (_, i) => (longest ? i : s.length - i));
      const at = cuts.find((i) => whole.test(s.slice(i)));
      return at === undefined ? s : s.slice(0, at);
    });
  }

  /** A variable or a special parameter. */
  private lookup(name: string): Value | undefined {
    const { sh } = this;
    if (/^\d+$/.test(name)) return name === "0" ? sh.script ?? "bash" : sh.positional[Number(name) - 1];
    switch (name) {
      case "@":
      case "*":
        return sh.positional;
      case "#":
        return String(sh.positional.length);
      case "?":
        return String(sh.lastExit);
      case "$":
        return String(sh.pid);
      case "!":
        return sh.lastBackgroundPid;
      case "-":
        return [...sh.options].filter((o) => o.length === 1).join("") + (sh.script ? "" : "i");
      case "RANDOM":
        return String(Math.floor(Math.random() * 32768));
      case "SECONDS":
        return String(Math.floor((Date.now() - sh.startedAt) / 1000));
      case "LINENO":
        return String(sh.lineNumber);
    }
    return sh.getVar(name);
  }
}
