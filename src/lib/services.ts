/**
 * systemd, or what a person meets of it: units read from their files, services
 * that start with the computer or when they are asked to, and what they say in
 * the journal. A service runs like any program, moved along by timers.
 */
import { findUser, ROOT } from "./access";
import { Cron } from "./cron";
import { Daemon, Ending } from "./daemon";
import { KERNEL_MESSAGES } from "./hardware";
import { Interpreter } from "./interpreter";
import { JournalEntry, LEVELS } from "./journal";
import type { Machine, Process } from "./machine";
import { FOREVER, Input, Interrupt, isNote, Running, SIGNALS, Sink, textOf } from "./process";
import { ShellSession } from "./ShellSession";
import { UNIT_DIRECTORY } from "./unitFiles";
import { BINARY, VirtualFileSystem } from "./vfs";

export const LOCAL_UNITS = "/etc/systemd/system";
const WANTS = `${LOCAL_UNITS}/multi-user.target.wants`;
const PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin";

export interface Unit {
  name: string;
  path: string;
  text: string;
  /** "Service.ExecStart" -> its values, in order. */
  fields: Map<string, string[]>;
  masked: boolean;
}

/** One command of a unit file that ran: a "Process:" line of its status. */
interface Step {
  label: string;
  command: string;
  pid: number;
  ending: Ending;
}

export interface Service {
  name: string;
  active: "active" | "inactive" | "failed" | "activating" | "deactivating";
  /** running, exited, dead, failed, start, auto-restart... */
  sub: string;
  /** When it changed for the last time. */
  since?: number;
  /** How long it was active, once it is not. */
  duration?: number;
  /** How the last run went: success, exit-code, signal, start-limit-hit. */
  result: string;
  main?: { pid: number; name: string; ending?: Ending };
  steps: Step[];
  restarts: number;
  daemon?: Daemon;
}

interface Kept extends Service {
  /** Someone asked it to stop. */
  stopping: boolean;
  /** When it was started lately, to give up when it keeps failing. */
  starts: number[];
  timer?: ReturnType<typeof setTimeout>;
}

const fieldsOf = (text: string): Map<string, string[]> => {
  const fields = new Map<string, string[]>();
  let section = "";
  for (const line of text.replace(/\\\n\s*/g, " ").split("\n")) {
    const title = line.match(/^\s*\[(.+)\]\s*$/);
    const pair = line.match(/^\s*([A-Za-z]\w*)\s*=\s*(.*?)\s*$/);
    if (title) section = title[1];
    else if (pair && !/^\s*[#;]/.test(line)) {
      const key = `${section}.${pair[1]}`;
      // An empty value forgets the ones before it.
      fields.set(key, pair[2] === "" ? [] : [...(fields.get(key) ?? []), pair[2]]);
    }
  }
  return fields;
};

/** Words of a command line or a list, minding quotes. */
const wordsOf = (text: string): string[] => (text.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\])+/g) ?? []).map((w) => w.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)/g, (_, a, b, c) => a?.replace(/\\(.)/g, "$1") ?? b ?? c));

/** "5", "500ms", "1min 30s" -> milliseconds. */
const spanOf = (text: string | undefined, fallback: number): number => {
  if (text === undefined) return fallback;
  if (text === "infinity") return FOREVER;
  const units: Record<string, number> = { ms: 1, "": 1000, s: 1000, sec: 1000, m: 60_000, min: 60_000, h: 3_600_000, hr: 3_600_000 };
  return [...text.matchAll(/([\d.]+)\s*([a-z]*)/g)].reduce((n, [, count, unit]) => n + Number(count) * (units[unit] ?? 1000), 0);
};

const NAMES: Record<number, string> = { 0: "SUCCESS", 1: "FAILURE", 2: "INVALIDARGUMENT", 3: "NOTIMPLEMENTED", 4: "NOPERMISSION", 5: "NOTINSTALLED", 6: "NOTCONFIGURED", 7: "NOTRUNNING", 200: "CHDIR", 203: "EXEC", 217: "USER" };
/** code=exited, status=1/FAILURE */
export const endingText = (e: Ending, unknown = ""): string =>
  e.signal ? `code=killed, ${unknown ? "status" : "signal"}=${unknown ? `${SIGNALS[e.signal]}/` : ""}${e.signal}` : `code=exited, status=${e.code}${NAMES[e.code] ? `/${NAMES[e.code]}` : unknown && `/${unknown}`}`;

const CLEAN = ["HUP", "INT", "TERM", "PIPE"];
const isClean = (e: Ending) => (e.signal ? CLEAN.includes(e.signal) : e.code === 0);

// ---- Programs that only wait ------------------------------------------------------

interface Idle {
  /** How it shows in the list of processes, when it is not its command line. */
  title?: string;
  user?: string;
  memory: number;
  /** The number it has when the computer starts. */
  pid: number;
  port?: number;
  hello?: (pid: number) => string[];
  bye?: string;
  /** It says who gets in. */
  auth?: boolean;
  /** Something of the computer that works while it runs. */
  power?: (machine: Machine, on: boolean) => void;
}

const DAEMONS: Record<string, Idle> = {
  "systemd-journald": { memory: 17_920, pid: 412, hello: (pid) => [`Journal started`, `Runtime Journal (/run/log/journal/${pid}) is 8.0M, max 80.0M, 72.0M free.`] },
  "dbus-daemon": { title: "@dbus-daemon --system --address=systemd: --nofork --nopidfile --systemd-activation --syslog-only", user: "messagebus", memory: 5_120, pid: 655 },
  rsyslogd: { user: "syslog", memory: 6_016, pid: 671, hello: (pid) => [`[origin software="rsyslogd" swVersion="8.2312.0" x-pid="${pid}" x-info="https://www.rsyslog.com"] start`], power: (machine, on) => (machine.journal.copying = on) },
  "systemd-logind": { memory: 8_704, pid: 680, hello: () => ["New seat seat0."] },
  cron: { title: "/usr/sbin/cron -f -P", memory: 2_816, pid: 688, hello: () => ["(CRON) INFO (pidfile fd = 3)", "(CRON) INFO (Running @reboot jobs)"], power: (machine, on) => machine.services?.cron[on ? "start" : "stop"]() },
  containerd: { memory: 48_640, pid: 790, hello: () => ['time="now" level=info msg="containerd successfully booted in 0.041s"'] },
  sshd: { title: "sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups", memory: 9_216, pid: 812, port: 22, auth: true, hello: () => ["Server listening on 0.0.0.0 port 22.", "Server listening on :: port 22."], bye: "Received signal 15; terminating." },
  dockerd: { memory: 78_080, pid: 902, hello: () => ['level=info msg="Docker daemon" version=24.0.7', 'level=info msg="Daemon has completed initialization"', 'level=info msg="API listen on /run/docker.sock"'], bye: "level=info msg=\"Processing signal 'terminated'\"" },
};
const NGINX_PID = 933;

/** Wait until a signal ends it. HUP only makes these read their configuration again. */
function* idle(session: ShellSession, spec: Idle, say: (text: string) => void): Running {
  const { machine } = session;
  if (spec.port) machine.servers.set(spec.port, { answer: () => null, process: session.process });
  spec.power?.(machine, true);
  spec.hello?.(session.pid).forEach(say);
  try {
    for (;;) {
      try {
        yield { wait: FOREVER };
      } catch (e) {
        if (!(e instanceof Interrupt) || e.signal !== "HUP") throw e;
      }
    }
  } catch (e) {
    if (spec.bye) say(spec.bye);
    throw e;
  } finally {
    if (spec.port) machine.servers.delete(spec.port);
    spec.power?.(machine, false);
  }
}

// ---- The manager ---------------------------------------------------------------------

export class Services {
  readonly cron: Cron;
  private readonly known = new Map<string, Kept>();
  private readonly loaded = new Map<string, Unit>();
  /** The time things happen at while the computer starts, which was a while ago. */
  private clock?: number;
  /** When someone tries to get in again. */
  private knock = Date.now() + 90_000;

  constructor(
    private readonly vfs: VirtualFileSystem,
    readonly machine: Machine
  ) {
    this.cron = new Cron(vfs, machine);
  }

  private now(): number {
    return this.clock ?? Date.now();
  }

  private log(entry: Omit<JournalEntry, "at">): void {
    this.machine.journal.write({ ...entry, at: this.now() });
  }
  /** What systemd itself says about a unit. */
  private say(unit: string, text: string, priority = 6): void {
    this.log({ who: "systemd", pid: 1, text, unit, priority });
  }

  /** Start what starts with the computer. */
  boot(): void {
    const { journal, booted } = this.machine;
    for (const [at, level, message] of KERNEL_MESSAGES) {
      // systemd writes there too while nothing else can keep its messages.
      const early = message.match(/^systemd\[1\]: (.*)/)?.[1];
      journal.write({ who: early ? "systemd" : "kernel", pid: early ? 1 : undefined, text: early ?? message, priority: LEVELS.findIndex((l) => l.startsWith(level)), at: booted + at * 1000 });
    }
    journal.write({ who: "systemd", pid: 1, text: `Hostname set to <${journal.hostname}>.`, at: booted + 1000 });
    const first = ["systemd-journald.service", "dbus.service", "systemd-logind.service"].filter((n) => this.unit(n));
    const wanted = this.vfs.list(WANTS).map((f) => f.name).filter((n) => n.endsWith(".service")).sort();
    [...first, ...wanted].forEach((name, i) => {
      this.clock = booted + 2000 + i * 250;
      this.start(name);
    });
    this.clock = booted + 6033;
    this.log({ who: "systemd", pid: 1, text: "Reached target multi-user.target - Multi-User System." });
    this.log({ who: "systemd", pid: 1, text: "Startup finished in 2.131s (kernel) + 3.902s (userspace) = 6.033s." });
    this.clock = undefined;
    this.knocks(booted + 1_800_000);
    const hourly = new Date(booted).setMinutes(17, 1, 0);
    for (let at = hourly < booted ? hourly + 3_600_000 : hourly; at < Date.now(); at += 3_600_000) this.hourly(at);
    if (this.isActive("cron.service")) this.cron.reboot();
  }

  /** The internet tries passwords on every computer that listens on port 22. */
  private knocks(at: number): void {
    if (at > Date.now() || !this.isActive("ssh.service")) return;
    const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];
    const [who, from, port, pid] = [pick(["root", "invalid user admin", "invalid user test", "invalid user oracle", "root"]), pick(["203.0.113.9", "198.51.100.23", "203.0.113.77"]), 32_768 + Math.floor(Math.random() * 28_000), 1_000 + Math.floor(Math.random() * 190)];
    const ssh = (after: number, text: string) => this.machine.journal.write({ who: "sshd", pid, text, unit: "ssh.service", auth: true, at: at + after });
    if (who !== "root") ssh(0, `Invalid user ${who.split(" ")[2]} from ${from} port ${port}`);
    ssh(300, `Failed password for ${who} from ${from} port ${port} ssh2`);
    ssh(2400, `Connection closed by ${who === "root" ? "authenticating user root" : who} ${from} port ${port} [preauth]`);
  }

  private hourly(at: number): void {
    if (!this.isActive("cron.service")) return;
    const pid = 1_100 + (Math.floor(at / 3_600_000) % 90);
    this.machine.journal.write({ who: "CRON", pid, text: "(root) CMD (cd / && run-parts --report /etc/cron.hourly)", unit: "cron.service", at });
  }

  /** Write down what happened by itself since the last time anyone looked. */
  settle(): void {
    if (Date.now() < this.knock) return;
    this.knocks(this.knock - 3000);
    this.knock = Date.now() + 60_000 + Math.random() * 180_000;
  }

  // ---- Units ----

  /** "nginx" is "nginx.service", and an alias is the unit it stands for. */
  fullName(name: string): string {
    const full = /\.(service|socket|target|timer|mount|slice|path|scope|swap)$/.test(name) ? name : `${name}.service`;
    const link = this.vfs.getItem(`${LOCAL_UNITS}/${full}`);
    const target = link?.type === "link" ? link.target!.split("/").pop()! : full;
    return target === "null" ? full : target;
  }

  private read(name: string): Unit | undefined {
    for (const path of [`${LOCAL_UNITS}/${name}`, `${UNIT_DIRECTORY}/${name}`]) {
      const file = this.vfs.stat(path);
      if (file && file.type === "file") return { name, path, text: file.content ?? "", fields: fieldsOf(file.content ?? ""), masked: file.device === "null" || file.content === "" };
    }
    return undefined;
  }

  /** The unit as systemd knows it: what is in use keeps the text it was started with. */
  unit(name: string): Unit | undefined {
    const known = this.loaded.get(name);
    if (known && this.state(name).active !== "inactive") return known;
    const unit = this.read(name);
    if (unit) this.loaded.set(name, unit);
    else this.loaded.delete(name);
    return unit;
  }

  /** Whether the file is not what systemd has read. */
  isStale(name: string): boolean {
    const known = this.loaded.get(name);
    return known !== undefined && this.read(name)?.text !== known.text;
  }

  /** daemon-reload */
  reload(): void {
    for (const name of [...this.loaded.keys()]) {
      const unit = this.read(name);
      if (unit) this.loaded.set(name, unit);
      else if (this.state(name).active !== "active") this.loaded.delete(name);
    }
  }

  /** The names of every service with a file. */
  names(): string[] {
    return [...new Set([UNIT_DIRECTORY, LOCAL_UNITS].flatMap((dir) => this.vfs.list(dir)).filter((f) => f.name.endsWith(".service") && !(f.type === "link" && this.fullName(f.name) !== f.name)).map((f) => f.name))].sort();
  }

  description(name: string): string {
    return this.unit(name)?.fields.get("Unit.Description")?.at(-1) ?? name;
  }

  /** enabled, disabled, static or masked. */
  enabled(name: string): string | undefined {
    const unit = this.read(name);
    if (!unit) return undefined;
    if (unit.masked) return "masked";
    if (this.wants(name).some((p) => this.vfs.getItem(p))) return "enabled";
    return unit.fields.has("Install.WantedBy") || unit.fields.has("Install.RequiredBy") ? "disabled" : "static";
  }

  /** The links that make a unit start with the computer, and its other names. */
  wants(name: string): string[] {
    const fields = this.read(name)?.fields;
    const all = (key: string) => (fields?.get(key) ?? []).flatMap((v) => v.split(/\s+/));
    return [...all("Install.WantedBy").map((t) => `${LOCAL_UNITS}/${t}.wants/${name}`), ...all("Install.RequiredBy").map((t) => `${LOCAL_UNITS}/${t}.requires/${name}`), ...all("Install.Alias").map((a) => `${LOCAL_UNITS}/${a}`)];
  }

  state(name: string): Kept {
    let state = this.known.get(name);
    if (!state) this.known.set(name, (state = { name, active: "inactive", sub: "dead", result: "success", steps: [], restarts: 0, stopping: false, starts: [] }));
    return state;
  }

  isActive(name: string): boolean {
    return this.known.get(name)?.active === "active";
  }

  processes(name: string): Process[] {
    return this.machine.list().filter((p) => p.unit === name);
  }

  // ---- Running ----

  private sink(name: string, who: string, pid: () => number, priority = 6): Sink {
    let open = "";
    return {
      write: (line) => {
        if (isNote(line)) return;
        const pieces = (open + textOf(line)).split("\n");
        open = pieces.pop()!;
        for (const text of pieces) this.log({ who, pid: pid(), text, unit: name, priority });
      },
    };
  }

  private become(s: Kept, active: Service["active"], sub: string): void {
    if (s.active === "active" && active !== "active" && s.since) s.duration = this.now() - s.since;
    if (s.active !== active || s.sub !== sub) s.since = this.now();
    Object.assign(s, { active, sub });
  }

  /** The variables a service has: few, and none of the user's. */
  private environment(unit: Unit | undefined, user = ROOT, own = true): Record<string, string> {
    const env: Record<string, string> = { LANG: "en_US.UTF-8", PATH, ...(own ? {} : { HOME: user.home, LOGNAME: user.name, USER: user.name, SHELL: "/bin/bash" }) };
    const add = (pair: string) => {
      const at = pair.indexOf("=");
      if (at > 0) env[pair.slice(0, at)] = pair.slice(at + 1);
    };
    unit?.fields.get("Service.Environment")?.flatMap(wordsOf).forEach(add);
    for (const path of unit?.fields.get("Service.EnvironmentFile") ?? []) (this.vfs.stat(path.replace(/^-/, ""))?.content ?? "").split("\n").filter((l) => !/^\s*[#;]/.test(l)).forEach((l) => add(l.trim().replace(/^(\w+)=(["'])(.*)\2$/, "$1=$3")));
    return env;
  }

  /**
   * Run one command of a unit file. `ended` may be called before this returns.
   * What cannot even start ends at once, with one of systemd's own numbers.
   */
  private run(unit: Unit, line: string, main: boolean, ended: (ending: Ending, pid: number) => void): Daemon | undefined {
    const s = this.state(unit.name);
    const one = (key: string) => unit.fields.get(`Service.${key}`)?.at(-1);
    const wanted = one("User");
    const user = wanted ? findUser(this.vfs, wanted) : ROOT;
    const env = { ...this.environment(unit, user, !wanted), ...(s.main && !s.main.ending ? { MAINPID: String(s.main.pid) } : {}) };
    // ${NAME} is replaced where it is, and $NAME on its own becomes as many words as it has.
    let argv = wordsOf(line.replace(/^[-@+!:]+/, "")).flatMap((w) => (/^\$\w+$/.test(w) ? wordsOf(env[w.slice(1)] ?? "") : [w.replace(/\$\{(\w+)\}/g, (_, n) => env[n] ?? "")]));
    if (/^[-+!:]*@/.test(line)) argv = [argv[0], ...argv.slice(2)];
    const base = argv[0].split("/").pop()!;
    const spec = main ? DAEMONS[base] : undefined;
    const booting = this.clock !== undefined;
    const title = !main ? undefined : base === "nginx" ? `nginx: master process ${argv.join(" ")}` : spec?.title;
    const owner = spec?.user ? findUser(this.vfs, spec.user) ?? ROOT : user ?? ROOT;
    const session = new ShellSession(this.vfs, {
      machine: this.machine,
      service: { unit: unit.name, pid: main && booting ? (base === "nginx" ? NGINX_PID : spec?.pid) : undefined, memory: spec?.memory ?? (base === "nginx" ? 2_048 : 3_584), started: this.now() },
      user: owner,
      cwd: one("WorkingDirectory")?.replace(/^-/, "").replace(/^~$/, owner.home) ?? "/",
      env,
      command: title ?? argv.join(" "),
    });
    const { pid } = session;
    const finish = (ending: Ending) => ended(ending, pid);

    const who = one("SyslogIdentifier") ?? base;
    const fail = (step: string, code: number, reason: string, first: string) => {
      session.close();
      const process = `(${base.slice(0, 8)})`;
      this.log({ who: process, pid, text: `${unit.name}: ${first}: ${reason}`, unit: unit.name, priority: 3 });
      this.log({ who: process, pid, text: `${unit.name}: Failed at step ${step} spawning ${argv[0]}: ${reason}`, unit: unit.name, priority: 3 });
      finish({ code });
      return undefined;
    };
    if (!user) return fail("USER", 217, "No such process", "Failed to determine user credentials");
    const directory = one("WorkingDirectory");
    if (directory && !directory.startsWith("-") && directory !== "~" && !session.isDirectory(directory)) return fail("CHDIR", 200, session.whyMissing(directory), "Changing to the requested working directory failed");
    const problem = cannotExecute(session, argv[0]);
    if (problem) return fail("EXEC", 203, problem, problem === "No such file or directory" ? `Unable to locate executable '${argv[0]}'` : "Failed to execute");

    const out = this.sink(unit.name, who, () => pid);
    const err = this.sink(unit.name, who, () => pid);
    const shell = new Interpreter(session, out);
    const words = main && base === "nginx" ? [argv[0], "-g", "daemon off;"] : argv;
    const io = { in: new Input(""), out, err };
    const body = spec
      ? idle(session, spec, (text) => this.log({ who, pid, text, unit: unit.name, auth: spec.auth }))
      : shell.isolated(() => shell.call(words, io, { functions: false }), io);
    return new Daemon(session, body, finish);
  }

  /** Start a program that no unit describes, as `sudo nginx` does. */
  detach(argv: string[]): void {
    const session = new ShellSession(this.vfs, { machine: this.machine, service: {}, user: ROOT, cwd: "/", env: this.environment(undefined), command: `nginx: master process ${argv.slice(0, -2).join(" ")}`.replace(/ $/, "") });
    const nowhere = { write: () => {} };
    const shell = new Interpreter(session, nowhere);
    new Daemon(session, shell.call(["nginx", ...argv], { in: new Input(""), out: nowhere, err: nowhere }), () => {}).step();
  }

  /** Run some commands of a unit, one after another. Stops at the first that fails, unless it starts with "-". */
  private sequence(unit: Unit, key: string, done: (failure?: Ending) => void): void {
    const s = this.state(unit.name);
    const lines = unit.fields.get(`Service.${key}`) ?? [];
    const next = (i: number) => {
      if (i >= lines.length) return done();
      this.run(unit, lines[i], false, (ending, pid) => {
        s.steps.push({ label: key, command: lines[i], pid, ending });
        if (isClean(ending) || lines[i].startsWith("-")) return next(i + 1);
        this.say(unit.name, `${unit.name}: Control process exited, ${endingText(ending, "n/a")}`, 5);
        done(ending);
      })?.step();
    };
    next(0);
  }

  private field(unit: Unit, key: string): string | undefined {
    return unit.fields.get(`Service.${key}`)?.at(-1);
  }

  /** Start a service. Returns why it cannot, or null; it may still fail later. */
  start(name: string, again = false): string | null {
    const unit = this.unit(name);
    if (!unit) return `Unit ${name} not found.`;
    if (unit.masked) return `Unit ${name} is masked.`;
    const s = this.state(name);
    if (s.active === "active" || (s.active === "activating" && s.sub !== "auto-restart")) return null;
    clearTimeout(s.timer);
    const type = this.field(unit, "Type") ?? (unit.fields.has("Service.ExecStart") ? "simple" : "oneshot");
    const commands = unit.fields.get("Service.ExecStart") ?? [];
    if (commands.length === 0 || (commands.length > 1 && type !== "oneshot")) {
      this.say(name, commands.length === 0 ? `${name}: Service has no ExecStart=, ExecStop=, or SuccessAction=. Refusing.` : `${name}: Service has more than one ExecStart= setting, which is only allowed for Type=oneshot services. Refusing.`, 3);
      return `Unit ${name} has a bad unit file setting.\nSee system logs and 'systemctl status ${name}' for details.`;
    }
    const burst = Number(unit.fields.get("Unit.StartLimitBurst")?.at(-1) ?? 5);
    const interval = spanOf(unit.fields.get("Unit.StartLimitIntervalSec")?.at(-1), 10_000);
    s.starts = s.starts.filter((t) => this.now() - t < interval);
    if (interval > 0 && s.starts.length >= burst) {
      this.say(name, `${name}: Start request repeated too quickly.`, 4);
      this.failed(s, again && s.result !== "success" ? s.result : "start-limit-hit");
      return null;
    }
    s.starts.push(this.now());
    if (!again) s.restarts = 0;
    Object.assign(s, { stopping: false, steps: [], result: "success", main: undefined, duration: undefined });

    const title = `${name} - ${this.description(name)}`;
    const quiet = type === "simple" || type === "exec" || type === "idle";
    if (!quiet) this.say(name, `Starting ${title}...`);
    this.become(s, "activating", "start");
    this.sequence(unit, "ExecStartPre", (failure) => {
      if (failure) return this.failed(s, failure.signal ? "signal" : "exit-code");
      if (type === "oneshot") return this.once(s, unit, commands, title);
      let early: Ending | undefined;
      let earlyPid = 0;
      let running = false;
      const daemon = this.run(unit, commands[0], true, (ending, pid) => {
        if (s.main) s.main.ending = ending;
        if (running) this.over(s, unit, ending);
        else [early, earlyPid] = [ending, pid];
      });
      s.main = { pid: daemon?.session.pid ?? earlyPid, name: commands[0].replace(/^[-@+!:]+/, "").split(" ")[0].split("/").pop()!.slice(0, 15), ending: early };
      s.daemon = daemon;
      if (quiet) {
        this.become(s, "active", "running");
        this.say(name, `Started ${title}.`);
        running = true;
        if (early) this.over(s, unit, early);
        else daemon!.step();
        return;
      }
      daemon?.step();
      running = true;
      if (early) {
        this.say(name, `${name}: Control process exited, ${endingText(early, "n/a")}`, 5);
        return this.failed(s, early.signal ? "signal" : "exit-code");
      }
      // The program that was started went away after leaving the server running.
      if (type === "forking") s.steps.push({ label: "ExecStart", command: commands[0], pid: s.main!.pid - 1, ending: { code: 0 } });
      this.become(s, "active", "running");
      this.say(name, `Started ${title}.`);
      this.sequence(unit, "ExecStartPost", () => {});
    });
    return null;
  }

  /** Type=oneshot: run its commands to the end, and then it has started. */
  private once(s: Kept, unit: Unit, commands: string[], title: string): void {
    const next = (i: number) => {
      const daemon = this.run(unit, commands[i], true, (ending, pid) => {
        s.main = { pid, name: commands[i].split(" ")[0].split("/").pop()!, ending };
        s.steps.push({ label: "ExecStart", command: commands[i], pid, ending });
        s.daemon = undefined;
        if (!isClean(ending)) {
          this.say(unit.name, `${unit.name}: Main process exited, ${endingText(ending, "n/a")}`, 5);
          return this.failed(s, ending.signal ? "signal" : "exit-code", true);
        }
        if (i + 1 < commands.length) return next(i + 1);
        if (/^(yes|true|on|1)$/.test(this.field(unit, "RemainAfterExit") ?? "")) this.become(s, "active", "exited");
        else {
          this.become(s, "inactive", "dead");
          this.say(unit.name, `${unit.name}: Deactivated successfully.`);
        }
        this.say(unit.name, `Finished ${title}.`);
      });
      if (!daemon) return;
      s.daemon = daemon;
      s.main = { pid: daemon.session.pid, name: daemon.session.process.command.split(" ")[0].split("/").pop()! };
      daemon.step();
    };
    next(0);
  }

  private failed(s: Kept, result: string, starting = s.active === "activating"): void {
    s.result = result;
    s.daemon = undefined;
    this.say(s.name, `${s.name}: Failed with result '${result}'.`, 4);
    this.become(s, "failed", "failed");
    if (starting) this.say(s.name, `Failed to start ${s.name} - ${this.description(s.name)}.`, 3);
  }

  /** The main process ended. */
  private over(s: Kept, unit: Unit, ending: Ending): void {
    s.daemon = undefined;
    const clean = isClean(ending);
    if (!clean) this.say(s.name, `${s.name}: Main process exited, ${endingText(ending, "n/a")}`, 5);
    if (s.stopping) {
      if (clean) {
        this.become(s, "inactive", "dead");
        this.say(s.name, `${s.name}: Deactivated successfully.`);
      } else this.failed(s, ending.signal ? "signal" : "exit-code", false);
      this.say(s.name, `Stopped ${s.name} - ${this.description(s.name)}.`);
      return;
    }
    const policy = this.field(unit, "Restart") ?? "no";
    const again = policy === "always" || (policy === "on-failure" && !clean) || (policy === "on-success" && clean) || (policy === "on-abnormal" && ending.signal !== undefined && !clean);
    if (clean && /^(yes|true|on|1)$/.test(this.field(unit, "RemainAfterExit") ?? "")) return this.become(s, "active", "exited");
    if (!clean) this.failed(s, ending.signal ? "signal" : "exit-code", false);
    else {
      this.say(s.name, `${s.name}: Deactivated successfully.`);
      this.become(s, "inactive", "dead");
    }
    if (!again) return;
    this.become(s, "activating", "auto-restart");
    s.timer = setTimeout(() => {
      s.restarts++;
      this.say(s.name, `${s.name}: Scheduled restart job, restart counter is at ${s.restarts}.`);
      this.start(s.name, true);
    }, spanOf(this.field(unit, "RestartSec"), 100));
  }

  /** Ask a service to stop. It may take a while. */
  stop(name: string): void {
    const s = this.state(name);
    const unit = this.unit(name);
    clearTimeout(s.timer);
    if (s.active === "inactive" || s.active === "failed") return;
    if (!s.daemon) return this.become(s, "inactive", "dead");
    s.stopping = true;
    this.say(name, `Stopping ${name} - ${this.description(name)}...`);
    this.become(s, "deactivating", "stop-sigterm");
    const end = () => s.daemon?.signal((unit && this.field(unit, "KillSignal")?.replace("SIG", "")) || "TERM");
    if (unit && !/nginx/.test(name)) this.sequence(unit, "ExecStop", end);
    else end();
  }

  /** systemctl kill */
  signal(name: string, signal: string): void {
    for (const p of this.processes(name)) p.kill?.(signal);
  }

  /** Have it read its configuration again. `done` gets how the commands that do it ended. */
  refresh(name: string, done: (failure?: Ending) => void): void {
    const unit = this.unit(name)!;
    const title = `${name} - ${this.description(name)}`;
    this.say(name, `Reloading ${title}...`);
    this.sequence(unit, "ExecReload", (failure) => {
      if (failure) this.say(name, `Reload failed for ${title}.`, 4);
      else this.say(name, `Reloaded ${title}.`);
      done(failure);
    });
  }

  /** reset-failed */
  forgive(name: string): void {
    const s = this.state(name);
    s.starts = [];
    if (s.active === "failed") this.become(s, "inactive", "dead");
  }
}

/** Why the kernel would not run a file, or null. */
const cannotExecute = (session: ShellSession, name: string): string | null => {
  const path = name.includes("/") ? name : session.findProgram(name);
  const file = path ? session.getFile(path) : null;
  if (!path || !file) return path ? session.whyMissing(path) : "No such file or directory";
  if (file.type === "directory" || !session.can(path, "x")) return "Permission denied";
  if (file.content?.startsWith(BINARY)) return null;
  const interpreter = file.content?.match(/^#!\s*(\S+)/)?.[1];
  if (!interpreter) return "Exec format error";
  return session.getFile(interpreter) ? null : "No such file or directory";
};
