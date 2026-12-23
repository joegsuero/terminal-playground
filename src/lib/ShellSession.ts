/**
 * A single interactive shell session: cwd, environment, aliases, history and
 * the state scripts change. syntax.ts holds the grammar and interpreter.ts
 * runs it. It is framework-agnostic so multiple sessions (tmux panes) can run
 * against one shared VirtualFileSystem.
 *
 * Commands receive `this` as their `fs` argument; the session implements the
 * file-system facade they expect (resolvePath, getFile, createFile, ...).
 */
import { VirtualFileSystem, FileSystemItem, HOME } from "./vfs";
import { commands } from "@/commands/linux";
import { ArithScope, evaluate } from "./arith";
import { builtins } from "./builtins";
import type { ConditionScope } from "./condition";
import { Interpreter } from "./interpreter";
import { modeToNumber } from "./mode";
import { Exit, Interrupt, LoopControl, Pause, rawText, Return, Running, Screen, ShellError } from "./process";
import { ReplSession, ExecResult, CompletionResult, LiveStep } from "./repl";
import { Incomplete, List, Node, parse, SyntaxFailure } from "./syntax";
import { generateId } from "./terminalUtils";
import { isArray, itemAt, textOfVar, Value, withItem } from "./variables";
import { buildPrompt, prettyCwd, ANSI } from "./ansi";

const defaultEnv = (): Record<string, string> => ({
  PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  HOME,
  USER: "user",
  LOGNAME: "user",
  SHELL: "/bin/bash",
  TERM: "xterm-256color",
  LANG: "en_US.UTF-8",
  PWD: HOME,
  OLDPWD: HOME,
  HOSTNAME: "linux-playground",
});

/** Modules in commands/linux that bash itself provides. */
const SHELL_COMMANDS = new Set(["alias", "bg", "cd", "echo", "fg", "help", "history", "jobs", "kill", "printf", "pwd", "umask", "unalias"]);
const KEYWORDS = new Set("if then elif else fi for while until do done case esac in function time { } ! [[ ]]".split(" "));

export interface Located {
  kind: "alias" | "keyword" | "function" | "builtin" | "file";
  path?: string;
  /** The line `type NAME` prints. */
  description: string;
}

let nextPid = 1200;

export class ShellSession implements ReplSession {
  vfs: VirtualFileSystem;
  cwd: string = HOME;
  /** Exported variables: what commands and scripts inherit. */
  envVars: Record<string, string> = defaultEnv();
  /** Variables of this shell only (NAME=value without export), and arrays. */
  shellVars: Record<string, Value> = {};
  readonly: Set<string> = new Set();
  aliases: Record<string, string> = {};
  functions: Record<string, Node> = {};
  /** `set` options that are on: letters (e, u, x, f) and "pipefail". */
  options: Set<string> = new Set();
  /** $1, $2... */
  positional: string[] = [];
  /** One entry per running function: what its `local` variables hid. */
  locals: Record<string, { env?: string; value?: Value }>[] = [];
  /** $0 while a script runs. */
  script?: string;
  lineNumber = 1;
  commandHistory: string[] = [];
  lastExit = 0;
  /** Set by a command that ends with a status other than 0 or 1. */
  status?: number;
  /** Someone is at the keyboard: commands may wait and ask. */
  interactive = true;
  readonly pid = nextPid++;
  readonly startedAt = Date.now();
  lastBackgroundPid?: string;
  /** Commands `trap` left for a signal, or for EXIT. */
  traps: Record<string, string> = {};

  /** Lines typed so far of a command that is not complete yet. */
  private pending = "";

  constructor(vfs: VirtualFileSystem) {
    this.vfs = vfs;
    const startup = this.getFile(`${HOME}/.bashrc`)?.content;
    if (startup) this.runQuietly(startup);
  }

  // ---- File-system facade (consumed by command modules) ------------------

  get currentPath(): string {
    return this.cwd;
  }

  setCurrentPath(path: string): void {
    this.envVars.OLDPWD = this.cwd;
    this.cwd = path;
    this.envVars.PWD = path;
  }

  resolvePath(path: string, current: string = this.cwd): string {
    if (!path) return current;
    if (path === "~") path = HOME;
    else if (path.startsWith("~/")) path = HOME + path.slice(1);

    const isAbsolute = path.startsWith("/");
    const parts = isAbsolute ? [] : current.split("/").filter(Boolean);
    for (const part of path.split("/").filter(Boolean)) {
      if (part === "..") parts.pop();
      else if (part !== ".") parts.push(part);
    }
    return parts.length === 0 ? "/" : "/" + parts.join("/");
  }

  isDirectory(path: string): boolean {
    return this.vfs.isDir(this.resolvePath(path));
  }

  pathExists(path: string): boolean {
    return this.vfs.exists(this.resolvePath(path));
  }

  getFile(path: string): FileSystemItem | null {
    return this.vfs.getItem(this.resolvePath(path));
  }

  getDirectory(path: string): FileSystemItem[] {
    return this.vfs.list(this.resolvePath(path));
  }

  createDirectory(path: string, parents = false): boolean {
    return this.vfs.mkdir(this.resolvePath(path), parents);
  }

  createFile(path: string, content = ""): boolean {
    if (path === "/dev/null") return true; // discard
    return this.vfs.writeFile(this.resolvePath(path), content);
  }

  touchFile(path: string): boolean {
    return this.vfs.touch(this.resolvePath(path));
  }

  setPermissions(path: string, permissions: string): boolean {
    return this.vfs.chmod(this.resolvePath(path), permissions);
  }

  removeItem(path: string, recursive = false): boolean {
    return this.vfs.remove(this.resolvePath(path), recursive);
  }

  copyItem(src: string, dest: string, recursive = false): boolean {
    return this.vfs.copy(this.resolvePath(src), this.resolvePath(dest), recursive);
  }

  /** Whether the user may read, write or run the file. */
  can(path: string, what: "r" | "w" | "x"): boolean {
    const item = this.getFile(path);
    return item !== null && (what !== "x" || (modeToNumber(item.permissions) & 0o111) !== 0);
  }

  /**
   * Get a file ready for `>` or `>>`. Returns why it cannot be written, in
   * bash's words, or null when it is ready.
   */
  openForWrite(path: string, append: boolean): string | null {
    const abs = this.resolvePath(path);
    const item = this.vfs.getItem(abs);
    if (item?.type === "directory" || path.endsWith("/")) return "Is a directory";
    const parent = abs.slice(0, abs.lastIndexOf("/")) || "/";
    if (!this.vfs.isDir(parent)) return this.vfs.exists(parent) ? "Not a directory" : "No such file or directory";
    if (!item || !append) this.vfs.writeFile(abs, "");
    return null;
  }

  /** Add text at the end of a file openForWrite prepared. */
  append(abs: string, text: string): void {
    this.vfs.writeFile(abs, (this.vfs.getItem(abs)?.content ?? "") + text);
  }

  /** Content of a file for `<` or `source`, or the reason it cannot be read. */
  readForRedirect(path: string): { content: string } | { error: string } {
    const item = this.getFile(path);
    if (!item) return { error: "No such file or directory" };
    if (item.type === "directory") return { error: "Is a directory" };
    return { content: item.content ?? "" };
  }

  // ---- Variables ----------------------------------------------------------

  getVar(name: string): Value | undefined {
    if (Object.hasOwn(this.shellVars, name)) return this.shellVars[name];
    return Object.hasOwn(this.envVars, name) ? this.envVars[name] : undefined;
  }

  setVar(name: string, value: Value): void {
    if (this.readonly.has(name)) throw new ShellError(`${name}: readonly variable`);
    if (Object.hasOwn(this.envVars, name) && !isArray(value)) this.envVars[name] = value;
    else {
      delete this.envVars[name];
      this.shellVars[name] = value;
    }
  }

  /** `local name`: hide the variable until the function returns. */
  declareLocal(name: string): void {
    const frame = this.locals[this.locals.length - 1];
    if (Object.hasOwn(frame, name)) return;
    frame[name] = { env: this.envVars[name], value: this.shellVars[name] };
    delete this.envVars[name];
    delete this.shellVars[name];
  }

  dropLocals(): void {
    for (const [name, old] of Object.entries(this.locals.pop() ?? {})) {
      delete this.envVars[name];
      delete this.shellVars[name];
      if (old.env !== undefined) this.envVars[name] = old.env;
      if (old.value !== undefined) this.shellVars[name] = old.value;
    }
  }

  /** name[index] in arithmetic: the name, and the index worked out. */
  private splitIndex(name: string): [string, string?] {
    const m = name.match(/^(\w+)\[(.+)\]$/);
    if (!m) return [name];
    return [m[1], this.getVar(m[1]) instanceof Map ? m[2] : String(evaluate(m[2], this.arithScope))];
  }

  get arithScope(): ArithScope {
    return {
      get: (name) => {
        if (/^\d+$/.test(name)) return this.positional[Number(name) - 1];
        const [base, key] = this.splitIndex(name);
        return key === undefined ? textOfVar(this.getVar(base)) : itemAt(this.getVar(base), key);
      },
      set: (name, value) => {
        const [base, key] = this.splitIndex(name);
        this.setVar(base, key === undefined ? value : withItem(this.getVar(base), key, value));
      },
    };
  }

  get conditionScope(): ConditionScope {
    return {
      file: (path) => (path === "" ? null : this.getFile(path)),
      can: (path, what) => this.can(path, what),
      get: this.arithScope.get,
      set: (name, value) => {
        // BASH_REMATCH[n], after [[ text =~ regex ]]: item 0 starts a new list.
        const [base, key] = this.splitIndex(name);
        this.setVar(base, key === undefined ? value : withItem(key === "0" ? [] : this.getVar(base), key, value));
      },
    };
  }

  /** What a subshell may change without the parent noticing. */
  saveState() {
    return {
      cwd: this.cwd,
      envVars: { ...this.envVars },
      shellVars: { ...this.shellVars },
      aliases: { ...this.aliases },
      functions: { ...this.functions },
      readonly: new Set(this.readonly),
      options: new Set(this.options),
      positional: this.positional,
      script: this.script,
      lineNumber: this.lineNumber,
      traps: { ...this.traps },
    };
  }

  restoreState(saved: ReturnType<ShellSession["saveState"]>): void {
    Object.assign(this, saved);
  }

  // ---- Commands -------------------------------------------------------------

  findCommand(name: string) {
    return Object.hasOwn(commands, name) ? commands[name] : undefined;
  }

  get commandNames(): string[] {
    const names = [commands, builtins, this.aliases, this.functions].flatMap(Object.keys);
    return [...new Set(names)].filter((n) => /^\w/.test(n));
  }

  /** What a name stands for, in the order the shell looks it up. */
  locate(name: string): Located | null {
    if (Object.hasOwn(this.aliases, name)) return { kind: "alias", description: `${name} is aliased to \`${this.aliases[name]}'` };
    if (KEYWORDS.has(name)) return { kind: "keyword", description: `${name} is a shell keyword` };
    if (Object.hasOwn(this.functions, name)) return { kind: "function", description: `${name} is a function` };
    if (Object.hasOwn(builtins, name) || SHELL_COMMANDS.has(name)) return { kind: "builtin", description: `${name} is a shell builtin` };
    const path = this.findCommand(name) ? `/usr/bin/${name}` : this.findProgram(name);
    return path ? { kind: "file", path, description: `${name} is ${path}` } : null;
  }

  /** Whether other programs (env, xargs, find) can run it: it exists outside the shell. */
  isProgram(name: string): boolean {
    return this.findCommand(name) !== undefined || ["test", "[", "true", "false"].includes(name) || this.findProgram(name) !== undefined;
  }

  /** A script by its path, or by its name in one of the $PATH directories. */
  findProgram(name: string): string | undefined {
    const runs = (p: string) => this.getFile(p)?.type === "file" && this.can(p, "x");
    if (name.includes("/")) return runs(name) ? name : undefined;
    const dirs = (this.envVars.PATH ?? "").split(":").filter(Boolean);
    return dirs.map((d) => `${d.replace(/\/$/, "")}/${name}`).find(runs);
  }

  // ---- History expansion --------------------------------------------------

  /** !!, !n, !-n and !prefix. Throws when nothing in the history matches. */
  private expandHistory(line: string): string {
    // Single quotes and a backslash protect the "!".
    return line.replace(/'[^']*'|\\!|\$!|!(!|-?\d+|[A-Za-z][\w-]*)/g, (match, ref: string | undefined) => {
      if (ref === undefined) return match;
      const history = this.commandHistory;
      let found: string | undefined;
      if (ref === "!") found = history[history.length - 1];
      else if (/^-?\d+$/.test(ref)) {
        const n = parseInt(ref, 10);
        found = history[n < 0 ? history.length + n : n - 1];
      } else found = [...history].reverse().find((c) => c.startsWith(ref));
      if (found === undefined) throw new ShellError(`${match}: event not found`);
      return found;
    });
  }

  // ---- Execution ----------------------------------------------------------

  private failure(message: string, code: number): ExecResult {
    this.lastExit = code;
    return { lines: [{ id: generateId(), type: "error", content: `bash: ${message}`, timestamp: new Date() }], code };
  }

  /** Public entry point: runs a line and records it in history. */
  execute(input: string): ExecResult {
    if (!this.pending && !input.trim()) return { lines: [] };

    let line = this.pending ? input : input.trim();
    let echo: string | undefined;
    try {
      const expanded = this.expandHistory(line);
      if (expanded !== line) echo = line = expanded;
    } catch (e) {
      if (e instanceof ShellError) return this.failure(e.message, 1);
      throw e;
    }

    const source = this.pending ? `${this.pending}\n${line}` : line;
    let program: List;
    try {
      program = parse(source, (name) => this.aliases[name]);
    } catch (e) {
      if (e instanceof Incomplete) {
        this.pending = source;
        return { lines: [], echo, more: true };
      }
      if (!(e instanceof SyntaxFailure)) throw e;
      this.pending = "";
      this.commandHistory.push(source);
      return { ...this.failure(e.message, 2), echo };
    }
    this.pending = "";
    this.commandHistory.push(source);
    return { ...this.launch(program), echo };
  }

  cancel(): void {
    this.pending = "";
    this.lastExit = 130;
  }

  /** Start a program and run it until it ends or has to wait. */
  private launch(program: List): ExecResult {
    const screen = new Screen();
    const shell = new Interpreter(this, screen);
    const running = this.guarded(shell.list(program, { in: null, out: screen, err: screen.stderr }), screen);

    /** Resume it, and say what it printed and why it stopped. */
    const step = (resume: () => IteratorResult<Pause, "exit" | void>): LiveStep => {
      const { done, value } = resume();
      const lines = screen.flush();
      if (done) return { lines, next: null, done: true, exit: value === "exit" || undefined, code: this.lastExit };
      const pause = value as Pause;
      return {
        lines,
        next: "wait" in pause ? pause.wait : null,
        ask: "ask" in pause ? pause.ask : undefined,
        editor: "edit" in pause ? pause.edit : undefined,
      };
    };

    const { next, done, ...first } = step(() => running.next());
    if (done) return first;
    return {
      ...first,
      stream: {
        delay: next ?? 0,
        tick: (answer) => step(() => running.next(answer)),
        interrupt: () => step(() => running.throw(new Interrupt())).lines,
      },
    };
  }

  /** Turn everything that can cut a command line short into an exit status. */
  private *guarded(body: Running, screen: Screen): Running<"exit" | void> {
    try {
      this.lastExit = yield* body;
    } catch (e) {
      if (e instanceof Exit) {
        this.lastExit = e.code;
        return "exit";
      }
      if (e instanceof Interrupt) {
        this.lastExit = 130;
        return;
      }
      let message: string;
      if (e instanceof ShellError) message = e.message;
      else if (e instanceof Return) message = "return: can only `return' from a function or sourced script";
      else if (e instanceof LoopControl) message = `${e.kind}: only meaningful in a \`for', \`while', or \`until' loop`;
      else throw e;
      screen.write(rawText(`bash: ${message}\n`, "error"));
      this.lastExit = e instanceof ShellError ? e.code : 1;
    }
  }

  /** Run source text with nobody watching: no output, no questions. */
  private runQuietly(source: string): void {
    this.interactive = false;
    try {
      const { stream } = this.launch(parse(source));
      stream?.interrupt();
    } catch (e) {
      if (!(e instanceof SyntaxFailure) && !(e instanceof Incomplete)) throw e;
    } finally {
      this.interactive = true;
      this.lastExit = 0;
    }
  }

  // ---- ReplSession surface -----------------------------------------------

  prompt(): string {
    return this.pending ? "> " : buildPrompt(this);
  }

  welcome(): string {
    return (
      ANSI.bold + "Linux sandbox" + ANSI.reset +
      ANSI.dim + " — nothing you do here can break anything." + ANSI.reset + "\r\n" +
      ANSI.dim + "Type " + ANSI.reset + ANSI.brightGreen + "help" + ANSI.reset +
      ANSI.dim + " for commands · " + ANSI.reset + ANSI.brightGreen + "Ctrl+B %" + ANSI.reset +
      ANSI.dim + " splits the pane · your files are saved in this browser." + ANSI.reset +
      "\r\n\r\n"
    );
  }

  getStatus(): string {
    return prettyCwd(this.cwd);
  }

  saveEditorFile(path: string, content: string): void {
    // Like vim and nano, end the last line.
    this.createFile(path, content === "" || content.endsWith("\n") ? content : content + "\n");
  }

  complete(before: string): CompletionResult {
    // Only the command being typed matters: what follows the last | && ; or (.
    const current = before.slice(before.search(/[^|&;(]*$/)).trimStart();
    const word = current.match(/(\S*)$/)?.[1] ?? "";

    if (!/\s/.test(current) && !word.includes("/")) {
      return { word, options: this.commandNames.filter((n) => n.startsWith(word)).sort() };
    }

    const slash = word.lastIndexOf("/");
    const dirPrefix = slash >= 0 ? word.slice(0, slash + 1) : "";
    const base = word.slice(slash + 1);
    const options = this.getDirectory(this.resolvePath(dirPrefix || "."))
      .filter((it) => it.name.startsWith(base) && (base.startsWith(".") || !it.name.startsWith(".")))
      .map((it) => dirPrefix + it.name + (it.type === "directory" ? "/" : ""))
      .sort();
    return { word, options };
  }
}
