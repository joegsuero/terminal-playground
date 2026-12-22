/**
 * Running containers. The main process of a container is a generator, like any
 * command of the shell; here it moves on its own, writes to the container's
 * log, and the container lives exactly as long as it does.
 */
import type { PaneSize } from "@/lib/repl";
import { findUser, ROOT, User } from "@/lib/access";
import { ContainerSession } from "@/lib/ContainerSession";
import type { DockerEngine } from "@/lib/DockerEngine";
import { Interpreter } from "@/lib/interpreter";
import { Machine } from "@/lib/machine";
import { FOREVER, Input, Interrupt, IO, isNote, Pause, Running, Sink, textOf, waitOf } from "@/lib/process";
import { newFile } from "@/lib/vfs";
import type { DockerContainer, LogEntry } from "@/types/types";
import { detailsOf, filesOf } from "./files";
import { networkFor } from "./net";
import { assignAddresses, attachments, containerIp, DockerError, shortId } from "./util";

const SHELLS = /^(\/(usr\/)?bin\/)?(ba|a|z)?sh$/;
const SIGNALS: Record<string, number> = { HUP: 1, INT: 2, QUIT: 3, KILL: 9, TERM: 15 };
/** Lines a container keeps in its log. */
const MAX_LOGS = 1000;
/** How often someone watching a container sees what is new. */
const REFRESH = 200;

/** Whether these words open a shell for someone to type in, and not to run something. */
export const opensShell = (argv: string[]) => SHELLS.test(argv[0]) && argv.slice(1).every((a) => ["-l", "-i", "--login"].includes(a));

export class ContainerProcess {
  /** Exit status, once it ended. */
  code?: number;
  /** Shells opened with `docker exec` and `docker attach`. */
  readonly guests = new Set<ContainerSession>();
  /** Terminals that show what it prints. */
  readonly viewers = new Set<Pick<IO, "out" | "err">>();
  private body: Running;
  private pause?: Pause;
  /** Someone stopped it. */
  private asked = false;
  private due = 0;
  private timer?: ReturnType<typeof setTimeout>;
  /** Someone in front of it moves it along (docker run without -d). */
  private watched = 0;
  /** Coming back after the page was closed: it already said how it starts. */
  private muted: boolean;

  constructor(
    readonly session: ContainerSession,
    argv: string[],
    private readonly container: { tty?: boolean; logs: LogEntry[] },
    stdin: Input | null,
    private readonly ended: (code: number, asked: boolean) => void,
    muted = false
  ) {
    this.muted = muted;
    const out = this.output(false);
    const io: IO = { in: stdin ?? new Input(""), out, err: container.tty ? out : this.output(true) };
    const shell = new Interpreter(session, out);
    this.body = opensShell(argv) && container.tty ? keepOpen(session) : shell.isolated(() => shell.call(argv, io, { functions: false }), io);
    session.process.kill = (signal) => {
      this.stop(signal);
      return true;
    };
  }

  private output(err: boolean): Sink {
    return {
      write: (line) => {
        if (this.muted) return;
        for (const v of this.viewers) (err ? v.err : v.out).write(line);
        if (!isNote(line)) this.record(textOf(line), err);
      },
    };
  }

  private record(text: string, err: boolean): void {
    const { logs } = this.container;
    for (const piece of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      const last = logs[logs.length - 1];
      if (last && !last.text.endsWith("\n") && !last.err === !err) last.text += piece;
      else logs.push({ at: Date.now(), text: piece, ...(err ? { err } : {}) });
    }
    if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
  }

  /** Run it until it has to wait, or ends. */
  step(answer?: string | null): void {
    clearTimeout(this.timer);
    while (this.code === undefined) {
      const { done, value } = this.body.next(answer);
      this.muted = false;
      if (done) return this.finish(value as number);
      const pause = (this.pause = value as Pause);
      const wait = waitOf(pause) ?? ("frame" in pause ? FOREVER : undefined);
      if (wait !== undefined) {
        this.due = Date.now() + wait;
        break;
      }
      // With nobody at the keyboard a question gets no answer. A shell waits.
      if ("attach" in pause || this.watched > 0) break;
      answer = null;
    }
    this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.code !== undefined || this.watched > 0 || !this.pause || (waitOf(this.pause) ?? FOREVER) >= FOREVER) return;
    this.timer = setTimeout(() => this.step(), Math.max(0, this.due - Date.now()));
  }

  /** The page is closing: hold everything. `resume` goes on. */
  hold(): void {
    clearTimeout(this.timer);
  }
  resume(): void {
    this.schedule();
  }

  /**
   * Send it a signal. Returns whether it ended because it wanted to: a program
   * that does not listen to signals has to be killed.
   */
  stop(signal = "TERM"): boolean {
    this.asked = true;
    if (this.code !== undefined) return true;
    if (signal === "KILL") {
      this.body.return(0);
      this.finish(137);
      return true;
    }
    let result: IteratorResult<Pause, number> | undefined;
    try {
      result = this.body.throw(new Interrupt());
    } catch (e) {
      if (!(e instanceof Interrupt)) throw e;
    }
    if (result?.done) this.finish(result.value as number);
    else this.finish(signal === "TERM" ? 137 : 128 + (SIGNALS[signal] ?? 15));
    return result?.done === true;
  }

  private finish(code: number): void {
    clearTimeout(this.timer);
    this.code = code;
    for (const guest of [this.session, ...this.guests]) guest.closed = "(the container is no longer running: you are back on the host)";
    this.session.close();
    this.ended(code, this.asked);
  }

  /**
   * Show what it prints and answer what it asks, until it ends. This is
   * `docker run` without -d, and `docker attach`.
   */
  *watch(io: Pick<IO, "out" | "err">, options: { keyboard: boolean; signal: boolean }): Running {
    const viewer = { out: io.out, err: io.err };
    this.viewers.add(viewer);
    this.watched++;
    clearTimeout(this.timer);
    try {
      if (!this.pause) this.step();
      while (this.code === undefined) {
        const pause = this.pause!;
        if ("frame" in pause && options.keyboard) this.step(yield pause);
        else if ("wait" in pause || "frame" in pause) {
          yield { wait: Math.max(0, Math.min(this.due - Date.now(), REFRESH)) };
          if (this.code === undefined && Date.now() >= this.due) this.step();
        } else if (options.keyboard) this.step(yield pause);
        else this.step(null);
      }
      return this.code;
    } catch (e) {
      const typing = this.pause && "attach" in this.pause;
      if (e instanceof Interrupt && options.signal && !typing) {
        this.stop("INT");
        return this.code!;
      }
      throw e;
    } finally {
      this.viewers.delete(viewer);
      this.watched--;
      this.schedule();
    }
  }
}

/** The main process of `docker run -it ubuntu`: a shell someone types in. */
function* keepOpen(session: ContainerSession): Running {
  yield { attach: session };
  return session.lastExit;
}

/** "node", "1000", "1000:1000" -> the user, from the container's own list. */
const userIn = (fs: ReturnType<typeof filesOf>, spec: string): User => {
  if (!spec || spec === "root" || spec === "0") return ROOT;
  const [name] = spec.split(":");
  const known = findUser(fs, name);
  if (known) return known;
  if (!/^\d+$/.test(name)) throw new DockerError(`unable to find user ${name}: no matching entries in passwd file`);
  const row = (fs.getItem("/etc/passwd")?.content ?? "").split("\n").find((l) => l.split(":")[2] === name);
  return (row && findUser(fs, row.split(":")[0])) || { name, uid: Number(name), gid: Number(name), home: "/", groups: [name] };
};

const pairs = (list: string[]) => Object.fromEntries(list.map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));

export interface SessionOptions {
  user?: string;
  env?: string[];
  cwd?: string;
  tty?: boolean;
  /** The pane it is shown in. */
  size?: PaneSize;
}

/** A shell, or the place where one command runs, in a container. */
export const openSession = (engine: DockerEngine, c: DockerContainer, argv: string[], machine: Machine, o: SessionOptions = {}): ContainerSession => {
  const fs = filesOf(engine, c);
  const { spec, config } = detailsOf(engine, c.imageId, c.image);
  const user = userIn(fs, o.user ?? c.user ?? config.user);
  const cwd = o.cwd ?? (c.workdir || config.workdir || "/");
  if (!fs.isDir(cwd)) fs.mkdir(cwd, true);
  const session = new ContainerSession(fs, {
    argv,
    user,
    cwd,
    machine,
    os: spec.os,
    ports: config.ports,
    env: { ...pairs(config.env), HOSTNAME: c.hostname ?? shortId(c.id), ...(o.tty ? { TERM: "xterm" } : {}), ...pairs(c.env ?? []), ...pairs(o.env ?? []), HOME: user.home },
    network: networkFor(engine, c.id),
  });
  if (o.tty) session.size = o.size ?? { columns: 80, rows: 24 };
  return session;
};

/** Why these words cannot start a process, in the runtime's words, or null. */
export const cannotStart = (session: ContainerSession, [name]: string[]): { reason: string; code: number } | null => {
  if (!name) return { reason: "no command specified", code: 125 };
  const file = name.includes("/") ? session.getFile(name) : null;
  if (session.isProgram(name) || session.findBinary(name) || session.findCommand(name)) return null;
  if (file?.type === "file") return session.can(name, "x") ? null : { reason: `exec: "${name}": permission denied`, code: 126 };
  const base = name.match(/^\/(?:usr\/)?(?:local\/)?s?bin\/([^/]+)$/)?.[1];
  if (base && session.isProgram(base)) return null;
  return { reason: name.includes("/") ? `exec: "${name}": stat ${name}: no such file or directory` : `exec: "${name}": executable file not found in $PATH`, code: 127 };
};

/** The files Docker writes in a container when it starts. */
const writeManaged = (engine: DockerEngine, c: DockerContainer) => {
  const fs = filesOf(engine, c);
  const name = c.hostname ?? shortId(c.id);
  const file = (path: string, content: string) => fs.put(path, newFile("", content, "root"));
  const links = (c.links ?? []).map((l) => {
    const [target, alias] = l.split(":");
    const other = engine.containers.find((o) => o.name === target || o.id.startsWith(target));
    return `${(other && containerIp(other)) || "172.17.0.3"}\t${alias ?? target}${other ? ` ${shortId(other.id)} ${other.name}` : ""}\n`;
  });
  if (!fs.isDir("/etc")) return;
  file("/etc/hostname", `${name}\n`);
  file("/etc/hosts", `127.0.0.1\tlocalhost\n::1\tlocalhost ip6-localhost ip6-loopback\n${links.join("")}${attachments(c).filter((a) => a.ip).map((a) => `${a.ip}\t${name}\n`).join("")}`);
  file("/etc/resolv.conf", attachments(c)[0]?.name === "bridge" ? "nameserver 192.168.65.7\n" : "nameserver 127.0.0.11\noptions ndots:0\n");
};

/** Entrypoint and command of a container, in words. */
export const argvOf = (engine: DockerEngine, c: DockerContainer): string[] => {
  if (c.argv) return c.argv;
  const { config } = detailsOf(engine, c.imageId, c.image);
  return [...config.entrypoint, ...config.cmd];
};

/**
 * Create the main process of a container. It has not run yet: call `step` or
 * `watch`. Returns the reason when it cannot start.
 */
export const createProcess = (engine: DockerEngine, c: DockerContainer, options: { stdin?: Input | null; size?: PaneSize; muted?: boolean } = {}): ContainerProcess | { reason: string; code: number } => {
  writeManaged(engine, c);
  const argv = argvOf(engine, c);
  const session = openSession(engine, c, argv, new Machine(true), { tty: c.tty, size: options.size });
  const problem = cannotStart(session, argv);
  if (problem) return problem;
  c.logs ??= [];
  const process = new ContainerProcess(
    session,
    argv,
    c as { tty?: boolean; logs: LogEntry[] },
    options.stdin ?? null,
    (code, asked) => {
      engine.processes.delete(c.id);
      const now = engine.containers.find((o) => o.id === c.id);
      if (!now) return;
      if (now.autoRemove) forget(engine, c.id);
      else engine.update(c.id, { status: "stopped", exitCode: code, finishedAt: new Date().toISOString() });
      if (!asked && !now.autoRemove) startAgain(engine, engine.containers.find((o) => o.id === c.id)!);
    },
    options.muted
  );
  engine.processes.set(c.id, process);
  return process;
};

/** What --restart asks for when a container ends by itself. Each try waits twice as long. */
const startAgain = (engine: DockerEngine, c: DockerContainer) => {
  const [policy, max] = (c.restart ?? "no").split(":");
  const tries = c.restarts ?? 0;
  if (policy === "no" || (policy === "on-failure" && (c.exitCode === 0 || tries >= Number(max ?? Infinity)))) return;
  engine.update(c.id, { restarting: true });
  const wait = Math.min(100 * 2 ** tries, 60_000);
  engine.restarts.set(
    c.id,
    setTimeout(() => {
      const now = engine.containers.find((o) => o.id === c.id);
      if (!now?.restarting) return;
      engine.update(c.id, { restarting: undefined, restarts: tries + 1, status: "running", startedAt: new Date().toISOString() });
      const process = createProcess(engine, engine.containers.find((o) => o.id === c.id)!);
      if ("step" in process) process.step();
      else engine.update(c.id, { status: "stopped", exitCode: process.code });
    }, wait)
  );
};

export const cancelRestart = (engine: DockerEngine, id: string) => {
  clearTimeout(engine.restarts.get(id));
  engine.restarts.delete(id);
  if (engine.containers.some((c) => c.id === id && c.restarting)) engine.update(id, { restarting: undefined });
};

/** Remove a container and everything it had. */
export const forget = (engine: DockerEngine, id: string) => {
  cancelRestart(engine, id);
  engine.processes.get(id)?.stop("KILL");
  const c = engine.containers.find((o) => o.id === id);
  engine.setContainers(engine.containers.filter((o) => o.id !== id));
  engine.files.delete(id);
  // The volumes it did not give a name to go with `--rm`.
  if (c?.autoRemove) engine.removeAnonymousVolumes(c);
};

/** Bring back the main processes of the containers that were running. */
export const wake = (engine: DockerEngine) => {
  for (const { id } of engine.containers) {
    const c = engine.containers.find((o) => o.id === id)!;
    if (c.restarting) startAgain(engine, c);
    if (c.status !== "running") continue;
    // Older saves did not keep the address.
    if (!c.networks?.[0]?.ip) engine.update(c.id, { networks: assignAddresses(engine, c) });
    const running = engine.processes.get(c.id);
    if (running) {
      running.resume();
      continue;
    }
    // What it says when it starts is in its log already, unless an older save had none.
    const muted = (c.logs?.length ?? 0) > 0;
    const process = createProcess(engine, engine.containers.find((o) => o.id === id)!, { muted });
    if ("step" in process) process.step();
    else engine.update(c.id, { status: "stopped", exitCode: process.code, finishedAt: new Date().toISOString() });
  }
};

export const sleep = (engine: DockerEngine) => {
  for (const p of engine.processes.values()) p.hold();
  for (const timer of engine.restarts.values()) clearTimeout(timer);
};
