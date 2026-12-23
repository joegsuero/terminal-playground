/**
 * Runs the tree syntax.ts builds: expansions, redirections, pipelines, control
 * flow, functions and scripts. It works on a ShellSession, which holds the
 * state (cwd, variables, aliases) and the file system the commands see.
 */
import { byName } from "./collate";
import { page } from "@/commands/linux/help";
import type { TerminalLine } from "@/types/types";
import { compute, evaluate } from "./arith";
import { builtins } from "./builtins";
import { check, Operand } from "./condition";
import { escapeGlob, globRegex, globSource, hasGlob, unescapeGlob } from "./glob";
import {
  Capture,
  Exit,
  Flow,
  Input,
  Interrupt,
  IO,
  isNote,
  LoopControl,
  noteLine,
  nowhere,
  rawText,
  Pause,
  Return,
  Running,
  ShellError,
  SIGNALS,
  Sink,
  textOf,
} from "./process";
import { isFilter } from "./filters";
import { SHELL_COMMANDS, type ShellSession } from "./ShellSession";
import { expandPrompt } from "./prompt";
import { SET_ALWAYS, SHOPT_ALWAYS } from "./shellOptions";
import { letterFlags, menu, quoteText, splitFields, splitPath, traced } from "./shellText";
import { BINARY, type FileSystemItem, programIn } from "./vfs";
import { itemAt, itemsOf, keysOf, textOfVar, Value, withItem } from "./variables";
import { Assignment, List, makeWord, Node, parse, Part, Pipeline, Redirection, SyntaxFailure, Word } from "./syntax";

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
  /** Traps that are running: they do not call themselves. */
  private trapping = new Set<string>();
  /** <(...) and >(...) that commands are using. */
  private streams: { fd: number; src?: string; io: IO; kept?: boolean }[] = [];
  /** Exit status of the last $(...), which is the status of a bare assignment. */
  private substitutionStatus = 0;
  /** How many $(...) deep it is: `set -x` shows it with as many + signs. */
  private depth = 0;

  constructor(
    readonly sh: ShellSession,
    /** The pane. Commands may only run live, or ask, when they write here. */
    readonly screen: Sink
  ) {}

  // ---- Messages -------------------------------------------------------------

  /** What `set -x` says before a command runs. */
  private trace(text: string, io: IO) {
    if (!this.sh.options.has("x")) return;
    const sign = textOfVar(this.sh.getVar("PS4")) ?? "+ ";
    io.err.write({ ...rawText(`${sign.slice(0, 1).repeat(this.depth)}${sign}${text}\n`, "error"), info: true });
  }

  /** "bash: " at the prompt, "script.sh: line 3: " in a script. */
  where(): string {
    // `sh -c` has no script to name, and small shells do not count its lines.
    if (this.sh.shellName !== "bash" && [undefined, "sh"].includes(this.sh.script)) return "/bin/sh: ";
    return this.sh.script ? `${this.sh.script}: line ${this.sh.lineNumber}: ` : `${this.sh.shellName}: `;
  }

  error(io: IO, message: string) {
    io.err.write({ ...rawText(message + "\n", "error") });
  }

  /** Time passed: what counts is how much it does without stopping. */
  rested() {
    this.steps = 0;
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

      if (this.sh.options.has("n") && this.sh.script) continue;
      const tested = then === "&&" || then === "||";
      if (tested) this.conditional++;
      try {
        status = yield* this.pipeline(pipeline, io);
      } catch (e) {
        // A signal stops the command. The script goes on if it was waiting for that signal.
        if (!(e instanceof Interrupt) || !this.sh.traps[e.signal]) throw e;
        status = 128 + (SIGNALS[e.signal] ?? 0);
        this.sh.lastExit = status;
        yield* this.trap(e.signal, io);
      } finally {
        if (tested) this.conditional--;
      }
      this.sh.lastExit = status;
      if (this.sh.raised.length > 0) yield* this.notice(io);
      if (status === 0 || tested || pipeline.negate || this.conditional > 0) continue;
      const [node] = pipeline.nodes;
      if (this.sh.traps.ERR && (pipeline.nodes.length > 1 || ["simple", "subshell", "arith", "test"].includes(node?.kind)) && this.reaches("E")) yield* this.trap("ERR", io);
      if (this.sh.options.has("e")) throw new Exit(status);
    }
    return status;
  }

  // ---- Traps and signals ----------------------------------------------------------

  /** Whether the traps of commands work here: inside functions, only with `set -E` or `set -T`. */
  private reaches(option: "E" | "T"): boolean {
    return this.sh.locals.length === 0 || this.sh.options.has(option);
  }

  /** Run what `trap` left for a signal, as if between two commands. */
  private *trap(name: string, io: IO): Running<void> {
    const { sh } = this;
    const source = sh.traps[name];
    if (!source || this.trapping.has(name)) return;
    const { lastExit, lineNumber, runningText } = sh;
    this.trapping.add(name);
    try {
      yield* this.source(source, io);
    } finally {
      this.trapping.delete(name);
      Object.assign(sh, { lastExit, lineNumber, runningText });
    }
  }

  /** Act on the signals this shell was sent by one of its own commands. */
  private *notice(io: IO): Running<void> {
    for (const signal of this.sh.raised.splice(0)) {
      if (this.sh.traps[signal]) yield* this.trap(signal, io);
      else if (this.sh.traps[signal] === undefined && this.sh.script && !["CHLD", "CONT", "WINCH", "URG"].includes(signal)) throw new Exit(128 + (SIGNALS[signal] ?? 15), signal);
    }
  }

  /** Remember which command runs, and tell a DEBUG trap. */
  private *about(text: string, io: IO): Running<void> {
    if (this.trapping.size > 0) return;
    this.sh.runningText = text;
    if (this.sh.traps.DEBUG && this.reaches("T")) yield* this.trap("DEBUG", io);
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
    const body = shell.isolated((own) => shell.list(items, own), inner);
    this.sh.startJob(command, body, this.sh.interactive && !this.sh.script ? announce : undefined);
  }

  *pipeline(p: Pipeline, io: IO): Running {
    if (p.timed) return yield* this.timed(p, io);
    let status = 0;
    if (p.nodes.length === 1) {
      status = yield* this.node(p.nodes[0], io);
      this.sh.pipeStatus = [String(status)];
    } else if (p.nodes.length > 1) {
      let input = io.in;
      const all: number[] = [];
      const rest = p.nodes.slice(1);
      const flows = this.isLive(io) && rest.every(isFilter);
      for (let i = 0; i < p.nodes.length; i++) {
        const last = i === p.nodes.length - 1;
        const pipe = i === 0 && flows ? new Flow(this.screen) : new Capture(this.screen);
        const stage: IO = { ...io, in: input, out: last ? io.out : pipe };
        // Every stage is a subshell: `cd` or an assignment in it does not stick.
        const here = last && this.sh.shopts.has("lastpipe") && this.sh.script !== undefined;
        const body = here ? this.node(p.nodes[i], stage) : this.isolated((own) => this.node(p.nodes[i], own), stage);
        if (pipe instanceof Flow) {
          all.push(...(yield* this.flow(body, pipe, rest, io)));
          if (all.length > 1) break;
        } else all.push(yield* body);
        input = new Input(pipe.text);
      }
      status = all[all.length - 1];
      this.sh.pipeStatus = all.map(String);
      if (this.sh.options.has("pipefail")) status = all.filter((n) => n !== 0).pop() ?? 0;
    }
    return p.negate ? Number(status === 0) : status;
  }

  /**
   * Run the first command of a pipe, and the rest on what it has written each
   * time it waits. Returns their statuses: only its own if it never waited, and
   * then the rest has not run.
   */
  private *flow(body: Running, pipe: Flow, rest: Node[], io: IO): Running<number[]> {
    let seen: number[] | null = null;
    const pass = function* (this: Interpreter, text: string): Running<void> {
      // From the second time on, tee adds to its file.
      const nodes = seen ? rest.map((n) => (n.kind === "simple" && n.words[0].raw === "tee" ? { ...n, words: [n.words[0], makeWord("-a"), ...n.words.slice(1)] } : n)) : rest;
      const stage = { ...io, in: new Input(text) };
      let now: number[];
      if (nodes.length === 1) now = [yield* this.isolated((own) => this.node(nodes[0], own), stage)];
      else {
        yield* this.pipeline({ nodes, negate: false, src: "" }, stage);
        now = this.sh.pipeStatus.map(Number);
      }
      // A grep that found something once has found something.
      seen = now.map((n, i) => Math.min(n, seen?.[i] ?? n));
    };
    let ended = false;
    try {
      let step = body.next();
      while (!step.done) {
        const pause = step.value as Pause;
        const text = pipe.take();
        if (text) yield* pass.call(this, text);
        let answer: string | null | undefined;
        try {
          answer = yield pause;
        } catch (e) {
          step = body.throw(e);
          continue;
        }
        step = body.next(answer);
      }
      ended = true;
      if (seen && pipe.text) yield* pass.call(this, pipe.text);
      return [step.value, ...(seen ?? [])];
    } finally {
      if (!ended) body.return(0);
    }
  }

  /** time: run it, and say how long it took. */
  private *timed(p: Pipeline, io: IO): Running {
    const [began, steps] = [Date.now(), this.steps];
    const status = yield* this.pipeline({ ...p, timed: undefined }, io);
    const real = (Date.now() - began) / 1000;
    // Waiting uses no processor. The rest is a guess from how much was done.
    const user = Math.min(real, p.nodes.length === 0 ? 0 : 0.001 + (Math.max(0, this.steps - steps) % MAX_STEPS) * 0.00004);
    const system = Math.min(real - user, user / 2);
    const long = (n: number, places = 3) => `${Math.floor(n / 60)}m${(n % 60).toFixed(places)}s`;
    const template = p.timed === "short" ? "real %2R\nuser %2U\nsys %2S" : textOfVar(this.sh.getVar("TIMEFORMAT")) ?? "\nreal\t%3lR\nuser\t%3lU\nsys\t%3lS";
    const text = template.replace(/%(%|P|(\d?)(l?)([RUS]))/g, (_, all: string, places: string, isLong: string, which: string) => {
      if (all === "%") return "%";
      if (all === "P") return (real > 0 ? ((user + system) / real) * 100 : 0).toFixed(2);
      const n = which === "R" ? real : which === "U" ? user : system;
      const digits = places === "" ? 3 : Math.min(3, Number(places));
      return isLong ? long(n, digits) : n.toFixed(digits);
    });
    if (template !== "") io.err.write({ ...rawText(text + "\n", "error"), info: true });
    return status;
  }

  /**
   * Run something in a subshell: what it changes in the shell is undone after,
   * its redirections included. `body` gets its own descriptors.
   */
  *isolated(body: (io: IO) => Running, io: IO, script = false): Running {
    const { sh } = this;
    const saved = sh.saveState();
    const own = { ...io };
    const streams = this.streams.length;
    // Traps stay behind, except the signals nobody listens to and the ones for commands.
    sh.traps = Object.fromEntries(Object.entries(saved.traps).filter(([name, command]) => command === "" || (!script && ((name === "ERR" && sh.options.has("E")) || (/^(DEBUG|RETURN)$/.test(name) && sh.options.has("T"))))));
    sh.subshell = script ? 0 : sh.subshell + 1;
    try {
      const status = yield* this.withExitTrap(body(own), own);
      yield* this.finish(streams, true);
      return status;
    } finally {
      this.streams.length = Math.min(this.streams.length, streams);
      sh.restoreState(saved);
    }
  }

  // ---- <(...) and >(...) ------------------------------------------------------------

  /** A name for a file with what a command prints, or for one it will read. */
  private *process(p: Part & { t: "process" }, io: IO): Running<string> {
    const { streams } = this.sh;
    let fd = 63;
    while (streams.has(fd)) fd--;
    streams.set(fd, { content: "" });
    this.streams.push({ fd, io: { ...io }, src: p.into ? p.src : undefined });
    if (!p.into) {
      const capture = new Capture(this.screen);
      yield* this.isolated((own) => this.source(p.src, own), { ...io, out: capture });
      streams.get(fd)!.content = capture.text;
    }
    return `/dev/fd/${fd}`;
  }

  /** The command that used them ended: whoever reads what it wrote runs now. */
  private *finish(from: number, all = false): Running<void> {
    const ended = this.streams.slice(from).filter((s) => all || !s.kept);
    this.streams = this.streams.filter((s) => !ended.includes(s));
    for (const { fd, src, io } of ended.reverse()) {
      const text = this.sh.streams.get(fd)?.content ?? "";
      this.sh.streams.delete(fd);
      if (src !== undefined) yield* this.isolated((own) => this.source(src, own), { ...io, in: new Input(text) });
    }
  }

  // ---- Commands ---------------------------------------------------------------

  *node(n: Node, io: IO): Running {
    const streams = this.streams.length;
    const status = yield* this.run(n, io);
    if (this.streams.length > streams) yield* this.finish(streams);
    return status;
  }

  private *run(n: Node, io: IO): Running {
    this.countStep();
    if (this.trapping.size === 0 || this.trapping.has("EXIT")) this.sh.lineNumber = n.line;
    let inner = io;
    const bare = n.kind === "simple" && n.words.length === 0;
    if (n.kind === "simple" && !(bare && n.assignments.length === 0)) yield* this.about(n.src, io);
    // The words come first: `echo "$(cat f)" > f` reads f before it is emptied.
    this.substitutionStatus = 0;
    const argv = n.kind === "simple" ? yield* this.words(n.words, io) : [];
    if (n.redirections.length > 0 && !bare) {
      // `exec > file` changes where the shell itself writes from now on.
      const forGood = n.kind === "simple" && n.words.length === 1 && n.words[0].raw === "exec";
      const streams = this.streams.length;
      const redirected = yield* this.redirect(n.redirections, io);
      if (!redirected) return 1;
      if (forGood) {
        // >(...) is read when the script ends, so at the prompt nobody would see it.
        if (this.streams.length > streams && !this.sh.script) {
          this.screen.write(noteLine("(exec > >(...) only works in scripts here)"));
          return 1;
        }
        for (const s of this.streams.slice(streams)) s.kept = true;
        Object.assign(io, redirected);
        return 0;
      }
      inner = redirected;
    }

    switch (n.kind) {
      case "simple": {
        this.unwritten = "";
        const status = yield* this.simple(n, argv, inner);
        if (!this.unwritten) return status;
        const name = n.words[0]?.raw ?? "";
        this.error(io, `${Object.hasOwn(builtins, name) || SHELL_COMMANDS.has(name) ? this.where() : ""}${name}: write error: ${this.unwritten}`);
        this.unwritten = "";
        return 1;
      }
      case "group":
        return yield* this.list(n.body, inner);
      case "subshell":
        return yield* this.isolated((own) => this.list(n.body, own), inner);
      case "select":
        return yield* this.select(n, inner);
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
          this.trace(`for ${n.name} in ${(n.items ?? []).map((w) => w.raw).join(" ") || '"$@"'}`, io);
          this.sh.setVar(n.name, item);
          const turn = yield* this.turn(n.body, inner);
          status = turn.status;
          if (turn.stop) break;
        }
        return status;
      }
      case "cfor": {
        let status = 0;
        yield* this.arithmetic(n.init, inner, true);
        while (n.test.trim() === "" || (yield* this.arithmetic(n.test, inner, true)) !== 0) {
          const turn = yield* this.turn(n.body, inner);
          status = turn.status;
          if (turn.stop) break;
          yield* this.arithmetic(n.step, inner, true);
        }
        return status;
      }
      case "case": {
        const subject = yield* this.text(n.subject, inner);
        this.trace(`case ${n.subject.raw} in`, io);
        const flags = this.sh.shopts.has("nocasematch") ? "i" : "";
        let status = 0;
        let falling = false;
        for (const c of n.clauses) {
          let fits = falling;
          for (const p of c.patterns) fits ||= globRegex(yield* this.pattern(p, inner), flags).test(subject);
          if (!fits) continue;
          status = yield* this.list(c.body, inner);
          if (c.end === ";;") return status;
          falling = c.end === ";&";
        }
        return status;
      }
      case "function":
        this.sh.functions[n.name] = n.body;
        return 0;
      case "arith":
        yield* this.about(`((${n.src}))`, io);
        return Number((yield* this.arithmetic(n.src, inner, true)) === 0);
      case "test": {
        const operands: Operand[] = [];
        for (const w of n.words) {
          const operator = /^(&&|\|\||[()<>])$/.test(w.raw);
          operands.push({ text: yield* this.text(w, inner), pattern: yield* this.pattern(w, inner), regex: operands[operands.length - 1]?.text === "=~" ? yield* this.regex(w, inner) : undefined, operator });
        }
        return Number(!check(operands, this.sh.conditionScope, true, (term) => this.trace(`[[ ${term} ]]`, io)));
      }
    }
  }

  /** select: show a menu, read a choice, run the body, and again until something breaks out. */
  private *select(n: Node & { kind: "select" }, io: IO): Running {
    const items = n.items ? yield* this.words(n.items, io) : [...this.sh.positional];
    if (items.length === 0) return 0;
    this.trace(`select ${n.name} in ${(n.items ?? []).map((w) => w.raw).join(" ") || '"$@"'}`, io);
    const say = (text: string) => io.err.write({ ...rawText(text, "error"), info: true });
    let status = 0;
    for (let ask = true; ; ) {
      if (ask) say(menu(items, Number(textOfVar(this.sh.getVar("COLUMNS")) ?? 80) || 80));
      const prompt = textOfVar(this.sh.getVar("PS3")) ?? "#? ";
      let line: string | null | undefined;
      if (io.in) {
        say(prompt);
        line = io.in.line();
      } else line = this.sh.interactive ? yield { ask: { prompt } } : null;
      if (line === null || line === undefined) {
        io.out.write(rawText("\n"));
        return 1;
      }
      this.sh.setVar("REPLY", line);
      ask = line.trim() === "";
      if (ask) continue;
      this.sh.setVar(n.name, (/^\s*\d+\s*$/.test(line) && items[Number(line) - 1]) || "");
      const turn = yield* this.turn(n.body, io);
      status = turn.status;
      if (turn.stop) return status;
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

  /** @param shown whether `set -x` shows it: the ones between (( and )). */
  *arithmetic(src: string, io: IO, shown = false): Running {
    // $(...) and ${...} inside are expanded first, like in double quotes.
    const text = /[$`]/.test(src) ? yield* this.text(makeWord('"' + src.replace(/"/g, "") + '"'), io) : src;
    if (shown && text.trim()) this.trace(`(( ${text.trim()} ))`, io);
    return evaluate(text, this.sh.arithScope);
  }

  /** The same with every digit, however large the number. */
  private *exact(src: string, io: IO): Running<string> {
    const text = /[$`]/.test(src) ? yield* this.text(makeWord('"' + src.replace(/"/g, "") + '"'), io) : src;
    return compute(text, this.sh.arithScope).toString();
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
      this.trace(`${a.name}${a.append ? "+" : ""}=(${a.value.map((w) => w.raw).join(" ")})`, io);
      return;
    }
    let value = yield* this.text(a.value, io, true);
    this.trace(`${a.name}${a.index ? `[${a.index.raw}]` : ""}${a.append ? "+" : ""}=${value && traced(value)}`, io);
    if (a.index) {
      const key = yield* this.key(old, yield* this.text(a.index, io), io);
      this.sh.setVar(a.name, withItem(old, key, (a.append ? itemAt(old, key) ?? "" : "") + value));
      return;
    }
    if (a.append) value = this.sh.attributes[a.name]?.includes("i") ? `${textOfVar(old) || 0}+(${value})` : (textOfVar(old) ?? "") + value;
    if (exported) this.sh.envVars[a.name] = value;
    else this.sh.setVar(a.name, value);
  }

  private *simple(n: Node & { kind: "simple" }, argv: string[], io: IO): Running {
    const last = argv[argv.length - 1];

    if (argv.length === 0) {
      for (const a of n.assignments) yield* this.assign(a, io);
      // `> file` on its own creates the file, and its failure is the status.
      if (n.words.length === 0 && n.redirections.length > 0 && !(yield* this.redirect(n.redirections, io))) return 1;
      return this.substitutionStatus;
    }

    this.sh.lastWord = last;
    if (n.assignments.length === 0) this.trace(argv.map(traced).join(" "), io);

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
    this.trace(argv.map(traced).join(" "), io);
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
    if (fn) return yield* this.callFunction(name, fn, args, io);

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
        const started = Date.now();
        const code = (yield* command.run(args, this.sh, { ...io, write, interpreter: this })) as number | undefined;
        // It waited (sleep), so a loop around it is not one that never pauses.
        if (Date.now() - started > 5) this.steps = 0;
        return code ?? status();
      }

      const live = this.isWatched(io) && command.follow ? command.follow(args, this.sh) : null;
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
      if (io.in === null && this.isLive(io, true) && command.readsKeyboard?.(args)) {
        if (command.byLine?.(args)) {
          yield* this.typed((line) => write(command.execute(args, this.sh, this.sh.commandHistory, line)));
          return status();
        }
        input = yield* this.typed();
      }
      write(command.execute(args, this.sh, this.sh.commandHistory, input));
      return status();
    }

    return yield* this.runFile(name, args, io);
  }

  /** Whether someone sees the output as it comes: in the pane, or through a pipe of filters. */
  isWatched(io: IO): boolean {
    return this.isLive(io) || io.out instanceof Flow;
  }

  /** Whether output goes straight to the pane, so the command may take its time. */
  isLive(io: IO, anyOutput = false): boolean {
    return this.sh.interactive && (anyOutput || io.out === this.screen);
  }

  /** Lines typed until Ctrl+D: what `cat` and friends read with no file. */
  *typed(each?: (line: string) => void): Running<string> {
    let text = "";
    for (;;) {
      const line = yield { ask: { prompt: "" } };
      if (line === null || line === undefined) return text;
      text += line + "\n";
      each?.(line + "\n");
    }
  }

  private *callFunction(name: string, body: Node, args: string[], io: IO): Running {
    if (this.callDepth > 200) throw new ShellError("maximum function nesting level exceeded");
    const { sh } = this;
    const { positional, calls, traps } = sh;
    const outer = traps.RETURN;
    if (!sh.options.has("T")) delete traps.RETURN;
    sh.positional = args;
    sh.locals.push({});
    sh.calls = [{ name, line: sh.lineNumber }, ...calls];
    this.callDepth++;
    try {
      let status: number;
      try {
        status = yield* this.node(body, io);
      } catch (e) {
        if (!(e instanceof Return)) throw e;
        status = e.code;
      }
      sh.lastExit = status;
      sh.lineNumber = sh.calls[0].line;
      if (traps.RETURN) yield* this.trap("RETURN", io);
      return status;
    } finally {
      this.callDepth--;
      if (outer !== undefined) traps.RETURN = outer;
      sh.positional = positional;
      sh.calls = calls;
      sh.dropLocals();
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
    const { startedAt } = this.sh;
    const { conditional } = this;
    this.conditional = 0;
    try {
      return yield* this.isolated((own) => {
        // Only exported variables cross into a new shell; aliases and functions do not.
        Object.assign(this.sh, { shellVars: { OPTIND: "1" }, functions: {}, aliases: {}, attributes: {}, readonly: new Set<string>(), dirStack: [], calls: [], pipeStatus: ["0"], locals: [], options: new Set(SET_ALWAYS), shopts: new Set(SHOPT_ALWAYS), positional: args, script: name, startedAt: Date.now(), lastExit: 0 });
        return this.source(source, own, true);
      }, io, true);
    } finally {
      this.callDepth--;
      this.conditional = conditional;
      this.sh.startedAt = startedAt;
    }
  }

  /** Run a script or a subshell, and then what it left in `trap ... EXIT`. */
  private *withExitTrap(body: Running, io: IO): Running {
    let status: number;
    const leave = function* (this: Interpreter): Running<void> {
      const { EXIT } = this.sh.traps;
      delete this.sh.traps.EXIT;
      if (!EXIT) return;
      this.sh.traps.EXIT = EXIT;
      yield* this.trap("EXIT", io);
      delete this.sh.traps.EXIT;
    };
    try {
      status = yield* body;
    } catch (e) {
      if (e instanceof Exit) {
        status = e.code;
        if (e.signal && this.sh.interactive && e.signal !== "INT") io.err.write({ ...rawText(`${e.signal === "KILL" ? "Killed" : "Terminated"}\n`, "error"), info: true });
        if (e.signal === "KILL") return status;
      } else if (e instanceof Return) status = e.code;
      else if (e instanceof ShellError && e.code !== STOPPED) {
        this.error(io, this.where() + e.message);
        status = e.code;
      } else {
        if (e instanceof Interrupt) yield* leave.call(this);
        throw e;
      }
    }
    this.sh.lastExit = status;
    try {
      yield* leave.call(this);
    } catch (e) {
      // The trap may end it with another status.
      if (!(e instanceof Exit)) throw e;
      status = e.code;
    }
    return status;
  }

  /** Parse and run text in the current shell. With `whole` it is a script: what comes before an error runs. */
  *source(source: string, io: IO, whole = false): Running {
    let program: List;
    let failure: SyntaxFailure | undefined;
    try {
      program = parse(source, (name) => (this.sh.shopts.has("expand_aliases") ? this.sh.aliases[name] : undefined), this.sh.shopts.has("extglob"));
    } catch (e) {
      if (!(e instanceof SyntaxFailure)) throw e;
      failure = e;
      program = whole ? e.before ?? [] : [];
    }
    let status = program.length > 0 ? yield* this.list(program, io) : 0;
    if (failure) {
      this.sh.lineNumber = whole ? failure.line ?? 1 : this.sh.lineNumber;
      this.error(io, this.where() + failure.message);
      // It shows the line too, when it knows which word was wrong.
      if (whole && failure.message.includes("near unexpected")) this.error(io, `${this.where()}\`${source.split("\n")[(failure.line ?? 1) - 1]}'`);
      status = 2;
    }
    return status;
  }

  // ---- Redirections ---------------------------------------------------------------

  private *redirect(list: Redirection[], io: IO): Running<IO | null> {
    const fds: Record<number, Sink | Input | null | undefined> = { ...io.fds, 0: io.in, 1: io.out, 2: io.err };
    const refuse = (text: string) => {
      this.error(io, this.where() + text);
      return null;
    };
    for (const r of list) {
      if (r.op === "heredoc" || r.op === "herestring") {
        fds[r.fd as number] = new Input((yield* this.text(r.target, io)) + (r.op === "heredoc" ? "" : "\n"));
        continue;
      }
      let { fd } = r;
      const known = r.variable && textOfVar(this.sh.getVar(r.variable));
      if (r.op === "dup") {
        const to = (yield* this.text(r.target, io)).trim();
        const from = to.replace(/(.)-$/, "$1");
        if (r.variable && to === "-") fd = Number(known);
        else if (r.variable) fd = this.freeFd(fds, r.variable);
        if (to === "-") {
          if (fd === 0) fds[0] = new Input("");
          else if (fd === 1 || fd === 2) fds[fd] = nowhere;
          else delete fds[fd as number];
          continue;
        }
        if (!/^\d+$/.test(from)) return refuse(`${r.target.raw}: ambiguous redirect`);
        if (fds[Number(from)] === undefined) return refuse(`${from}: Bad file descriptor`);
        const target = fds[Number(from)];
        // Errors sent to the output are output from then on.
        fds[fd as number] = fd === 2 && target === this.screen ? { write: (line) => this.screen.write(line.type === "error" ? { ...line, type: "output" } : line) } : target;
        if (from !== to) delete fds[Number(from)];
        continue;
      }
      const names = yield* this.words([r.target], io);
      if (names.length !== 1) return refuse(`${r.target.raw}: ambiguous redirect`);
      const path = names[0];
      if (r.variable) fd = this.freeFd(fds, r.variable);
      const open = path.match(/^\/dev\/fd\/(\d+)$|^\/dev\/std(in|out|err)$/);
      const opened = open && !this.sh.streams.has(Number(open[1])) ? Number(open[1] ?? { in: 0, out: 1, err: 2 }[open[2]]) : undefined;
      if (opened !== undefined) {
        if (fds[opened] === undefined) return refuse(`${path}: No such file or directory`);
        if (fd === "both") fds[1] = fds[2] = fds[opened];
        else fds[fd] = fds[opened];
        continue;
      }
      if (r.op === "<") {
        if (path === "/dev/null") fds[fd as number] = new Input("");
        else if (this.isOwnTerminal(path)) fds[fd as number] = null;
        else {
          const text = this.sh.readForRedirect(path);
          if ("error" in text) return refuse(`${path}: ${text.error}`);
          fds[fd as number] = new Input(text.content);
        }
        continue;
      }
      let sink: Sink;
      if (path === "/dev/null") sink = nowhere;
      else if (this.isOwnTerminal(path)) sink = this.screen;
      else {
        const file = this.sh.getFile(path);
        if (r.op === ">" && this.sh.options.has("C") && file?.type === "file" && !file.device) return refuse(`${path}: cannot overwrite existing file`);
        const problem = this.sh.openForWrite(path, r.op === ">>" || r.op === "<>");
        if (problem) return refuse(`${path}: ${problem}`);
        const absolute = this.sh.resolvePath(path);
        const write = (line: TerminalLine) => {
          if (isNote(line)) this.screen.write(line);
          else if (!this.sh.append(absolute, textOf(line))) this.unwritten = this.sh.problem;
        };
        // <> both reads and writes.
        sink = r.op === "<>" ? Object.assign(new Input(file?.content ?? ""), { write }) : { write };
      }
      if (fd === "both") fds[1] = fds[2] = sink;
      else fds[fd] = sink;
    }
    const { 0: input, 1: out, 2: err, ...rest } = fds;
    return { in: input as Input | null, out: out as Sink, err: err as Sink, fds: rest as IO["fds"] };
  }

  /** The number for {name}> file: from 10 on, and left in the variable. */
  private freeFd(fds: object, variable: string): number {
    let fd = 10;
    while (fd in fds) fd++;
    this.sh.setVar(variable, String(fd));
    return fd;
  }

  private isOwnTerminal(path: string): boolean {
    const device = path.startsWith("/dev/") ? this.sh.getFile(path)?.device : undefined;
    return device !== undefined && (device === "tty" || device === this.sh.process.tty);
  }

  // ---- Expansion ------------------------------------------------------------------

  /** Expand words into arguments: variables, $(...), splitting and file names. */
  *words(words: Word[], io: IO): Running<string[]> {
    const out: string[] = [];
    for (const w of words) {
      if (w.assigns) out.push(yield* this.text(w, io, true));
      else for (const f of yield* this.fields(w, io)) out.push(...this.fileNames(f));
    }
    return out;
  }

  /** Expand a word to one string, without splitting or matching files. */
  *text(w: Word, io: IO, assignment = false): Running<string> {
    let out = "";
    for (const [i, p] of w.parts.entries()) {
      if (p.t === "text") out += p.quoted ? p.v : i === 0 ? this.tilde(p.v, assignment) : assignment ? this.tilde(p.v, true, out) : p.v;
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

  /** Expand the right side of =~: what was quoted is not part of the expression. */
  private *regex(w: Word, io: IO): Running<string> {
    let out = "";
    for (const p of w.parts) {
      const v = p.t === "text" ? p.v : yield* this.value(p, io);
      const s = Array.isArray(v) ? v.join(" ") : v;
      out += p.quoted ? s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : s;
    }
    return out;
  }

  /** @param before what comes before it in the word: PATH=$PATH:~/bin */
  private tilde(text: string, assignment = false, before?: string): string {
    const home = this.sh.envVars.HOME ?? "/";
    const expand = (s: string) => s.replace(/^~(?=\/|$)/, home).replace(/^~root(?=\/|$)/, "/root").replace(/^~\+(?=\/|$)/, this.sh.cwd);
    return assignment ? text.split(":").map((s, i) => (i === 0 && before !== undefined && !before.endsWith(":") ? s : expand(s))).join(":") : expand(text);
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
    const ifs = textOfVar(this.sh.getVar("IFS")) ?? " \t\n";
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

    /** An unquoted value falls apart at spaces and line breaks, or at what IFS says. */
    function split(value: string) {
      splitFields(value, ifs).forEach((piece, n) => {
        if (n > 0) close();
        if (piece !== null && (piece !== "" || value !== "")) add(piece, false);
      });
    }
  }

  /** Match a field against the file system. With no match it stays as it is. */
  private fileNames(f: Field): string[] {
    if (!hasGlob(f.pattern) || this.sh.options.has("f")) return [f.text];
    const { shopts } = this.sh;
    // For the shell itself a variable counts without being exported.
    const order = byName({ envVars: { ...(this.sh.shellVars as Record<string, string>), ...this.sh.envVars } });
    const flags = shopts.has("nocaseglob") ? "i" : "";
    const hidden = (segment: string, name: string) => name.startsWith(".") && !segment.startsWith(".") && !shopts.has("dotglob");
    const names = (base: string, fits: (it: FileSystemItem) => boolean) => this.sh.getDirectory(base === "" ? "." : base).filter(fits).map((it) => it.name).sort(order);
    /** Every directory under one, that one too: what a ** goes through. */
    const under = (base: string): string[] => [base, ...names(base, (it) => it.type === "directory" && !hidden("**", it.name)).flatMap((n) => under(`${base}${n}/`))];

    const segments = splitPath(f.pattern);
    let found: string[] = [""];
    segments.forEach((segment, i) => {
      const last = i === segments.length - 1;
      const next: string[] = [];
      for (const base of found) {
        if (segment === "**" && shopts.has("globstar")) {
          if (!last) next.push(...under(base));
          else for (const dir of under(base)) next.push(...(dir === base && base !== "" ? [base] : []), ...names(dir, (it) => !hidden("**", it.name)).map((n) => dir + n));
          continue;
        }
        if (!hasGlob(segment)) {
          const path = base + unescapeGlob(segment);
          if (segment === "" ? base === "" || this.sh.isDirectory(base) : this.sh.pathExists(path)) next.push(last ? path : path + "/");
          continue;
        }
        const regex = globRegex(segment, flags);
        const fits = (it: FileSystemItem) => !hidden(segment, it.name) && regex.test(it.name) && (last || it.type === "directory" || (it.type === "link" && this.sh.isDirectory(base + it.name)));
        next.push(...names(base, fits).map((n) => base + n + (last ? "" : "/")));
      }
      found = next;
    });
    if (segments.includes("**")) found = [...new Set(found)].sort(order);
    if (found.length > 0) return found;
    if (shopts.has("failglob")) throw new ShellError(`no match: ${f.text}`);
    return shopts.has("nullglob") ? [] : [f.text];
  }

  private *value(p: Part & { t: "param" | "command" | "arith" | "process" }, io: IO): Running<string | string[]> {
    if (p.t === "arith") return yield* this.exact(p.src, io);
    if (p.t === "process") return yield* this.process(p, io);
    if (p.t === "param") return yield* this.param(p.expr, p.quoted, io);

    const capture = new Capture(this.screen);
    const interactive = this.sh.interactive;
    const inner: IO = { ...io, out: capture };
    // $(< file) is its content.
    const file = p.src.match(/^\s*<\s*([^\s<>|;&()]+)\s*$/)?.[1];
    this.depth++;
    try {
      this.substitutionStatus = yield* this.isolated((own) => this.source(file ? `cat < ${file}` : p.src, own), inner);
    } finally {
      this.depth--;
    }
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
    const prefix = expr.match(/^!([A-Za-z_]\w*)([*@])$/);
    if (prefix) {
      const names = Object.keys({ ...this.sh.envVars, ...this.sh.shellVars }).filter((n) => n.startsWith(prefix[1])).sort();
      return prefix[2] === "@" ? names : names.join(" ");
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
      if (indirect && this.sh.targetOf(name) !== name) value = this.sh.targetOf(name);
      else if (indirect && typeof value === "string") value = textOfVar(this.lookup(value));
    }

    const joined = name === "*" || index === "*";
    const finish = (v: string | string[]) => (Array.isArray(v) && joined && quoted ? v.join((textOfVar(this.sh.getVar("IFS")) ?? " ").slice(0, 1)) : v);
    // $0 comes before $1 for those who count.
    const all = index === undefined && (name === "@" || name === "*");

    if (rest === "") {
      if (value === undefined && this.sh.options.has("u")) throw new ShellError(`${name}: unbound variable`);
      return finish(value ?? "");
    }

    const how = rest.match(/^@([QUuLEPAaKk])$/)?.[1];
    if (how) {
      if (value === undefined && how !== "A") return "";
      const change = (s: string) => this.transformed(s, how, name);
      return finish(Array.isArray(value) ? value.map(change) : change(value ?? ""));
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
      if (all && Array.isArray(value)) return finish(start > 0 ? cut([this.sh.script ?? "bash", ...value]) : start === 0 ? cut([this.sh.script ?? "bash", ...value]) : cut(value));
      return Array.isArray(value) ? finish(cut(value)) : cut(value ?? "");
    }
    if (sign[0] === "^" || sign[0] === ",") {
      const only = arg === "" ? null : globRegex(yield* this.pattern(makeWord(arg), io));
      const change = (s: string) => [...s].map((c) => (only && !only.test(c) ? c : sign[0] === "^" ? c.toUpperCase() : c.toLowerCase())).join("");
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

  /** ${name@Q} and its family. */
  private transformed(s: string, how: string, name: string): string {
    const { sh } = this;
    switch (how) {
      case "Q":
      case "K":
      case "k":
        return quoteText(s);
      case "U":
        return s.toUpperCase();
      case "u":
        return s.charAt(0).toUpperCase() + s.slice(1);
      case "L":
        return s.toLowerCase();
      case "E":
        return makeWord(`$'${s.replace(/'/g, "\\'")}'`).parts.map((p) => ("v" in p ? p.v : "")).join("");
      case "P":
        return expandPrompt(sh, s);
      default: {
        const letters = letterFlags(sh, name);
        return how === "a" ? letters : `${letters ? `declare -${letters} ` : ""}${name}=${quoteText(s)}`;
      }
    }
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
        return [...sh.options].filter((o) => o.length === 1).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || (a < b ? 1 : -1)).join("") + (sh.script ? "" : "i");
    }
    return sh.getVar(name);
  }
}
