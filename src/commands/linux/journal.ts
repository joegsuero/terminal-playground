/** Reading what the system logs. */
import { Command, TerminalLine } from "@/types/types";
import { lineToAnsi } from "@/lib/ansi";
import { JournalEntry, LEVELS, logTime, shortTime } from "@/lib/journal";
import type { ProcessIO, Running } from "@/lib/process";
import { pager } from "@/lib/screen/pager";
import { sizeOf } from "@/lib/screen/frame";
import type { ShellSession } from "@/lib/ShellSession";
import { stamp } from "@/lib/time";
import { journalLine, mayRead } from "./systemctl";
import { ask, err, info, lines, note, out, parseFlags } from "./util";

/** "err", "3" or "emerg..warning" -> which priorities to show, or null. */
const levels = (text: string): ((n: number) => boolean) | null => {
  const one = (t: string) => (/^[0-7]$/.test(t) ? Number(t) : LEVELS.indexOf(t));
  const [from, to] = text.split("..");
  const [a, b] = [one(from), to === undefined ? undefined : one(to)];
  if (a < 0 || (b !== undefined && b < 0)) return null;
  return b === undefined ? (n) => n <= a : (n) => n >= Math.min(a, b) && n <= Math.max(a, b);
};

const UNITS: Record<string, number> = { s: 1e3, sec: 1e3, second: 1e3, m: 6e4, min: 6e4, minute: 6e4, h: 36e5, hr: 36e5, hour: 36e5, d: 864e5, day: 864e5, w: 6048e5, week: 6048e5, month: 26298e5 };

/** What --since understands: today, "1 hour ago", -10min, "2026-12-22 10:00", 09:30. */
const when = (text: string): number | null => {
  const t = text.trim().toLowerCase();
  const midnight = new Date().setHours(0, 0, 0, 0);
  const day = { yesterday: -864e5, today: 0, tomorrow: 864e5 }[t];
  if (day !== undefined) return midnight + day;
  if (t === "now") return Date.now();
  const back = t.match(/^(?:-(.+)|(.+?)\s+ago)$/);
  if (back) {
    const parts = [...(back[1] ?? back[2]).matchAll(/(\d+)\s*([a-z]+)\s*/g)];
    const total = parts.reduce((n, [, count, unit]) => n + Number(count) * (UNITS[unit.replace(/(?<=..)s$/, "")] ?? NaN), 0);
    return parts.length === 0 || Number.isNaN(total) ? null : Date.now() - total;
  }
  const clock = t.match(/^(?:(\d{4}-\d\d-\d\d)[ t]?)?(\d{1,2}:\d\d(?::\d\d)?)?$/);
  if (!clock || (!clock[1] && !clock[2])) return null;
  const [h, m, s = 0] = (clock[2] ?? "00:00").split(":").map(Number);
  const [year, month, date] = clock[1]?.split("-").map(Number) ?? [];
  const at = (clock[1] ? new Date(year, month - 1, date) : new Date()).setHours(h, m, s, 0);
  return Number.isNaN(at) ? null : at;
};

/** -n and -b may come alone or with a number in the next word. */
const joinNumbers = (args: string[]): string[] => {
  const list: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const m = args[i].match(/^(--lines|--boot|-[a-zA-Z]*[nb])$/);
    if (!m) {
      list.push(args[i]);
      continue;
    }
    const lines = /n$|lines$/.test(m[1]);
    const next = args[i + 1];
    const takes = next !== undefined && (lines ? /^\+?\d+$|^all$/ : /^[-+]?\d+$/).test(next);
    const letters = m[1].startsWith("--") ? "" : m[1].slice(1, -1);
    if (letters) list.push(`-${letters}`);
    list.push(`--${lines ? "lines" : "boot"}=${takes ? args[++i] : lines ? "10" : "0"}`);
  }
  return list;
};

const boots = (entries: JournalEntry[]): JournalEntry[][] => {
  const list: JournalEntry[][] = [];
  for (const e of entries) {
    if (list.length === 0 || (e.who === "kernel" && e.text.startsWith("Linux version"))) list.push([]);
    list[list.length - 1].push(e);
  }
  return list;
};
/** A number for each start of the computer, always the same. */
const bootId = (list: JournalEntry[]) => {
  let h = Math.floor((list[0]?.at ?? 0) / 1000);
  return Array.from({ length: 32 }, () => ((h = (Math.imul(h, 48_271) + 11) >>> 0) >>> 20).toString(16).slice(-1)).join("");
};

export const journalctl: Command = {
  name: "journalctl",
  description: "Read the journal: what the system and its services log",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { journal, services } = session.machine;
    if (!services) {
      io.write(lines(["No journal files were found.", "-- No entries --"]));
      return;
    }
    const o = parseFlags(joinNumbers(args), {
      bool: "fexrkqamN", value: "upSUotg",
      long: ["follow", "pager-end", "catalog", "reverse", "dmesg", "quiet", "all", "no-pager", "no-hostname", "list-boots", "disk-usage", "utc", "no-tail", "system", "user", "merge", "rotate", "flush"],
      longValue: ["unit", "priority", "since", "until", "output", "identifier", "grep", "lines", "boot", "vacuum-size", "vacuum-time"],
    });
    const fail = (text: string) => {
      io.write([err(text)]);
      return 1;
    };
    if (o.unknown) return fail(`journalctl: ${o.unknown.startsWith("--") ? `unrecognized option '${o.unknown}'` : `invalid option -- '${o.unknown}'`}`);
    if (!mayRead(session)) {
      if (!o.has("q", "quiet")) io.write([info("Hint: You are currently not seeing messages from other users and the system.\n      Users in groups 'adm', 'systemd-journal' can see all messages.\n      Pass -q to turn off this notice.")]);
      return fail("No journal files were opened due to insufficient permissions.");
    }
    const all = boots(journal.entries);
    if (o.has("disk-usage")) {
      io.write(lines([`Archived and active journals take up ${(8 + all.length * 8).toFixed(1)}M in the file system.`]));
      return;
    }
    if (o.has("list-boots")) {
      const rows = all.map((b, i) => [String(i - all.length + 1), bootId(b), stamp(b[0].at), stamp(b[b.length - 1].at)]);
      const width = Math.max(3, ...rows.map((r) => r[0].length));
      io.write(lines([`${"IDX".padStart(width)} ${"BOOT ID".padEnd(32)} ${"FIRST ENTRY".padEnd(rows[0][2].length)} LAST ENTRY`, ...rows.map((r) => `${r[0].padStart(width)} ${r[1]} ${r[2]} ${r[3]}`)]));
      return;
    }

    const tests: ((e: JournalEntry) => boolean)[] = [];
    const units = o.all("u", "unit").map((n) => services.fullName(n));
    if (units.length > 0) tests.push((e) => units.includes(e.unit ?? "") || units.includes(e.who));
    if (o.has("k", "dmesg")) tests.push((e) => e.who === "kernel");
    const names = o.all("t", "identifier");
    if (names.length > 0) tests.push((e) => names.includes(e.who));
    for (const [option, keep] of [["since", (e: JournalEntry, at: number) => e.at >= at], ["until", (e: JournalEntry, at: number) => e.at <= at]] as const) {
      const text = o.get(option, option === "since" ? "S" : "U");
      if (text === undefined) continue;
      const at = when(text);
      if (at === null) return fail(`Failed to parse timestamp: ${text}`);
      tests.push((e) => keep(e, at));
    }
    const priority = o.get("p", "priority");
    if (priority !== undefined) {
      const fits = levels(priority);
      if (!fits) return fail(`Unknown log level ${priority}`);
      tests.push((e) => fits(e.priority ?? 6));
    }
    const pattern = o.get("g", "grep");
    if (pattern !== undefined) {
      let regex: RegExp;
      try {
        regex = new RegExp(pattern, pattern === pattern.toLowerCase() ? "i" : "");
      } catch {
        return fail(`Bad pattern "${pattern}"`);
      }
      tests.push((e) => regex.test(e.text));
    }
    for (const match of o.operands) {
      const m = match.match(/^(_PID|_SYSTEMD_UNIT|SYSLOG_IDENTIFIER|_COMM|PRIORITY)=(.*)$/);
      if (!m) return fail(`Failed to add match '${match}': Invalid argument`);
      tests.push((e) => String({ _PID: e.pid, _SYSTEMD_UNIT: e.unit, SYSLOG_IDENTIFIER: e.who, _COMM: e.who, PRIORITY: e.priority ?? 6 }[m[1]]) === m[2]);
    }
    const boot = o.get("b", "boot");
    let from = journal.entries;
    if (boot !== undefined || o.has("k", "dmesg")) {
      const n = Number(boot ?? 0);
      const chosen = n > 0 ? all[n - 1] : all[all.length - 1 + n];
      if (!chosen) return fail(`Data from the specified boot (${n > 0 ? "+" : ""}${n}) is not available: No such boot ID in journal`);
      from = chosen;
    }
    const follow = o.has("f", "follow");
    const fits = (e: JournalEntry) => tests.every((t) => t(e));
    let shown = from.filter(fits);
    const wanted = o.get("n", "lines") ?? (follow ? "10" : undefined);
    if (wanted !== undefined && wanted !== "all") {
      if (!/^\+?\d+$/.test(wanted)) return fail(`Failed to parse lines '${wanted}'`);
      const n = Number(wanted);
      shown = wanted.startsWith("+") ? shown.slice(0, n) : n === 0 ? [] : shown.slice(-n);
    }
    const reverse = o.has("r", "reverse");
    if (reverse) shown = [...shown].reverse();

    const format = o.get("o", "output") ?? "short";
    const host = journal.hostname;
    const print = (e: JournalEntry): TerminalLine[] => {
      const d = new Date(e.at);
      switch (format) {
        case "cat":
          return [out(e.text)];
        case "json":
        case "json-pretty":
          return [out(JSON.stringify({ __REALTIME_TIMESTAMP: String(e.at * 1000), _HOSTNAME: host, SYSLOG_IDENTIFIER: e.who, ...(e.pid && { _PID: String(e.pid) }), ...(e.unit && { _SYSTEMD_UNIT: e.unit }), PRIORITY: String(e.priority ?? 6), MESSAGE: e.text }, null, format === "json" ? undefined : "\t"))];
        case "short-iso":
          return journalLine(e, host, logTime(d).replace(/\.\d+/, ""));
        case "short-iso-precise":
          return journalLine(e, host, logTime(d));
        case "short-precise":
          return journalLine(e, host, `${shortTime(d)}.${logTime(d).match(/\.(\d+)/)![1]}`);
        case "short-full":
        case "with-unit":
          return journalLine(e, host, stamp(e.at));
        case "short-unix":
          return journalLine(e, host, (e.at / 1000).toFixed(6));
        default:
          return journalLine(e, host);
      }
    };
    if (!/^(short(-(iso|iso-precise|precise|full|unix))?|cat|json|json-pretty|with-unit)$/.test(format)) return fail(`Unknown output format '${format}'.`);

    if (shown.length === 0 && !follow) {
      if (!o.has("q", "quiet")) io.write(lines(["-- No entries --"]));
      return Number(pattern !== undefined);
    }
    const starts = new Map(all.slice(1).map((b) => [b[0], bootId(b)]));
    const text = shown.flatMap((e, i) => {
      // Which start of the computer, when there is more than one.
      const own = i > 0 && !reverse && format.startsWith("short") ? [...starts].find(([first]) => first.at <= e.at && first.at > shown[i - 1].at) : undefined;
      return [...(own ? [out(`-- Boot ${own[1]} --`)] : []), ...print(e)];
    });
    const { rows } = sizeOf(session);
    if (!follow && !o.has("no-pager") && io.interpreter.isLive(io) && text.length >= rows) {
      yield* pager(text.map(lineToAnsi).join("\n"), session, { chop: true, start: o.has("e", "pager-end") ? "end" : undefined, name: `lines 1-${rows - 1}` });
      return;
    }
    io.write(text);
    if (!follow || !io.interpreter.isWatched(io)) return;
    let last = journal.entries[journal.entries.length - 1];
    for (;;) {
      yield { wait: 300 };
      const at = journal.entries.lastIndexOf(last);
      const fresh = journal.entries.slice(at + 1);
      last = journal.entries[journal.entries.length - 1];
      io.write(fresh.filter(fits).flatMap(print));
    }
  },
};

const FACILITIES = ["kern", "user", "mail", "daemon", "auth", "syslog", "lpr", "news", "uucp", "cron", "authpriv", "ftp", ...Array.from({ length: 5 }, () => ""), ...Array.from({ length: 8 }, (_, i) => `local${i}`)].filter((_, i) => i < 12 || i > 15);
const numberOf = (facility: string) => (facility.startsWith("local") ? 16 + Number(facility[5]) : FACILITIES.indexOf(facility));
const SHORT_LEVELS: Record<string, string> = { panic: "emerg", error: "err", warn: "warning" };

export const logger: Command = {
  name: "logger",
  description: "Write a line in the system log",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const fail = (text: string) => {
      io.write([err(`logger: ${text}`)]);
      return 1;
    };
    const f = parseFlags(args, { bool: "ise", value: "tpf", long: ["stderr", "skip-empty", "id"], longValue: ["tag", "priority", "file"] });
    if (f.unknown) return fail(`${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\nTry 'logger --help' for more information.`);
    const wanted = f.get("p", "priority") ?? "user.notice";
    const [facility, name] = wanted.includes(".") ? wanted.split(".") : ["user", wanted];
    const level = LEVELS.indexOf(SHORT_LEVELS[name] ?? name);
    if (!FACILITIES.includes(facility)) return fail(`unknown facility name: ${facility}`);
    if (level < 0) return fail(`unknown priority name: ${name}`);
    const path = f.get("f", "file");
    const file = session.readForRedirect(path ?? "/dev/null");
    if ("error" in file) return fail(`file ${path}: ${file.error}`);

    const who = f.get("t", "tag") ?? session.user.name;
    const pid = f.has("i", "id") ? session.machine.asking?.pid : undefined;
    const say = (text: string) => {
      if (text === "" && f.has("e", "skip-empty")) return;
      session.machine.journal.write({ who, pid, text, priority: level, auth: facility.startsWith("auth") });
      if (f.has("s", "stderr")) io.write([info(`<${numberOf(facility) * 8 + level}>${shortTime(new Date())} ${who}${pid === undefined ? "" : `[${pid}]`}: ${text}`)]);
    };
    if (f.operands.length > 0) say(f.operands.join(" "));
    else if (path !== undefined) file.content.replace(/\n$/, "").split("\n").forEach(say);
    else for (let line = yield* ask(io, ""); line !== null; line = yield* ask(io, "")) say(line);
    if (session.machine.services && !session.machine.journal.copying) io.write([note("rsyslog is not running: this is in the journal (journalctl), and not in /var/log.")]);
  },
};
