/** Jobs that start by themselves at some time: crontabs, and the program that runs them. */
import { findUser } from "./access";
import { Daemon } from "./daemon";
import { Interpreter } from "./interpreter";
import { Input } from "./process";
import { ShellSession } from "./ShellSession";
import type { Machine } from "./machine";
import type { VirtualFileSystem } from "./vfs";

export const CRONTABS = "/var/spool/cron/crontabs";

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const DAYS = "sun mon tue wed thu fri sat".split(" ");
const FIELDS: [name: string, low: number, high: number, names?: string[]][] = [
  ["minute", 0, 59],
  ["hour", 0, 23],
  ["day-of-month", 1, 31],
  ["month", 1, 12, MONTHS],
  ["day-of-week", 0, 7, DAYS],
];
const SHORT: Record<string, string> = { "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *", "@monthly": "0 0 1 * *", "@weekly": "0 0 * * 0", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *" };

const MINUTE = 60_000;

/** The values each of the five fields allows, or "reboot". */
export type Schedule = "reboot" | { sets: Set<number>[]; anyDay: boolean; anyWeekday: boolean };

/** One field: 5, 1-5, every 10, mon-fri, 0,30. null if it makes no sense. */
const valuesOf = (text: string, [, low, high, names]: (typeof FIELDS)[number]): Set<number> | null => {
  const number = (t: string) => {
    const at = names?.indexOf(t.toLowerCase()) ?? -1;
    return at >= 0 ? at + (names === MONTHS ? 1 : 0) : /^\d+$/.test(t) ? Number(t) : NaN;
  };
  const found = new Set<number>();
  for (const part of text.split(",")) {
    const m = part.match(/^(\*|[^-/]+)(?:-([^-/]+))?(?:\/(\d+))?$/);
    if (!m) return null;
    const from = m[1] === "*" ? low : number(m[1]);
    const to = m[1] === "*" || (m[3] && !m[2]) ? high : m[2] ? number(m[2]) : from;
    const step = Number(m[3] ?? 1);
    if (!(from >= low && to <= high && from <= to && step > 0)) return null;
    for (let n = from; n <= to; n += step) found.add(high === 7 ? n % 7 : n);
  }
  return found;
};

export interface CronJob {
  schedule: Schedule;
  /** Only the tables of the system say who runs each job. */
  user?: string;
  command: string;
  /** What comes after a %, for the command to read. */
  input: string;
  env: Record<string, string>;
}

export interface CronTable {
  jobs: CronJob[];
  /** The first line that is wrong. */
  problem?: { line: number; reason: string };
}

/** @param system whether each line also says who runs it, as in /etc/crontab. */
export const parseCrontab = (text: string, system = false): CronTable => {
  const jobs: CronJob[] = [];
  const env: Record<string, string> = {};
  for (const [i, raw] of text.split("\n").entries()) {
    const fail = (reason: string): CronTable => ({ jobs, problem: { line: i + 1, reason } });
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const set = line.match(/^([A-Za-z_]\w*|"[^"]*")\s*=\s*(.*)$/);
    if (set) {
      env[set[1].replace(/"/g, "")] = set[2].replace(/^(["'])(.*)\1$/, "$2");
      continue;
    }
    let schedule: Schedule;
    let rest: string;
    if (line.startsWith("@")) {
      const [name] = line.split(/\s/);
      if (name !== "@reboot" && !Object.hasOwn(SHORT, name)) return fail("bad time specifier");
      rest = line.slice(name.length).trim();
      schedule = name === "@reboot" ? "reboot" : scheduleOf(SHORT[name].split(" ")) as Schedule;
    } else {
      const words = line.split(/\s+/);
      const made = scheduleOf(words.slice(0, 5));
      if (typeof made === "string" && made !== "reboot") return fail(made);
      schedule = made as Schedule;
      rest = line.replace(/^(\S+\s+){4}\S+\s*/, "");
    }
    let user: string | undefined;
    if (system) {
      [, user, rest] = rest.match(/^(\S+)\s*([\s\S]*)$/) ?? [];
      if (user === undefined) return fail("bad username");
    }
    if (!rest) return fail("bad command");
    const [command, ...input] = rest.split(/(?<!\\)%/).map((t) => t.replace(/\\%/g, "%"));
    jobs.push({ schedule, user, command, input: input.join("\n"), env: { ...env } });
  }
  return { jobs };
};

/** The five fields as sets, or what is wrong with them. */
const scheduleOf = (fields: string[]): Schedule | string => {
  const sets: Set<number>[] = [];
  for (const [i, spec] of FIELDS.entries()) {
    const values = fields[i] === undefined ? null : valuesOf(fields[i], spec);
    if (!values) return `bad ${spec[0]}`;
    sets.push(values);
  }
  return { sets, anyDay: fields[2].startsWith("*"), anyWeekday: fields[4].startsWith("*") };
};

/** Whether a job runs at this minute. With both kinds of day given, either is enough. */
export const isDue = (schedule: Schedule, at: Date): boolean => {
  if (schedule === "reboot") return false;
  const [minutes, hours, days, months, weekdays] = schedule.sets;
  const [day, weekday] = [days.has(at.getDate()), weekdays.has(at.getDay())];
  return minutes.has(at.getMinutes()) && hours.has(at.getHours()) && months.has(at.getMonth() + 1) && (schedule.anyDay || schedule.anyWeekday ? day && weekday : day || weekday);
};

export class Cron {
  private timer?: ReturnType<typeof setTimeout>;
  /** The crontabs of the users as they were a minute ago. */
  private known = new Map<string, string>();

  constructor(
    private readonly vfs: VirtualFileSystem,
    private readonly machine: Machine
  ) {}

  /** Look at the clock at the start of every minute. */
  start(): void {
    this.known = this.tables();
    this.waitFor(Math.floor(Date.now() / MINUTE) + 1);
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private waitFor(minute: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      // A page in the background is woken up late, and a timer may come a little early.
      const now = Math.max(minute, Math.floor(Date.now() / MINUTE));
      this.waitFor(now + 1);
      this.reload();
      for (const [job, user] of this.jobs()) if (isDue(job.schedule, new Date(now * MINUTE))) this.run(job, user);
    }, Math.max(0, minute * MINUTE - Date.now()));
  }

  private tables(): Map<string, string> {
    return new Map(this.vfs.list(CRONTABS).map((f) => [f.name, f.content ?? ""]));
  }

  /** Say which crontabs changed. */
  private reload(): void {
    const tables = this.tables();
    for (const [user, text] of tables) if (this.known.get(user) !== text) this.machine.journal.write({ who: "cron", pid: this.machine.services?.state("cron.service").main?.pid, text: `(${user}) RELOAD (crontabs/${user})`, unit: "cron.service" });
    this.known = tables;
  }

  /** The @reboot jobs. */
  reboot(): void {
    for (const [job, user] of this.jobs()) if (job.schedule === "reboot") this.run(job, user);
  }

  /** Every job there is, and who runs it. */
  private *jobs(): Generator<[CronJob, string]> {
    const read = (path: string) => this.vfs.stat(path)?.content ?? "";
    for (const { name } of this.vfs.list(CRONTABS)) for (const job of parseCrontab(read(`${CRONTABS}/${name}`)).jobs) yield [job, name];
    // As the real one does, files with a dot in the name are left out.
    const system = ["/etc/crontab", ...this.vfs.list("/etc/cron.d").filter((f) => /^[\w-]+$/.test(f.name)).map((f) => `/etc/cron.d/${f.name}`)];
    for (const path of system) {
      const table = parseCrontab(read(path), true);
      if (!table.problem) for (const job of table.jobs) yield [job, job.user!];
    }
  }

  private run(job: CronJob, name: string): void {
    const user = findUser(this.vfs, name);
    if (!user) return;
    const session = new ShellSession(this.vfs, {
      machine: this.machine,
      service: { unit: "cron.service" },
      user,
      cwd: user.home,
      env: { SHELL: "/bin/sh", PATH: "/usr/bin:/bin", HOME: user.home, LOGNAME: user.name, ...job.env },
      command: `/bin/sh -c ${job.command}`,
    });
    const { pid } = session;
    const log = (text: string, auth = false) => this.machine.journal.write({ who: "CRON", pid, text, unit: "cron.service", auth });
    log(`pam_unix(cron:session): session opened for user ${name}(uid=${user.uid}) by ${name}(uid=0)`, true);
    log(`(${name}) CMD (${job.command})`);
    let printed = false;
    // Here it would become a mail, and there is no program to send it.
    const out = { write: () => void (printed = true) };
    const io = { in: new Input(job.input), out, err: out };
    const shell = new Interpreter(session, out);
    const program = (job.env.SHELL ?? "/bin/sh").split("/").pop()!;
    new Daemon(session, shell.isolated(() => shell.call([program, "-c", job.command], io, { functions: false }), io), () => {
      if (printed && job.env.MAILTO !== "") log("(CRON) info (No MTA installed, discarding output)");
      log(`pam_unix(cron:session): session closed for user ${name}`, true);
    }).step();
  }
}
