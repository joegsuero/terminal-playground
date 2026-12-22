/** What the programs of the computer log: the journal of this boot, and the files in /var/log. */
import type { VirtualFileSystem } from "./vfs";

export interface JournalEntry {
  at: number;
  /** The program that says it, as it calls itself: "sshd", "systemd", "sudo". */
  who: string;
  pid?: number;
  text: string;
  /** The service it belongs to, "nginx.service". */
  unit?: string;
  /** 3 is an error, 4 a warning, 6 the usual. */
  priority?: number;
  /** Lines about who gets in go to auth.log instead of syslog. */
  auth?: boolean;
}

/** Names of the priorities, 0 to 7. */
export const LEVELS = ["emerg", "alert", "crit", "err", "warning", "notice", "info", "debug"];

const two = (n: number) => String(Math.abs(n)).padStart(2, "0");

/** 2026-01-31T14:05:09.123456+01:00, how rsyslog writes the time. */
export const logTime = (d: Date): string => {
  const offset = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, "0")}${String(d.getTime() % 1000).padStart(3, "0")}${offset < 0 ? "-" : "+"}${two(Math.trunc(offset / 60))}:${two(offset % 60)}`;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Jan 31 14:05:09, how journalctl does. */
export const shortTime = (d: Date): string => `${MONTHS[d.getMonth()]} ${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;

/** Lines a log keeps. They are saved with the files, so they cannot grow for ever. */
const MAX_LINES = 400;
const MAX_ENTRIES = 2000;

/** What a line of /var/log says. */
const parseLine = (line: string, auth: boolean): JournalEntry | null => {
  const m = line.match(/^(\d{4}-\d\d-\d\dT\S+) \S+ ([^\s:[]+)(?:\[(\d+)\])?: (.*)$/);
  if (!m) return null;
  const at = Date.parse(m[1].replace(/(\.\d{3})\d*/, "$1"));
  const unit = m[2] === "systemd" ? m[4].match(/[\w@.-]+\.service/)?.[0] : { sshd: "ssh.service", CRON: "cron.service", cron: "cron.service", rsyslogd: "rsyslog.service" }[m[2]];
  return Number.isNaN(at) ? null : { at, who: m[2], pid: m[3] ? Number(m[3]) : undefined, text: m[4], unit, auth };
};

export class Journal {
  readonly entries: JournalEntry[] = [];
  /** Someone copies it to the files in /var/log: rsyslog, while it runs. */
  copying = true;

  /** @param vfs where /var/log is. What earlier visits left there is where the journal starts. */
  constructor(private readonly vfs?: VirtualFileSystem) {
    if (!vfs) return;
    for (const [path, auth] of [["/var/log/syslog", false], ["/var/log/auth.log", true]] as const)
      for (const line of (vfs.stat(path)?.content ?? "").split("\n")) {
        const entry = parseLine(line, auth);
        if (entry) this.entries.push(entry);
      }
    this.entries.sort((a, b) => a.at - b.at);
  }

  /** When the last thing happened, or 0. */
  get last(): number {
    return this.entries[this.entries.length - 1]?.at ?? 0;
  }

  write(entry: Omit<JournalEntry, "at"> & { at?: number }): void {
    const whole = { at: Date.now(), ...entry };
    this.entries.push(whole);
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    if (!this.copying) return;
    const file = entry.auth ? "/var/log/auth.log" : "/var/log/syslog";
    this.append(file, whole.text.split("\n").map((text) => `${logTime(new Date(whole.at))} ${this.hostname} ${named(whole)}: ${text}\n`).join(""));
  }

  /** Add lines to a file of /var/log, if it is there. */
  append(path: string, text: string): void {
    const file = this.vfs?.stat(path);
    if (!file || file.type !== "file") return;
    const lines = ((file.content ?? "") + text).split("\n");
    this.vfs!.writeFile(path, lines.slice(-MAX_LINES - 1).join("\n"));
  }

  get hostname(): string {
    return this.vfs?.stat("/etc/hostname")?.content?.trim() || "localhost";
  }
}

/** sshd[812] */
export const named = (e: JournalEntry): string => (e.pid === undefined ? e.who : `${e.who}[${e.pid}]`);
