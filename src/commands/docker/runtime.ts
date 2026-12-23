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
import { emitContainer, emitNetworks, emit } from "./events";
import { detailsOf, filesOf, mountTmpfs, parseMount } from "./files";
import { startChecks, stopChecks } from "./health";
import { gatewayOf, networkFor } from "./net";
import { memoryOf, OutOfMemory } from "./serve";
import { assignAddresses, attachments, containerIp, DockerError, parseBytes, shortId } from "./util";

const SHELLS = /^(\/(usr\/)?bin\/)?(ba|a|z)?sh$/;
const SIGNALS: Record<string, number> = { HUP: 1, INT: 2, QUIT: 3, KILL: 9, USR1: 10, USR2: 12, TERM: 15, WINCH: 28 };
/** "SIGTERM", "term" or "15" -> "TERM", or null when there is no such signal. */
export const signalName = (text: string): string | null => {
  const name = text.toUpperCase().replace(/^SIG/, "");
  if (Object.hasOwn(SIGNALS, name)) return name;
  return Object.keys(SIGNALS).find((k) => String(SIGNALS[k]) === name) ?? (/^([1-9]|[1-5]\d|6[0-4])$/.test(name) ? name : null);
};
export const signalNumber = (name: string): number => SIGNALS[name] ?? (Number(name) || 15);
/** Lines a container keeps in its log. */
const MAX_LOGS = 1000;
/** How often someone watching a container sees what is new. */
const REFRESH = 200;

/** Whether these words open a shell for someone to type in, and not to run something. */
export const opensShell = (argv: string[]) => SHELLS.test(argv[0]) && argv.slice(1).every((a) => ["-l", "-i", "--login"].includes(a));

/** What the settings of a container change in its main process. */
export interface ProcessLimits {
  /** --init: signals end a program that does not listen to them. */
  init: boolean;
  /** Characters its log keeps, when max-size says so. */
  log?: number;
}

const NO_LIMITS: ProcessLimits = { init: false };

export class ContainerProcess {
  /** Exit status, once it ended. */
  code?: number;
  /** The kernel killed it for using too much memory. */
  oom = false;
  private frozen = false;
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
    muted = false,
    private readonly limits: ProcessLimits = NO_LIMITS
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
        if (isNote(line)) this.keep({ at: Date.now(), text: line.content, note: true });
        else this.record(textOf(line), err);
      },
    };
  }

  private record(text: string, err: boolean): void {
    for (const piece of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      const last = this.container.logs[this.container.logs.length - 1];
      if (last && !last.note && !last.text.endsWith("\n") && !last.err === !err) last.text += piece;
      else this.keep({ at: Date.now(), text: piece, ...(err ? { err } : {}) });
    }
  }

  /** A new entry of the log, which loses the oldest ones when it is full. */
  private keep(entry: LogEntry): void {
    const { logs } = this.container;
    logs.push(entry);
    if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
    if (this.limits.log !== undefined) {
      let size = logs.reduce((n, l) => n + l.text.length, 0);
      while (size > this.limits.log && logs.length > 1) size -= logs.shift()!.text.length;
    }
  }

  /** `docker pause`: nothing moves until `thaw`. */
  freeze(): void {
    this.frozen = true;
    clearTimeout(this.timer);
  }
  thaw(): void {
    this.frozen = false;
    this.schedule();
  }

  /** Run it until it has to wait, or ends. */
  step(answer?: string | null): void {
    clearTimeout(this.timer);
    while (this.code === undefined) {
      let result: IteratorResult<Pause, number>;
      try {
        result = this.body.next(answer);
        // `docker update` may have lowered the limit since the last time.
        if (!result.done && memoryOf(this.session) > (this.session.memoryLimit?.() ?? Infinity)) throw new OutOfMemory();
      } catch (e) {
        if (!(e instanceof OutOfMemory)) throw e;
        this.oom = true;
        this.body.return(0);
        return this.finish(137);
      }
      this.muted = false;
      if (result.done) return this.finish(result.value as number);
      const pause = (this.pause = result.value as Pause);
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
    if (this.code !== undefined || this.frozen || this.watched > 0 || !this.pause || (waitOf(this.pause) ?? FOREVER) >= FOREVER) return;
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
    // An init passes the signal on, and a program that is not number 1 dies of it.
    if (result?.done) this.finish(result.value as number);
    else this.finish(signal === "TERM" && !this.limits.init ? 137 : 128 + signalNumber(signal));
    return result?.done === true || this.limits.init;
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
        if (this.frozen) yield { wait: REFRESH };
        else if ("frame" in pause && options.keyboard) this.step(yield pause);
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
  session.memoryLimit = () => (engine.containers.find((o) => o.id === c.id)?.host?.Memory as number | undefined) || undefined;
  session.process.memory = spec.os === "alpine" ? 700 : 1_900;
  if (!o.tty) session.process.tty = "?";
  else session.size = o.size ?? { columns: 80, rows: 24 };
  return session;
};

/** Why these words cannot start a process, in the runtime's words, or null. */
export const cannotStart = (session: ContainerSession, [name]: string[]): { reason: string; code: number } | null => {
  if (!name) return { reason: "no command specified", code: 125 };
  const file = name.includes("/") ? session.getFile(name) : null;
  if (session.isProgram(name) || session.findBinary(name) || session.findCommand(name)) return null;
  if (file?.type === "file") return session.can(name, "x") ? null : { reason: `exec: "${name}": permission denied`, code: 126 };
  const base = name.match(/^\/(?:usr\/)?(?:local\/)?s?bin\/([^/]+)$/)?.[1];
  if (base && base !== "sh" && base !== "bash" && session.isProgram(base)) return null;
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
  file("/etc/hosts", `127.0.0.1\tlocalhost\n::1\tlocalhost ip6-localhost ip6-loopback\n${(c.host?.ExtraHosts as string[] | undefined ?? []).map((h) => `${addressOfHost(engine, c, h)}\t${h.slice(0, h.indexOf(":"))}\n`).join("")}${links.join("")}${attachments(c).filter((a) => a.ip).map((a) => `${a.ip}\t${name}\n`).join("")}`);
  const dns = (c.host?.Dns as string[] | undefined) ?? [];
  const search = (c.host?.DnsSearch as string[] | undefined) ?? [];
  const own = attachments(c)[0]?.name !== "bridge";
  file("/etc/resolv.conf", `${own ? "nameserver 127.0.0.11\n" : (dns.length > 0 ? dns : ["192.168.65.7"]).map((d) => `nameserver ${d}\n`).join("")}${search.length > 0 ? `search ${search.join(" ")}\n` : ""}${own ? "options ndots:0\n" : ""}`);
};

/** "db:10.0.0.5", "host.docker.internal:host-gateway" -> the address. */
export const addressOfHost = (engine: DockerEngine, c: DockerContainer, entry: string): string => {
  const ip = entry.slice(entry.indexOf(":") + 1);
  return ip === "host-gateway" ? gatewayOf(engine, attachments(c)[0]?.name) : ip;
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
export const createProcess = (engine: DockerEngine, c: DockerContainer, options: { stdin?: Input | null; size?: PaneSize; muted?: boolean; machine?: Machine } = {}): ContainerProcess | { reason: string; code: number } => {
  writeManaged(engine, c);
  mountTmpfs(engine, c);
  const argv = argvOf(engine, c);
  const host = c.host ?? {};
  const machine = options.machine ?? new Machine(true);
  if (host.Init) machine.start({ ppid: 0, user: "root", tty: "?", command: `/sbin/docker-init -- ${argv.join(" ")}`, memory: 4 });
  const session = openSession(engine, c, argv, machine, { tty: c.tty, size: options.size });
  const problem = cannotStart(session, argv);
  if (problem) return problem;
  const now = () => engine.containers.find((o) => o.id === c.id);
  const log = (host.LogConfig as { Config?: Record<string, string> } | undefined)?.Config;
  c.logs ??= [];
  const process = new ContainerProcess(
    session,
    argv,
    c as { tty?: boolean; logs: LogEntry[] },
    options.stdin ?? null,
    (code, asked) => {
      engine.processes.delete(c.id);
      stopChecks(engine, c.id);
      const last = now();
      if (!last) return;
      const { oom } = process;
      if (oom) emitContainer(engine, last, "oom");
      emitContainer(engine, last, "die", { execDuration: String(Math.round((Date.now() - Date.parse(last.startedAt ?? "")) / 1000) || 0), exitCode: String(code) });
      emitNetworks(engine, last, "disconnect");
      emitMounts(engine, last, "unmount");
      if (last.autoRemove) forget(engine, c.id);
      else engine.update(c.id, { status: "stopped", exitCode: code, finishedAt: new Date().toISOString(), paused: undefined, oomKilled: oom || undefined });
      if (!asked && !last.autoRemove) startAgain(engine, now()!);
    },
    options.muted,
    {
      init: !!host.Init,
      log: log?.["max-size"] ? (parseBytes(log["max-size"]) ?? Infinity) * Number(log["max-file"] ?? 1) : undefined,
    }
  );
  engine.processes.set(c.id, process);
  return process;
};

const emitMounts = (engine: DockerEngine, c: DockerContainer, action: "mount" | "unmount") => {
  for (const m of (c.mounts ?? []).map(parseMount)) {
    if (m.isVolume) emit(engine, "volume", action, m.source, { container: c.id, driver: "local", ...(action === "mount" && { destination: m.target, propagation: "", "read/write": String(!m.readOnly) }) });
  }
};

/** A container is up: tell whoever listens, and look after its health. */
export const announceStart = (engine: DockerEngine, id: string) => {
  const c = engine.containers.find((o) => o.id === id)!;
  emitMounts(engine, c, "mount");
  emitNetworks(engine, c, "connect");
  emitContainer(engine, c, "start");
  startChecks(engine, c);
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
      if ("step" in process) {
        announceStart(engine, c.id);
        process.step();
      } else engine.update(c.id, { status: "stopped", exitCode: process.code });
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
  if (c) emitContainer(engine, c, "destroy");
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
      engine.checks.get(c.id)?.resume();
      continue;
    }
    // What it says when it starts is in its log already, unless an older save had none.
    const muted = (c.logs?.length ?? 0) > 0;
    const process = createProcess(engine, engine.containers.find((o) => o.id === id)!, { muted });
    if ("step" in process) {
      process.step();
      if (engine.processes.has(c.id)) startChecks(engine, c);
      if (c.paused) process.freeze();
    } else engine.update(c.id, { status: "stopped", exitCode: process.code, finishedAt: new Date().toISOString() });
  }
};

export const sleep = (engine: DockerEngine) => {
  for (const p of engine.processes.values()) p.hold();
  for (const check of engine.checks.values()) check.stop();
  for (const timer of engine.restarts.values()) clearTimeout(timer);
};
