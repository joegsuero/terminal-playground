/**
 * A single interactive shell session: cwd, environment, aliases, history and
 * the state scripts change. syntax.ts holds the grammar and interpreter.ts
 * runs it. It is framework-agnostic so multiple sessions (tmux panes) can run
 * against one shared VirtualFileSystem.
 *
 * Commands receive `this` as their `fs` argument; the session implements the
 * file-system facade they expect (resolvePath, getFile, createFile, ...).
 */
import { shortName, SystemFiles } from "./liveFiles";
import { VirtualFileSystem, FileSystemItem, HOME, newFile, programIn } from "./vfs";
import { commands } from "@/commands/linux";
import type { Command } from "@/types/types";
import { blocked, findUser, listGroups, lockedIn, permits, ROOT, User } from "./access";
import { ArithScope, evaluate } from "./arith";
import { builtins } from "./builtins";
import { join } from "./bytes";
import { completeLine, Completer } from "./complete";
import type { ConditionScope } from "./condition";
import { Interpreter } from "./interpreter";
import { isTerminal, readDevice } from "./devices";
import { Job, Jobs } from "./jobs";
import { Machine, Process } from "./machine";
import { PACKAGES, Packages } from "./packages";
import { Services } from "./services";
import { modeToNumber, modeToString } from "./mode";
import { SIGNALS, Exit, Interrupt, LoopControl, noteLine, Pause, rawText, Return, Running, Screen, ShellError, waitOf } from "./process";
import type { ReplSession, ExecResult, CompletionResult, LiveRun, LiveStep, PaneSize } from "./repl";
import { Incomplete, List, Node, parse, SyntaxFailure } from "./syntax";
import { generateId } from "./terminalUtils";
import { isArray, itemAt, textOfVar, Value, withItem } from "./variables";
import { askServer, Host, LOCAL, ParsedUrl, request, WebResult } from "./web";
import { prettyCwd, ANSI } from "./ansi";
import { DEFAULT_PS1, expandPrompt } from "./prompt";

const defaultEnv = (): Record<string, string> => ({
  PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games",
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
export const SHELL_COMMANDS = new Set(["alias", "cd", "echo", "help", "history", "kill", "printf", "pwd", "umask", "unalias"]);
/** Of those, the ones that are also programs, for `env`, `xargs` or `sudo` to run. */
const BOTH = new Set(["echo", "kill", "printf", "pwd"]);
/** Programs that builtins.ts has the code of. */
const BUILTIN_PROGRAMS = ["[", "false", "test", "true"];
const KEYWORDS = new Set("if then elif else fi for while until do done case esac in function time { } ! [[ ]]".split(" "));

/** `set -o` names that have a letter: options are kept by it. */
export const LONG_OPTIONS: Record<string, string> = { allexport: "a", errexit: "e", noglob: "f", nounset: "u", verbose: "v", noclobber: "C", noexec: "n", xtrace: "x", errtrace: "E", functrace: "T" };

export interface Located {
  kind: "alias" | "keyword" | "function" | "builtin" | "file";
  path?: string;
  /** The line `type NAME` prints. */
  description: string;
}

/** A job as `jobs` lists it. */
export const jobLine = (job: Job, mark = "+", pid = false): string => {
  const state = job.state === "Done" && job.code !== 0 ? `Exit ${job.code}` : job.state;
  return `[${job.id}]${mark}  ${pid ? `${job.process.pid} ` : ""}${state.padEnd(24)}${job.command}${job.state === "Running" ? " &" : ""}`;
};

const textLine = (content: string): ExecResult["lines"][number] => ({ id: generateId(), type: "output", content, timestamp: new Date() });

/** An object without the fields that are undefined, to go over the usual ones. */
const defined = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Where a shell opens, when it is not the Linux playground. */
export interface ShellOptions {
  hostname?: string;
  cwd?: string;
  user?: User;
  /** The whole environment, in place of the usual one. */
  env?: Record<string, string>;
  machine?: Machine;
  /** How it shows in the list of processes. */
  command?: string;
  /** It runs by itself on `machine`, for a unit or on its own, away from any terminal. */
  service?: { unit?: string; pid?: number; memory?: number; started?: number };
}

/** The file that is always empty, and forgets what it is given. */
const NULL = { path: "/dev/null", item: { ...newFile("null", "", "root", "crw-rw-rw-"), device: "null" } };

/** Commands ~/.bash_history keeps, as HISTSIZE says. */
const HISTORY_SIZE = 1000;

export interface CopyOptions {
  recursive?: boolean;
  /** What the copy keeps: "timestamps", "mode", "ownership" (only for root) or "all". */
  preserve?: string[];
  /** Links: copy what they lead to, the links themselves, or only follow the ones given by name. */
  links?: "follow" | "keep" | "top";
}

interface Guest {
  shell: ShellSession;
  /** The command that opened it. */
  opener: LiveRun;
}

export class ShellSession implements ReplSession {
  vfs: VirtualFileSystem;
  cwd: string = HOME;
  /** Who runs the commands. `sudo` and `su` change it. */
  user: User;
  /** Users to go back to when the shells `su` and `sudo -i` opened are left. */
  private outer: { user: User; envVars: Record<string, string>; cwd: string }[] = [];
  /** Permission bits new files do not get. */
  umask = 0o022;
  /** Why the last change to a file was refused. */
  problem = "";
  /** Exported variables: what commands and scripts inherit. */
  envVars: Record<string, string> = defaultEnv();
  /** Variables of this shell only (NAME=value without export), and arrays. */
  shellVars: Record<string, Value> = { PS1: DEFAULT_PS1, PS2: "> " };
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
  private history: string[] = [];
  /** Where the history is kept for the next visit. Containers do not keep it. */
  private historyFile?: string;
  lastExit = 0;
  /** Set by a command that ends with a status other than 0 or 1. */
  status?: number;
  /** Someone is at the keyboard: commands may wait and ask. */
  interactive = true;
  readonly machine: Machine;
  readonly process: Process;
  /** Commands left running with `&`. */
  readonly jobs: Jobs;
  /** The size of the pane. Shells opened from this one share it. */
  size: PaneSize = {};
  /** Set by the line editor: go on with the running command now. */
  wake?: () => void;
  /** Output of a job while the prompt is waiting. Set by the line editor. */
  onOutput?: (lines: ExecResult["lines"]) => void;
  readonly startedAt = Date.now();
  lastBackgroundPid?: string;
  /** Commands `trap` left for a signal, or for EXIT. */
  traps: Record<string, string> = {};

  /** What it calls itself in its messages: bash, or sh. */
  shellName = "bash";
  /** The shell the user is in now, opened by a command that waits for it. */
  private guest?: Guest;
  /** The computer went away (its container stopped): why, for the user. */
  closed?: string;

  private screen = new Screen();
  /** A command is running, or waiting for something. */
  private busy = false;
  /** Lines typed so far of a command that is not complete yet. */
  private pending = "";

  constructor(vfs: VirtualFileSystem, options: ShellOptions = {}) {
    this.vfs = vfs;
    if (options.env) this.envVars = options.env;
    if (options.hostname) this.envVars.HOSTNAME = options.hostname;
    if (options.cwd && vfs.isDir(options.cwd)) this.cwd = this.envVars.PWD = this.envVars.OLDPWD = options.cwd;
    this.user = options.user ?? findUser(vfs, "user") ?? ROOT;
    this.machine = options.machine ?? Machine.of(vfs);
    const { service } = options;
    this.process = this.machine.start({ ppid: service ? 1 : options.machine ? 0 : 812, user: this.user.name, tty: service ? "?" : this.machine.newTerminal(), command: options.command ?? "-bash", memory: 5_208, ...this.whereabouts(), ...defined(service ?? {}) });
    if (!service) this.machine.terminals.set(this.process.tty, (text) => this.receive(text));
    this.ownsPrograms = !options.machine || service !== undefined;
    if (!options.machine) this.machine.packages ??= new Packages(vfs, (name) => BUILTIN_PROGRAMS.includes(name) || this.programCode(name) !== undefined, this.ownPackages());
    vfs.live ??= new SystemFiles({
      machine: this.machine,
      hostname: () => vfs.stat("/etc/hostname")?.content?.trim() || "localhost",
      idOf: (name, group) => (group ? listGroups(vfs).find((g) => g.name === name)?.gid : findUser(vfs, name)?.uid) ?? 0,
      // A container has the programs of its image, which are files in it.
      ...(this.ownsPrograms && { programs: () => this.machine.packages!.present(this.programNames()), files: () => this.machine.packages!.files() }),
    });
    if (!options.machine && !this.machine.services) {
      this.machine.services = new Services(vfs, this.machine);
      this.machine.services.boot();
    }
    this.jobs = new Jobs(
      (job) => this.machine.end(job.process.pid),
      () => {
        const lines = this.screen.flush();
        if (lines.length > 0) this.onOutput?.(lines);
      }
    );
    if (!options.machine) {
      this.historyFile = `${this.user.home}/.bash_history`;
      this.history = (vfs.getItem(this.historyFile)?.content ?? "").split("\n").filter(Boolean);
    }
    const startup = this.getFile(`${this.user.home}/.bashrc`)?.content;
    if (startup) this.runQuietly(startup);
  }

  /** What /proc says about a process of this shell. */
  private whereabouts() {
    return { cwd: () => this.cwd, env: () => this.envVars };
  }

  /** Text for this terminal that no command of this shell wrote. */
  private receive(text: string): void {
    this.screen.write(rawText(text));
    if (!this.busy) this.onOutput?.(this.screen.flush());
  }

  /** Tell the computer which program runs now. */
  announce(command: string): void {
    this.machine.ask({ ppid: this.pid, user: this.user.name, tty: this.process.tty, command, ...this.whereabouts() });
  }

  get columns(): number | undefined {
    return this.size.columns;
  }
  get rows(): number | undefined {
    return this.size.rows;
  }

  get pid(): number {
    return this.process.pid;
  }

  /** A copy that can go its own way: what `&` runs its command in. */
  fork(): ShellSession {
    return Object.assign(Object.create(Object.getPrototypeOf(this)), this, this.saveState(), { locals: [...this.locals] });
  }

  startJob(command: string, body: Running, announce?: (line: string) => void): void {
    const process = this.machine.start({ ppid: this.pid, user: this.user.name, tty: this.process.tty, command });
    const job = this.jobs.start(process, command, body, !announce);
    this.lastBackgroundPid = String(process.pid);
    announce?.(`[${job.id}] ${process.pid}`);
    this.jobs.step(job);
  }

  close(): void {
    this.guest?.opener.interrupt();
    this.guest = undefined;
    this.jobs.stopAll();
    this.machine.terminals.delete(this.process.tty);
    this.machine.end(this.pid);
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

  /**
   * The absolute path a command means. Links stay in it, except where the
   * system follows them before it can go on: `link/..` is the directory above
   * the one the link leads to, and `link/` is that directory.
   */
  resolvePath(path: string, current: string = this.cwd): string {
    if (!path) return current;
    path = this.expandHome(path);
    let at = path.startsWith("/") || current === "/" ? "" : current;
    for (const part of path.split("/")) {
      if (part === "..") {
        const real = this.vfs.resolve(at || "/") ?? at;
        at = real.slice(0, real.lastIndexOf("/"));
      } else if (part !== "" && part !== ".") at += `/${part}`;
    }
    if (/\/\.?$/.test(path) && at) at = this.vfs.resolve(at) ?? at;
    return at || "/";
  }

  private expandHome(path: string): string {
    return path === "~" ? this.user.home : path.startsWith("~/") ? this.user.home + path.slice(1) : path;
  }

  /** The path as it reads, taking `..` away with the name before it: what `cd` does. */
  logicalPath(path: string): string {
    path = this.expandHome(path);
    const parts = path.startsWith("/") ? [] : this.cwd.split("/").filter(Boolean);
    for (const part of path.split("/")) {
      if (part === "..") parts.pop();
      else if (part !== "" && part !== ".") parts.push(part);
    }
    return `/${parts.join("/")}`;
  }

  /** Where a path leads through every link, or null when they go in circles. */
  realPath(path: string): string | null {
    return this.vfs.resolve(this.resolvePath(path));
  }

  isDirectory(path: string): boolean {
    return this.getFile(path)?.type === "directory";
  }

  pathExists(path: string): boolean {
    return this.getFile(path) !== null;
  }

  /** What a path leads to; null when it is not there or cannot be reached. */
  getFile(path: string): FileSystemItem | null {
    const abs = this.resolvePath(path);
    if (abs === NULL.path) return NULL.item;
    const item = blocked(this.vfs, abs, this.user) ? null : this.vfs.stat(abs);
    // "notes.txt/" is nothing: a slash at the end asks for a directory.
    return item && item.type !== "directory" && path.endsWith("/") ? null : item;
  }

  /** The entry with this name: a link is itself, not what it leads to. */
  getEntry(path: string): FileSystemItem | null {
    if (path.endsWith("/")) return this.getFile(path);
    const abs = this.resolvePath(path);
    if (abs === NULL.path) return NULL.item;
    return blocked(this.vfs, abs, this.user, false) ? null : this.vfs.getItem(abs);
  }

  /** Whether the name is a link, even with a slash after it. */
  isLink(path: string): boolean {
    return this.getEntry(path.replace(/(.)\/+$/, "$1"))?.type === "link";
  }

  /** Whether two paths are names of one file. */
  sameFile(a: string, b: string): boolean {
    const [x, y] = [this.getFile(a), this.getFile(b)];
    return x !== null && y !== null && (this.realPath(a) === this.realPath(b) || (x.inode !== undefined && x.inode === y.inode));
  }

  /** What a directory holds, or nothing if the user may not list it. */
  getDirectory(path: string): FileSystemItem[] {
    return this.can(path, "r") ? this.vfs.list(this.resolvePath(path)) : [];
  }

  /** Why getFile found nothing. */
  whyMissing(path: string): string {
    const abs = this.resolvePath(path);
    return blocked(this.vfs, abs, this.user) ?? (this.vfs.stat(abs) ? "Not a directory" : "No such file or directory");
  }

  // What follows changes files. Each returns false when it cannot, and leaves
  // the reason in `problem`, worded like the system's own message.

  private refuse(reason: string | null): boolean {
    this.problem = reason ?? "";
    return reason === null;
  }

  createDirectory(path: string, parents = false): boolean {
    const abs = this.resolvePath(path);
    if (parents) {
      const parts = abs.split("/").filter(Boolean);
      return parts.every((_, i) => {
        const level = "/" + parts.slice(0, i + 1).join("/");
        if (!this.vfs.getItem(level)) return this.createDirectory(level);
        return this.vfs.isDir(level) || this.refuse(i === parts.length - 1 ? "File exists" : "Not a directory");
      });
    }
    if (this.getEntry(abs)) return this.refuse("File exists");
    if (!this.refuse(lockedIn(this.vfs, abs, this.user))) return false;
    this.vfs.mkdir(abs);
    this.claim(abs, 0o777);
    return true;
  }

  createFile(path: string, content = ""): boolean {
    if (path === NULL.path) return true; // discard
    if (!this.refuse(this.openForWrite(path, true))) return false;
    const device = this.getFile(path)?.device;
    if (device) return this.writeDevice(device, content);
    return this.vfs.writeFile(this.resolvePath(path), content);
  }

  /** Send text to one of the files of /dev. */
  private writeDevice(device: string, text: string): boolean {
    if (device === "full") return this.refuse("No space left on device");
    if (device.startsWith("sd")) return this.refuse("Operation not permitted");
    if (isTerminal(device)) this.machine.terminals.get(device === "tty" ? this.process.tty : device)?.(text);
    return true;
  }

  /** Make a symbolic link to `target`, as it is written. */
  createLink(target: string, path: string): boolean {
    const abs = this.resolvePath(path);
    if (this.getEntry(abs)) return this.refuse("File exists");
    if (!this.refuse(lockedIn(this.vfs, abs, this.user))) return false;
    this.vfs.symlink(target, abs);
    this.vfs.chown(abs, this.user.name, this.user.groups[0]);
    return true;
  }

  /** Give a file another name. A link gets one too: it is not followed. */
  createHardLink(source: string, path: string): boolean {
    const [from, to] = [this.resolvePath(source), this.resolvePath(path)];
    if (!this.getEntry(from)) return this.refuse(this.whyMissing(source));
    if (this.getEntry(to)) return this.refuse("File exists");
    if (!this.refuse(lockedIn(this.vfs, to, this.user))) return false;
    return this.vfs.link(from, to) || this.refuse("Invalid cross-device link");
  }

  touchFile(path: string): boolean {
    const abs = this.resolvePath(path);
    const item = this.getFile(abs);
    if (!item) return this.createFile(path);
    if (item.owner !== this.user.name && !permits(item, this.user, "w")) return this.refuse("Permission denied");
    return this.vfs.touch(abs);
  }

  setPermissions(path: string, permissions: string): boolean {
    const item = this.getFile(path);
    if (!item) return this.refuse(this.whyMissing(path));
    const abs = this.realPath(path)!;
    if (item.owner !== this.user.name && this.user.uid !== 0) return this.refuse("Operation not permitted");
    if (this.vfs.isReadOnly(abs)) return this.refuse("Read-only file system");
    return this.vfs.chmod(abs, permissions);
  }

  /** @param itself change a link, and not what it leads to. */
  setOwner(path: string, owner?: string, group?: string, itself = false): boolean {
    const item = itself ? this.getEntry(path) : this.getFile(path);
    if (!item) return this.refuse(this.whyMissing(path));
    const abs = itself ? this.resolvePath(path) : this.realPath(path)!;
    // Only root gives files away. An owner may choose among their own groups.
    const allowed = this.user.uid === 0 || (item.owner === this.user.name && (owner ?? item.owner) === item.owner && (group === undefined || this.user.groups.includes(group)));
    if (!allowed) return this.refuse("Operation not permitted");
    if (this.vfs.isReadOnly(abs)) return this.refuse("Read-only file system");
    return this.vfs.chown(abs, owner ?? item.owner, group ?? item.group);
  }

  /** Make something another program left here belong to the user. */
  takeOver(path: string): void {
    const abs = this.resolvePath(path);
    this.vfs.chown(abs, this.user.name, this.user.groups[0]);
    if (this.vfs.getItem(abs)?.type === "directory") for (const child of this.vfs.list(abs)) this.takeOver(`${abs}/${child.name}`);
  }

  removeItem(path: string, recursive = false): boolean {
    const abs = this.resolvePath(path);
    const item = this.getEntry(abs);
    if (!item) return this.refuse(this.whyMissing(path));
    if (!this.refuse(this.vfs.isFixed(abs) && item.type !== "directory" ? "Operation not permitted" : lockedIn(this.vfs, abs, this.user))) return false;
    if (item.type === "directory") {
      if (!recursive) return this.refuse("Is a directory");
      const inside = this.vfs.list(abs);
      if (inside.length > 0 && !this.can(abs, "r")) return this.refuse("Permission denied");
      for (const child of inside) if (!this.removeItem(`${abs}/${child.name}`, true)) return false;
    }
    // What cannot go although it may be written: something is mounted there.
    return this.vfs.remove(abs, true) || this.refuse("Device or resource busy");
  }

  /** @param dest the name of the copy. */
  copyItem(src: string, dest: string, options: CopyOptions = {}): boolean {
    const from = this.resolvePath(src);
    const { recursive = false, preserve = [], links = recursive ? "keep" : "follow" } = options;
    const item = links === "keep" ? this.getEntry(from) : this.getFile(from);
    if (!item) return this.refuse(this.whyMissing(src));
    const to = this.resolvePath(dest);
    // What it keeps of the original, for whoever may set it.
    const finish = () => {
      const keeps = (what: string) => preserve.includes(what) || preserve.includes("all");
      const { modified, owner, group, permissions } = item;
      const kept = { ...(keeps("timestamps") && { modified }), ...(keeps("mode") && { permissions }), ...(keeps("ownership") && this.user.uid === 0 && { owner, group }) };
      if (Object.keys(kept).length > 0) this.vfs.put(to, { ...this.vfs.getItem(to)!, ...kept });
      return true;
    };
    if (item.type === "link") {
      if (this.vfs.exists(to) && !this.removeItem(to)) return false;
      return this.createLink(item.target!, to) && finish();
    }
    if (!this.can(from, "r")) return this.refuse("Permission denied");
    if (item.type === "directory") {
      if (!recursive) return this.refuse("Is a directory");
      if ((to + "/").startsWith(this.vfs.resolve(from) + "/")) return this.refuse("cannot copy a directory into itself");
      const fresh = !this.vfs.exists(to);
      if (fresh && !this.createDirectory(to)) return false;
      // Only what is named on the command line is followed with -H.
      const inside: CopyOptions = { ...options, links: links === "top" ? "keep" : links };
      const copied = this.vfs.list(from).map((child) => this.copyItem(`${from}/${child.name}`, `${to}/${child.name}`, inside)).every(Boolean);
      if (fresh) this.vfs.chmod(to, modeToString(modeToNumber(item.permissions) & ~this.umask, "d"));
      return copied && finish();
    }
    const existed = this.vfs.exists(to);
    if (!this.createFile(to, item.content)) return false;
    // A new copy keeps the mode, but it belongs to whoever made it.
    if (!existed) this.vfs.chmod(to, modeToString(modeToNumber(item.permissions) & ~this.umask, "-"));
    return finish();
  }

  /**
   * Rename: the file keeps its owner, mode and date.
   * @param dest its new name.
   */
  moveItem(src: string, dest: string): boolean {
    const from = this.resolvePath(src);
    const item = this.getEntry(from);
    if (!item) return this.refuse(this.whyMissing(src));
    const to = this.resolvePath(dest);
    if (from === to) return this.refuse("are the same file");
    if ((to + "/").startsWith(from + "/")) return this.refuse("cannot move a directory into itself");
    const target = this.vfs.getItem(to);
    if (target?.type === "directory") {
      if (item.type !== "directory") return this.refuse("Is a directory");
      if (this.vfs.list(to).length > 0) return this.refuse("Directory not empty");
    }
    return this.refuse(lockedIn(this.vfs, from, this.user) ?? lockedIn(this.vfs, to, this.user)) && (this.vfs.move(from, to) || this.refuse("Device or resource busy"));
  }

  /** Make a new entry belong to the current user, with the mode umask leaves. */
  private claim(abs: string, mode: number): void {
    this.vfs.chown(abs, this.user.name, this.user.groups[0]);
    this.vfs.chmod(abs, modeToString(mode & ~this.umask, mode === 0o777 ? "d" : "-"));
  }

  /** Whether the user may read, write or run the file. */
  can(path: string, what: "r" | "w" | "x"): boolean {
    const item = this.getFile(path);
    return item !== null && permits(item, this.user, what);
  }

  /**
   * Get a file ready to be written, creating it if needed. Returns why it
   * cannot be, in the system's words, or null when it is ready.
   */
  openForWrite(path: string, append: boolean): string | null {
    if (this.resolvePath(path) === NULL.path) return null;
    const reason = blocked(this.vfs, this.resolvePath(path), this.user);
    if (reason) return reason;
    const abs = this.realPath(path)!;
    const item = this.vfs.getItem(abs);
    if (item?.type === "directory" || path.endsWith("/")) return "Is a directory";
    if (this.vfs.isReadOnly(abs)) return "Read-only file system";
    if (item && !permits(item, this.user, "w")) return "Permission denied";
    if (item?.device) return null;
    if (item && this.vfs.isFixed(abs)) return "Permission denied";
    if (!item) {
      const locked = lockedIn(this.vfs, abs, this.user);
      if (locked) return locked;
    }
    if (!item || !append) this.vfs.writeFile(abs, "");
    if (!item) this.claim(abs, 0o666);
    return null;
  }

  /** Add text at the end of a file openForWrite prepared. False when there is no room, as in /dev/full. */
  append(abs: string, text: string): boolean {
    if (abs === NULL.path) return true;
    const file = this.vfs.stat(abs);
    if (file?.device) return this.writeDevice(file.device, text);
    return this.vfs.writeFile(abs, join(file?.content ?? "", text));
  }

  /**
   * Content of a file, or the reason it cannot be read.
   * @param bytes how many are wanted, for the devices that never end.
   */
  readForRedirect(path: string, bytes?: number): { content: string } | { error: string } {
    const item = this.getFile(path);
    if (!item) return { error: this.whyMissing(path) };
    if (!permits(item, this.user, "r")) return { error: "Permission denied" };
    if (item.type === "directory") return { error: "Is a directory" };
    return { content: item.device ? readDevice(item.device, bytes) : item.content ?? "" };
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
      isLink: (path) => path !== "" && this.getEntry(path)?.type === "link",
      same: (a, b) => this.sameFile(a, b),
      can: (path, what) => this.can(path, what),
      owns: (file, group = false) => (group ? file.group === this.user.groups[0] : file.owner === this.user.name),
      option: (name) => this.options.has(LONG_OPTIONS[name] ?? name),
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
      user: this.user,
      umask: this.umask,
    };
  }

  restoreState(saved: ReturnType<ShellSession["saveState"]>): void {
    Object.assign(this, saved);
  }

  // ---- Commands -------------------------------------------------------------

  /** Whether what is in /usr/bin decides which programs there are. */
  readonly ownsPrograms: boolean;

  /** Packages this kind of computer has and others may not. */
  protected ownPackages(): string[] {
    return ["nginx"];
  }

  /** Every program this computer can run. */
  protected programNames(): string[] {
    return [...Object.keys(commands).filter((n) => !SHELL_COMMANDS.has(n) || BOTH.has(n)), ...BUILTIN_PROGRAMS];
  }

  /** The code of a program, wherever its file is. */
  protected programCode(name: string): Command | undefined {
    return Object.hasOwn(commands, name) ? commands[name] : undefined;
  }

  /** What a name typed in the shell runs: something of its own, or a program there is a file of. */
  findCommand(name: string): Command | undefined {
    if (!this.ownsPrograms || SHELL_COMMANDS.has(name)) return this.programCode(name);
    const path = this.findProgram(name);
    const program = path && programIn(this.getFile(path)?.content);
    return program ? this.programCode(program) : undefined;
  }

  /** What Ubuntu says about a program that a package would bring. */
  offerFor(name: string): string | undefined {
    const { packages } = this.machine;
    const from = packages && PACKAGES.filter((p) => p.programs.includes(name) && !p.special && !packages.isInstalled(p));
    if (!from || from.length === 0) return undefined;
    return `Command '${name}' not found, but can be installed with:\n${from.map((p) => `sudo apt install ${p.name}`).join("\n")}`;
  }

  /** What to say, besides "command not found", about a program that could be here. */
  hintFor(_name: string): string | undefined {
    return undefined;
  }

  get commandNames(): string[] {
    const programs = this.ownsPrograms ? [...SHELL_COMMANDS, ...this.pathDirs.flatMap((d) => this.getDirectory(d)).filter((f) => this.isOffered(f)).map((f) => f.name)] : Object.keys(commands);
    const names = [...programs, ...[builtins, this.aliases, this.functions].flatMap((o) => Object.keys(o))];
    return [...new Set(names)].filter((n) => /^\w/.test(n));
  }

  /** What a name stands for, in the order the shell looks it up. */
  locate(name: string): Located | null {
    if (Object.hasOwn(this.aliases, name)) return { kind: "alias", description: `${name} is aliased to \`${this.aliases[name]}'` };
    if (KEYWORDS.has(name)) return { kind: "keyword", description: `${name} is a shell keyword` };
    if (Object.hasOwn(this.functions, name)) return { kind: "function", description: `${name} is a function` };
    if (Object.hasOwn(builtins, name) || SHELL_COMMANDS.has(name)) return { kind: "builtin", description: `${name} is a shell builtin` };
    const path = this.whereIs(name);
    return path ? { kind: "file", path, description: `${name} is ${path}` } : null;
  }

  /** The file of a program. */
  whereIs(name: string): string | undefined {
    return this.findProgram(name) ?? (!this.ownsPrograms && this.findCommand(name) ? `/usr/bin/${name}` : undefined);
  }

  /** Whether other programs (env, xargs, find) can run it: it exists outside the shell. */
  isProgram(name: string): boolean {
    if (this.ownsPrograms) return this.findProgram(name) !== undefined;
    return (this.findCommand(name) !== undefined && !(SHELL_COMMANDS.has(name) && !BOTH.has(name))) || BUILTIN_PROGRAMS.includes(name) || this.findProgram(name) !== undefined;
  }

  /** A script by its path, or by its name in one of the $PATH directories. */
  findProgram(name: string): string | undefined {
    const runs = (p: string) => this.getFile(p)?.type === "file" && this.can(p, "x");
    if (name.includes("/")) return runs(name) ? name : undefined;
    return this.pathDirs.map((d) => `${d}/${name}`).find(runs);
  }

  /** Whether Tab should offer a file of $PATH: not the servers, which nobody starts by name. */
  private isOffered(file: FileSystemItem): boolean {
    if (file.type === "directory" || !file.permissions.includes("x")) return false;
    const program = programIn(file.content);
    return !program || BUILTIN_PROGRAMS.includes(program) || this.programCode(program) !== undefined;
  }

  private get pathDirs(): string[] {
    return (this.envVars.PATH ?? "").split(":").filter(Boolean).map((d) => d.replace(/\/$/, ""));
  }

  // ---- Network ----------------------------------------------------------------

  /** A host that only this computer knows (a container), or null. */
  lookup(_host: string): Host | null {
    return null;
  }

  /** Whether there is no way out to the internet. */
  get offline(): boolean {
    return false;
  }

  /** Ports with a program behind them. */
  openPorts(): { port: number; local?: boolean; name: string; pid?: number }[] {
    return [...this.machine.servers].map(([port, s]) => ({ port, local: s.local, name: shortName(s.process?.command ?? this.machine.get(1)?.command ?? ""), pid: s.process?.pid })).sort((a, b) => a.port - b.port);
  }

  /** Ask a web server for something. */
  request(url: ParsedUrl, method = "GET", data?: string): WebResult {
    if (LOCAL.test(url.host) || url.host === this.machine.journal.hostname) return askServer(this.machine.servers.get(url.port), url, method, data, "127.0.0.1");
    return request(url, method, data);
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

  // ---- Users ----------------------------------------------------------------

  /** Open a shell as another user, until `exit`. A login shell starts at home. */
  enterUser(user: User, login: boolean): void {
    this.outer.push({ user: this.user, envVars: { ...this.envVars }, cwd: this.cwd });
    this.user = user;
    Object.assign(this.envVars, { HOME: user.home, ...(login ? { USER: user.name, LOGNAME: user.name } : {}) });
    if (login) this.setCurrentPath(this.vfs.isDir(user.home) ? user.home : "/");
  }

  private leaveUser(): boolean {
    const back = this.outer.pop();
    if (!back) return false;
    Object.assign(this, back);
    return true;
  }

  // ---- Execution ----------------------------------------------------------

  private failure(message: string, code: number): ExecResult {
    this.lastExit = code;
    return { lines: [{ id: generateId(), type: "error", content: `${this.shellName}: ${message}`, timestamp: new Date() }], code };
  }

  /** Public entry point: runs a line and records it in history. */
  execute(input: string): ExecResult {
    if (this.guest) return this.inGuest(this.guest, input);
    this.machine.services?.settle();
    if (this.closed) return { lines: [noteLine(this.closed)], exit: true };
    if (!this.pending && !input.trim()) return { lines: this.jobNews() };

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
      this.remember(source, input);
      return { ...this.failure(e.message, 2), echo, source };
    }
    this.pending = "";
    this.remember(source, input);
    return { ...this.launch(program, source ?? line), echo, source };
  }

  /** Keep a line in the history. A space before it, or repeating the last one, leaves it out. */
  private remember(line: string, typed: string): void {
    if (typed.startsWith(" ") || line === this.history[this.history.length - 1]) return;
    this.history.push(line);
    this.saveHistory();
  }

  /** Every line goes to the file at once: a pane can close without warning. */
  saveHistory(): void {
    if (!this.historyFile) return;
    const existed = this.vfs.exists(this.historyFile);
    if (!this.vfs.writeFile(this.historyFile, this.history.slice(-HISTORY_SIZE).map((l) => l.replace(/\n/g, "; ") + "\n").join("")) || existed) return;
    this.vfs.chown(this.historyFile, "user", "user");
    this.vfs.chmod(this.historyFile, "-rw-------");
  }

  /**
   * Run a line in the shell a command opened. When that shell is left, the
   * command goes on, and so does whatever came after it on its line.
   */
  private inGuest(guest: Guest, input: string): ExecResult {
    const { stream, ...result } = guest.shell.execute(input);
    let run = stream;
    const pass = (step: LiveStep): LiveStep => {
      if (!step.exit || this.guest !== guest) return step;
      this.guest = undefined;
      run = guest.opener;
      const after = run.tick();
      return { ...after, lines: [...step.lines, ...after.lines] };
    };
    const { next, done, ...first } = pass({ next: stream?.delay ?? null, done: !stream, ...result });
    // Leaving is not a failure, whatever the last command in there ended with.
    if (done) return run === guest.opener ? { ...first, code: 0 } : first;
    return { ...first, stream: { delay: next ?? 0, tick: (answer) => pass(run!.tick(answer)), interrupt: () => run!.interrupt(), suspend: () => run!.suspend?.() ?? [] } };
  }

  cancel(): void {
    if (this.guest) return this.guest.shell.cancel();
    this.pending = "";
    this.lastExit = 130;
  }

  /** [1]+  Done   sleep 5: said once, before the next prompt. */
  private jobNews(): ExecResult["lines"] {
    return this.jobs.finished().map((job) => textLine(jobLine(job)));
  }

  /** Start a program and run it until it ends or has to wait. */
  private launch(program: List, source = ""): ExecResult {
    const { screen } = this;
    const shell = new Interpreter(this, screen);
    const running = this.guarded(shell.list(program, { in: null, out: screen, err: screen.stderr }), screen);

    /** The command in the list of processes, once it takes its time. */
    let process: Process | undefined;
    let killed = "";
    let last: Pause | undefined;

    /** Resume it, and say what it printed and why it stopped. */
    const step = (resume: () => IteratorResult<Pause, "exit" | void>): LiveStep => {
      this.machine.services?.settle();
      let { done, value } = resume();
      if (killed && !done) ({ done, value } = running.throw(new Interrupt()));
      const lines = screen.flush();
      this.jobs.arm();
      this.busy = !done;
      this.machine.asking = undefined;
      if (done && process) {
        this.machine.end(process.pid);
        if (killed) {
          this.lastExit = 128 + (SIGNALS[killed] ?? 15);
          if (killed !== "INT") lines.push(textLine(killed === "KILL" ? "Killed" : "Terminated"));
        }
      }
      if (done) lines.push(...this.jobNews());
      if (done) return { lines, next: null, done: true, exit: value === "exit" || undefined, code: this.lastExit };
      const pause = (last = value as Pause);
      if (!process && source && this.interactive && !this.jobs.foreground) {
        process = this.machine.start({ ppid: this.pid, user: this.user.name, tty: this.process.tty, command: shell.current || source, ...this.whereabouts() });
        process.kill = (signal) => {
          if (signal === "CONT") return true;
          if (signal === "STOP" || signal === "TSTP") return false;
          killed = signal;
          this.wake?.();
          return true;
        };
      }
      if ("attach" in pause) {
        pause.attach.size = this.size;
        this.guest = { shell: pause.attach, opener: stream };
        return { lines, next: null, done: true, code: 0 };
      }
      return {
        lines,
        next: waitOf(pause) ?? null,
        ask: "ask" in pause ? pause.ask : undefined,
        frame: "frame" in pause ? pause.frame : undefined,
      };
    };

    const stream: LiveRun = {
      delay: 0,
      tick: (answer) => step(() => running.next(answer)),
      interrupt: () => step(() => running.throw(new Interrupt())).lines,
      suspend: () => {
        const { foreground } = this.jobs;
        if (foreground) {
          // `fg` had it: it goes back to the list as it was.
          this.jobs.pause(foreground);
          running.return();
        } else {
          const { lastExit } = this;
          // The same command, whose result is its exit status.
          const status = (r: IteratorResult<Pause, unknown>): IteratorResult<Pause, number> => (r.done ? { done: true, value: this.lastExit } : (r as IteratorYieldResult<Pause>));
          const body = {
            next: (answer?: string | null) => status(running.next(answer)),
            throw: (e: unknown) => status(running.throw(e)),
            return: (code: number) => status(running.return() ?? { done: true, value: code }),
          } as unknown as Running;
          const taken = process ?? this.machine.start({ ppid: this.pid, user: this.user.name, tty: this.process.tty, command: source });
          this.jobs.pause(this.jobs.start(taken, source, body, false), last);
          process = undefined;
          this.lastExit = lastExit;
        }
        this.lastExit = 148;
        const stopped = this.jobs.find("%+")!;
        return [...screen.flush(), textLine(""), textLine(jobLine(stopped))];
      },
    };
    const { next, done, ...first } = step(() => running.next());
    return done ? first : { ...first, stream: { ...stream, delay: next ?? 0 } };
  }

  /** Turn everything that can cut a command line short into an exit status. */
  private *guarded(body: Running, screen: Screen): Running<"exit" | void> {
    try {
      this.lastExit = yield* body;
    } catch (e) {
      if (e instanceof Exit) {
        this.lastExit = e.code;
        return this.leaveUser() ? undefined : "exit";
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
      screen.write(rawText(`${this.shellName}: ${message}\n`, "error"));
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

  /** The lines typed in the shell the user is in. */
  get commandHistory(): string[] {
    return this.guest ? this.guest.shell.commandHistory : this.history;
  }

  /** The shell the user is in: this one, or one a command opened. */
  get current(): ShellSession {
    return this.guest?.shell.current ?? this;
  }

  prompt(): string {
    if (this.guest) return this.guest.shell.prompt();
    const ps = this.pending ? "PS2" : "PS1";
    return expandPrompt(this, String(this.shellVars[ps] ?? this.envVars[ps] ?? ""));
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
    return prettyCwd(this.cwd, this.user.home);
  }

  complete(before: string): CompletionResult {
    if (this.guest) return this.guest.shell.complete(before);
    return completeLine(this, before, this.completers);
  }

  /** What Tab offers for the commands only this environment has. */
  protected readonly completers: Record<string, Completer> = {};
}
