/** ps: the table of processes, in the columns and the order asked for. */
import { listGroups, listUsers } from "@/lib/access";
import type { Process } from "@/lib/machine";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { MEMORY } from "./memory";
import { err, lines } from "./util";

const two = (n: number) => String(n).padStart(2, "0");
const DAY = 86_400_000;

/** The name of a program, without its path or its arguments. */
export const shortName = (command: string) => command.replace(/^\[|\]$/g, "").replace(/^-/, "").split(/[\s:]/)[0].split("/").pop()!;

/** The table, with the command that is asking for it. */
export const table = (session: ShellSession, self: string): Process[] => {
  const all = session.machine.list();
  return [...all, { pid: Math.max(0, ...all.map((p) => p.pid)) + 1, ppid: session.pid, user: session.user.name, tty: session.process.tty, command: self, started: Date.now(), memory: 3_200 }];
};

/** What it has used of the processor, in seconds: little, like a machine nobody is using. */
export const cpuSeconds = (p: Process) => ((Date.now() - p.started) / 1000) * (/^(yes|while |stress)\b/.test(p.command) ? 1 : p.memory / 40_000_000);

const clock = (seconds: number) => `${two(Math.floor(seconds / 3600))}:${two(Math.floor(seconds / 60) % 60)}:${two(Math.floor(seconds) % 60)}`;
const elapsed = (p: Process) => {
  const s = Math.floor((Date.now() - p.started) / 1000);
  const days = Math.floor(s / 86_400);
  const text = clock(s % 86_400);
  return days > 0 ? `${days}-${text}` : text.replace(/^00:/, "");
};
const startedAt = (p: Process) => {
  const d = new Date(p.started);
  return Date.now() - p.started > DAY ? d.toDateString().slice(4, 10).replace(" ", "") : `${two(d.getHours())}:${two(d.getMinutes())}`;
};

interface Row {
  p: Process;
  session: ShellSession;
  /** What --forest puts before the command. */
  branch: string;
}
const cpu = (p: Process) => (cpuSeconds(p) / Math.max(1, (Date.now() - p.started) / 1000)) * 100;
const state = ({ p, session }: Row) => {
  if (session.jobs.all().some((j) => j.process === p && j.state === "Stopped")) return "T";
  return /^(ps|top|htop|yes)\b/.test(p.command) ? "R" : "S";
};
const leads = ({ p, session }: Row) => p.command.startsWith("-") || p.pid === 1 || (p.tty === "?" && p.ppid === 1) || p.pid === session.pid;
const stat = (r: Row) => `${state(r)}${(r.p.nice ?? 0) > 0 ? "N" : (r.p.nice ?? 0) < 0 ? "<" : ""}${leads(r) ? "s" : ""}${/^ps\b/.test(r.p.command) ? "+" : ""}`;
const uid = ({ p, session }: Row) => listUsers(session.vfs).find((u) => u.name === p.user)?.uid ?? 0;
/** Processes with a parent in a shell are in that shell's session. */
const leader = (r: Row): number => (leads(r) || r.p.ppid <= 2 ? (r.p.pid === 2 || r.p.ppid === 2 ? 0 : r.p.pid) : r.p.ppid);

interface Column {
  title: string;
  width: number;
  right?: boolean;
  text: (r: Row) => string;
  /** What to sort by, when it is not the text. */
  key?: (r: Row) => number;
}
const numeric = (title: string, width: number, value: (r: Row) => number, digits = 0): Column => ({ title, width, right: true, text: (r) => value(r).toFixed(digits), key: value });
const text = (title: string, width: number, value: (r: Row) => string): Column => ({ title, width, text: value });

const pid = numeric("PID", 7, (r) => r.p.pid);
const user = text("USER", 8, (r) => (r.p.user.length > 8 ? `${r.p.user.slice(0, 7)}+` : r.p.user));
const pcpu = numeric("%CPU", 4, (r) => cpu(r.p), 1);
const pmem = numeric("%MEM", 4, (r) => (r.p.memory / MEMORY) * 100, 1);
const vsz = numeric("VSZ", 6, (r) => r.p.memory * 3);
const rss = numeric("RSS", 5, (r) => r.p.memory);
const tty = text("TTY", 8, (r) => r.p.tty);
const nice = numeric("NI", 3, (r) => r.p.nice ?? 0);
const time: Column = { title: "TIME", width: 8, right: true, text: (r) => clock(cpuSeconds(r.p)), key: (r) => cpuSeconds(r.p) };
const start: Column = { title: "START", width: 5, right: true, text: (r) => startedAt(r.p), key: (r) => r.p.started };
const args = (title: string): Column => text(title, 27, (r) => r.branch + r.p.command);
const comm = (title: string): Column => text(title, 15, (r) => r.branch + shortName(r.p.command).slice(0, 15));
const group = text("GROUP", 8, (r) => listGroups(r.session.vfs).find((g) => g.name === r.p.user)?.name ?? "root");
const etimes = numeric("ELAPSED", 7, (r) => Math.floor((Date.now() - r.p.started) / 1000));

const COLUMNS: Record<string, Column> = {
  pid, tgid: pid, ppid: numeric("PPID", 7, (r) => r.p.ppid), user, euser: { ...user, title: "EUSER" }, ruser: { ...user, title: "RUSER" }, uname: user, uid: numeric("UID", 5, uid), euid: numeric("EUID", 5, uid), group, gid: numeric("GID", 5, uid),
  "%cpu": pcpu, pcpu, "%mem": pmem, pmem, vsz, vsize: vsz, rss, rssize: rss, rsz: { ...rss, title: "RSZ" }, size: { ...rss, title: "SIZE" }, sz: numeric("SZ", 5, (r) => Math.floor((r.p.memory * 3) / 4)),
  tty: { ...tty, title: "TT" }, tt: { ...tty, title: "TT" }, tname: tty, stat: text("STAT", 4, stat), state: text("S", 1, state), s: text("S", 1, state), nice, ni: nice, pri: numeric("PRI", 3, (r) => 19 - (r.p.nice ?? 0)), c: numeric("C", 2, (r) => Math.floor(cpu(r.p))),
  time, cputime: time, etime: { title: "ELAPSED", width: 11, right: true, text: (r) => elapsed(r.p), key: etimes.key }, etimes, start_time: start, stime: { ...start, title: "STIME" },
  start: { title: "STARTED", width: 8, right: true, text: (r) => clock((new Date(r.p.started).getTime() - new Date(r.p.started).setHours(0, 0, 0, 0)) / 1000), key: start.key },
  lstart: { title: "STARTED", width: 24, right: true, text: (r) => new Date(r.p.started).toString().slice(0, 24).replace(/^(\w+ \w+) 0?(\d+) (\d+) (.*)$/, (_, a, d, y, t) => `${a} ${d.padStart(2)} ${t} ${y}`), key: start.key },
  args: args("COMMAND"), command: args("COMMAND"), cmd: args("CMD"), comm: comm("COMMAND"), ucmd: comm("CMD"), ucomm: comm("COMMAND"),
  pgid: numeric("PGID", 7, (r) => leader(r)), pgrp: numeric("PGRP", 7, (r) => leader(r)), sid: numeric("SID", 7, (r) => leader(r)), sess: numeric("SESS", 7, (r) => leader(r)), nlwp: numeric("NLWP", 4, () => 1), thcount: numeric("THCNT", 5, () => 1), psr: numeric("PSR", 3, (r) => r.p.pid % 4),
  wchan: text("WCHAN", 6, (r) => (state(r) === "R" ? "-" : "do_wai")),
};
const named = (list: string, titles: Record<string, string> = {}) => list.split(" ").map((name) => ({ ...COLUMNS[name], ...(titles[name] && { title: titles[name] }) }));

/** The formats with a letter of their own. */
const FORMATS = {
  simple: () => named("pid tname time ucmd"),
  full: () => named("user pid ppid c stime tname time cmd", { user: "UID" }),
  long: () => [text("F", 1, () => "0"), ...named("s uid pid ppid c"), numeric("PRI", 3, (r) => 80 + (r.p.nice ?? 0)), nice, text("ADDR", 4, () => "-"), ...named("sz wchan tname time ucmd")],
  jobs: () => named("pid pgid sid tname time ucmd"),
  bsd: () => [pid, tty, ...named("stat"), shortTime, args("COMMAND")],
  users: () => [...named("user pid %cpu %mem vsz rss tname stat start_time"), shortTime, args("COMMAND")],
  bsdJobs: () => [...named("ppid pid pgid sid tname"), numeric("TPGID", 5, (r) => (r.p.tty === "?" ? -1 : r.session.pid)), ...named("stat uid"), shortTime, args("COMMAND")],
};
const shortTime: Column = { title: "TIME", width: 6, right: true, text: (r) => `${Math.floor(cpuSeconds(r.p) / 60)}:${two(Math.floor(cpuSeconds(r.p)) % 60)}`, key: time.key };

const USAGE = `

Usage:
 ps [options]

 Try 'ps --help <simple|list|output|threads|misc|all>'
  or 'ps --help <s|l|o|t|m|a>'
 for additional help text.

For more details see ps(1).`;

class PsError extends Error {}

/** Which processes, in which columns, in which order. */
const read = (words: string[], session: ShellSession) => {
  const picks: ((p: Process) => boolean)[] = [];
  let columns: Column[] | null = null;
  let format: keyof typeof FORMATS | null = null;
  let headers = true;
  let tree: "forest" | "indent" | null = null;
  let sort: { column: Column; down: boolean }[] = [];
  let bsd = { a: false, x: false, used: false };
  const list = (value: string) => value.split(/[\s,]+/).filter(Boolean);
  const byPid = (value: string, of: (p: Process) => number) => {
    const wanted = list(value);
    if (wanted.length === 0 || wanted.some((n) => !/^\d+$/.test(n))) throw new PsError("process ID list syntax error");
    picks.push((p) => wanted.includes(String(of(p))));
  };
  const byUser = (value: string) => {
    const known = listUsers(session.vfs);
    const wanted = list(value).map((n) => known.find((u) => u.name === n || String(u.uid) === n)?.name);
    if (wanted.includes(undefined)) throw new PsError("user name does not exist");
    picks.push((p) => wanted.includes(p.user));
  };
  const choose = (value: string) => {
    // pid=NUMBER,user= gives titles; an empty one hides it.
    const added = list(value).map((item) => {
      const [spec, title] = item.split(/=(.*)/s);
      const [name, width] = spec.split(":");
      const column = Object.hasOwn(COLUMNS, name.toLowerCase()) ? COLUMNS[name.toLowerCase()] : undefined;
      if (!column) throw new PsError(`unknown user-defined format specifier "${name}"`);
      return { ...column, ...(width && { width: Number(width) }), ...(title !== undefined && { title }) };
    });
    columns = [...(columns ?? []), ...added];
  };
  const order = (value: string) => {
    sort = list(value).map((item) => {
      const [, sign, name] = item.match(/^([-+]?)(.*)$/)!;
      const column = Object.hasOwn(COLUMNS, name) ? COLUMNS[name] : undefined;
      if (!column) throw new PsError("unknown sort specifier");
      return { column, down: sign === "-" };
    });
  };
  const everyone = () => picks.push(() => true);

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    /** The rest of the word, or the next one. */
    const value = (rest: string, message: string) => {
      const v = rest || words[++i];
      if (v === undefined) throw new PsError(message);
      return v;
    };
    if (w.startsWith("--")) {
      const [name, given] = w.slice(2).split(/=(.*)/s);
      const long = () => given ?? value("", "option requires an argument");
      if (name === "sort") order(long());
      else if (name === "forest") tree = "forest";
      else if (name === "no-headers" || name === "no-heading" || name === "noheaders") headers = false;
      else if (name === "headers") headers = true;
      else if (name === "pid") byPid(long(), (p) => p.pid);
      else if (name === "ppid") byPid(long(), (p) => p.ppid);
      else if (name === "user") byUser(long());
      else if (name === "format") choose(long());
      else throw new PsError("unknown gnu long option");
      continue;
    }
    if (/^\d+(,\d+)*$/.test(w)) {
      byPid(w, (p) => p.pid);
      continue;
    }
    // -aux is what people write for aux.
    const dashed = w.startsWith("-") && !/^-a?ux/.test(w);
    const letters = w.replace(/^-/, "");
    for (let k = 0; k < letters.length; k++) {
      const c = letters[k];
      const rest = letters.slice(k + 1);
      const take = (message: string) => {
        k = letters.length;
        return value(rest, message);
      };
      if (dashed) {
        if (c === "e" || c === "A") everyone();
        else if (c === "a" || c === "d") picks.push((p) => p.tty !== "?" || c === "d");
        else if (c === "f") format = "full";
        else if (c === "F") format = "full";
        else if (c === "l") format = "long";
        else if (c === "j") format = "jobs";
        else if (c === "H") tree = "indent";
        else if (c === "w" || c === "y") continue;
        else if (c === "p") byPid(take("list of process IDs must follow -p"), (p) => p.pid);
        else if (c === "u" || c === "U") byUser(take(`list of ${c === "u" ? "" : "real "}users must follow -${c}`));
        else if (c === "C") {
          const wanted = list(take("list of command names must follow -C"));
          picks.push((p) => wanted.includes(shortName(p.command).slice(0, 15)));
        } else if (c === "t") {
          const wanted = list(take("list of terminals (pty, tty...) must follow -t")).map((t) => t.replace("/dev/", ""));
          if (!wanted.every((t) => session.machine.list().some((p) => p.tty === t))) throw new PsError("TTY could not be found");
          picks.push((p) => wanted.includes(p.tty));
        } else if (c === "o") choose(take("format specification must follow -o"));
        else if (c === "x") bsd = { ...bsd, x: true, used: true };
        else throw new PsError("unsupported SysV option");
        continue;
      }
      if (c === "a" || c === "x") bsd = { ...bsd, [c]: true, used: true };
      else if (c === "u" || c === "j" || c === "l") {
        format = c === "u" ? "users" : c === "j" ? "bsdJobs" : "long";
        bsd.used = true;
      } else if (c === "f") {
        tree = "forest";
        bsd.used = true;
      } else if (c === "h") headers = false;
      else if (c === "w" || c === "e" || c === "c") bsd.used = true;
      else if (c === "p" || c === "q") byPid(take("list of process IDs must follow p"), (p) => p.pid);
      else if (c === "o") choose(take("format specification must follow o"));
      else if (c === "U") byUser(take("list of users must follow U"));
      else if (c === "k") order(take("long sort specification must follow 'k'"));
      else throw new PsError("unsupported option (BSD syntax)");
    }
  }
  if (bsd.used && (bsd.a || bsd.x || picks.length === 0)) {
    // On its own it shows yours with a terminal; a adds the rest of the people, x those without one.
    picks.push((p) => (bsd.a || p.user === session.user.name) && (bsd.x || p.tty !== "?"));
  }
  if (picks.length === 0) picks.push((p) => p.tty === session.process.tty && p.user === session.user.name);
  return { shows: (p: Process) => picks.some((test) => test(p)), columns: columns ?? FORMATS[format ?? (bsd.used ? "bsd" : "simple")](), headers, tree, sort };
};

/** Children under their parents, each with what goes before its command. */
const asTree = (rows: Row[], kind: "forest" | "indent"): Row[] => {
  const inside = (parent: number) => rows.filter((r) => r.p.ppid === parent && r.p.pid !== parent);
  const known = new Set(rows.map((r) => r.p.pid));
  const walk = (r: Row, lead: string, depth: number, last: boolean): Row[] => {
    const children = inside(r.p.pid);
    const branch = kind === "indent" ? "  ".repeat(depth) : depth === 0 ? "" : `${lead} \\_ `;
    const next = depth === 0 ? "" : lead + (last ? "    " : " |  ");
    return [{ ...r, branch }, ...children.flatMap((c, i) => walk(c, next, depth + 1, i === children.length - 1))];
  };
  return rows.filter((r) => !known.has(r.p.ppid) || r.p.ppid === r.p.pid).flatMap((r) => walk(r, "", 0, true));
};

export const ps: Command = {
  name: "ps",
  description: "List processes",
  execute: (words, session: ShellSession) => {
    let asked: ReturnType<typeof read>;
    try {
      asked = read(words, session);
    } catch (e) {
      if (e instanceof PsError) return [err(`error: ${e.message}${USAGE}`)];
      throw e;
    }
    const { shows, columns, headers, tree, sort } = asked;
    let rows: Row[] = table(session, ["ps", ...words].join(" ")).filter(shows).map((p) => ({ p, session, branch: "" }));
    if (sort.length > 0) {
      const compare = (a: Row, b: Row, { key, text: show }: Column) => (key ? key(a) - key(b) : show(a) < show(b) ? -1 : Number(show(a) > show(b)));
      rows.sort((a, b) => sort.map(({ column, down }) => compare(a, b, column) * (down ? -1 : 1)).find((d) => d !== 0) ?? 0);
    }
    if (tree) rows = asTree(rows, tree);
    session.status = Number(rows.length === 0);
    const line = (cells: string[]) =>
      cells.map((cell, i) => {
        const { width, right } = columns[i];
        const wide = Math.max(width, columns[i].title.length);
        return i === columns.length - 1 && !right ? cell : right ? cell.padStart(wide) : cell.padEnd(wide);
      }).join(" ").trimEnd();
    const titled = headers && columns.some((c) => c.title !== "");
    return lines([...(titled ? [line(columns.map((c) => c.title))] : []), ...rows.map((r) => line(columns.map((c) => c.text(r))))]);
  },
};
