/** Who you are, and who else is here. */
import { Command } from "@/types/types";
import { findUser, listGroups } from "@/lib/access";
import type { ShellSession } from "@/lib/ShellSession";
import { strftime } from "@/lib/strftime";
import { upLine } from "./processes";
import { badFlag, err, lines, note, parseFlags } from "./util";

const two = (n: number) => String(n).padStart(2, "0");

export const whoami: Command = {
  name: "whoami",
  description: "Print your user name",
  execute: (_args, session: ShellSession) => lines([session.user.name]),
};

export const id: Command = {
  name: "id",
  description: "Show a user's numbers and groups",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "ugGn" });
    const user = f.operands[0] ? findUser(session.vfs, f.operands[0]) : session.user;
    if (!user) return [err(`id: '${f.operands[0]}': no such user`)];
    const known = listGroups(session.vfs);
    const groups = user.groups.map((name) => ({ name, gid: known.find((g) => g.name === name)?.gid ?? user.gid }));
    const by = <T extends { name: string }>(x: T, n: number) => (f.has("n") ? x.name : String(n));
    if (f.has("u")) return lines([by(user, user.uid)]);
    if (f.has("g")) return lines([by(groups[0], groups[0].gid)]);
    if (f.has("G")) return lines([groups.map((g) => by(g, g.gid)).join(" ")]);
    return lines([`uid=${user.uid}(${user.name}) gid=${user.gid}(${groups[0].name}) groups=${groups.map((g) => `${g.gid}(${g.name})`).join(",")}`]);
  },
};

export const groups: Command = {
  name: "groups",
  description: "List the groups you are in",
  execute: (args, session: ShellSession) => {
    if (args.length === 0) return lines([session.user.groups.join(" ")]);
    return args.flatMap((name) => {
      const user = findUser(session.vfs, name);
      return user ? lines([`${name} : ${user.groups.join(" ")}`]) : [err(`groups: '${name}': no such user`)];
    });
  },
};

// ---- Who is here ---------------------------------------------------------------------------

const DAY = 86_400_000;
const loginsOf = (session: ShellSession) => session.machine.logins?.now() ?? [];

export const users: Command = {
  name: "users",
  description: "Print the names of who is logged in",
  execute: (_args, session: ShellSession) => {
    const names = loginsOf(session).map((l) => l.user).sort();
    return names.length > 0 ? lines([names.join(" ")]) : [];
  },
};

export const who: Command = {
  name: "who",
  description: "Show who is logged in",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "Hubqams", long: ["heading", "users", "boot", "count", "all", "short"] });
    if (f.unknown) return [badFlag("who", f.unknown)];
    const all = f.has("a", "all");
    const mine = f.has("m") || f.operands.length === 2;
    if (f.operands.length > 2) return [err(`who: extra operand '${f.operands[2]}'\nTry 'who --help' for more information.`)];
    if (f.operands.length === 1) return [err(`who: ${f.operands[0]}: ${session.whyMissing(f.operands[0])}`), note("It only reads who is here now. `last` shows who has been.")];
    const here = loginsOf(session).filter((l) => !mine || l.tty === session.process.tty);
    if (f.has("q", "count")) return lines([here.map((l) => l.user).join(" "), `# users=${here.length}`]);
    const time = (at: number) => strftime("%F %R", new Date(at));
    const idle = (at: number) => {
      const minutes = Math.floor((Date.now() - at) / 60_000);
      return minutes < 1 ? "  .  " : minutes >= 1440 ? " old " : `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
    };
    const long = f.has("u", "users") || all;
    const rows = [
      ...(f.has("H", "heading") ? [`NAME     ${all ? "  " : ""}LINE         TIME            ${long ? " IDLE          PID" : ""} COMMENT`] : []),
      ...(f.has("b", "boot") || all ? [`         ${all ? "  " : ""}system boot  ${time(session.machine.booted)}`] : []),
      ...(f.has("b", "boot") && !long
        ? []
        : here.map((l) => `${l.user.padEnd(8)} ${all ? "+ " : ""}${l.tty.padEnd(12)} ${time(l.at)}${long ? ` ${idle(session.machine.logins!.used.get(l.tty) ?? l.at)}   ${String(session.machine.list().find((p) => p.tty === l.tty)?.pid ?? "").padStart(9)}` : ""} (${l.from})`)),
    ];
    return rows.length > 0 ? lines(rows) : [];
  },
};

/** Seven columns for how long: 1.00s, 5:12, 3:20m, 2days. */
const span = (ms: number) => {
  const s = ms / 1000;
  const [value, unit] = s < 60 ? [s.toFixed(2), "s"] : s < 3600 ? [`${Math.floor(s / 60)}:${two(Math.floor(s % 60))}`, " "] : s < 172_800 ? [`${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}`, "m"] : [`${Math.floor(s / 86_400)}`, "days"];
  return (value + unit).padStart(7);
};

export const w: Command = {
  name: "w",
  description: "Show who is logged in and what they are doing",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "hsfi", long: ["no-header", "short", "from", "ip-addr"] });
    if (f.unknown) return [err(`w: invalid option -- '${f.unknown.replace(/^-+/, "")}'\n\nUsage:\n w [options] [user]`)];
    const short = f.has("s", "short");
    // -f takes the column away: it is there unless someone asks for that.
    const from = !f.has("f", "from");
    const { machine } = session;
    const rows = loginsOf(session).filter((l) => !f.operands[0] || l.user === f.operands[0]).map((l) => {
      const mine = l.tty === session.process.tty;
      const running = machine.list().filter((p) => p.tty === l.tty).pop();
      const what = mine ? machine.asking?.command ?? "w" : running?.command ?? "-bash";
      const idle = span(Date.now() - (machine.logins!.used.get(l.tty) ?? l.at));
      const since = strftime(Date.now() - l.at < DAY / 2 ? "%R" : Date.now() - l.at < 7 * DAY ? "%a%H" : "%d%b%y", new Date(l.at));
      return `${l.user.padEnd(8)} ${l.tty.padEnd(8)} ${from ? l.from.padEnd(16) + " " : ""}${short ? "" : since.padEnd(6)}${idle}${short ? "" : span(50) + span(mine ? 10 : 20)}${short ? " " : "  "}${what}`;
    });
    const head = `USER     TTY      ${from ? "FROM             " : ""}${short ? "  IDLE" : "LOGIN@   IDLE   JCPU   PCPU "} WHAT`;
    return lines([...(f.has("h", "no-header") ? [] : [` ${upLine(session)}`, head]), ...rows]);
  },
};

/** (00:12), or (1+05:58) after a day. */
const lasted = (ms: number) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  return `${days ? "" : " "}(${days ? `${days}+` : ""}${two(Math.floor((minutes % 1440) / 60))}:${two(minutes % 60)})`;
};

export const last: Command = {
  name: "last",
  description: "Show who logged in, and when",
  execute: (args, session: ShellSession) => {
    // -5 is -n 5.
    const f = parseFlags(args.map((a) => a.replace(/^-(\d+)$/, "-n$1")), { bool: "FaRxiwd", value: "n", long: ["fulltimes", "hostlast", "nohostname", "system", "ip", "fullnames", "dns"], longValue: ["limit"] });
    if (f.unknown) return [badFlag("last", f.unknown)];
    const all = session.machine.logins?.all() ?? [];
    if (all.length === 0) return [err("last: cannot open /var/log/wtmp: No such file or directory")];
    const [full, atEnd, noHost] = [f.has("F", "fulltimes"), f.has("a", "hostlast"), f.has("R", "nohostname")];
    const limit = Number(f.get("n", "limit") ?? Infinity);
    const wanted = (user: string, tty: string) => f.operands.length === 0 || f.operands.some((o) => o === user || o === tty || `pts/${o}` === tty);
    const time = (at: number, format: string) => strftime(format, new Date(at));
    const row = (l: (typeof all)[number]) => {
      const start = time(l.at, full ? "%a %b %e %T %Y" : "%a %b %e %R");
      const end = l.user === "reboot" ? "  still running" : !l.until ? "  still logged in" : `- ${(l.crashed ? "crash" : time(l.until, full ? "%a %b %e %T %Y" : "%R")).padEnd(full ? 24 : 5)} ${lasted(l.until - l.at)}`;
      const host = l.from.slice(0, 16);
      return `${l.user.slice(0, 8).padEnd(8)} ${l.tty.padEnd(12)} ${noHost || atEnd ? "" : `${host.padEnd(16)} `}${start} ${atEnd ? `${end.padEnd(18)} ${l.from}` : end}`;
    };
    return lines([...[...all].reverse().filter((l) => wanted(l.user, l.tty)).slice(0, limit).map(row), "", `wtmp begins ${time(all[0].at, "%c")}`]);
  },
};
