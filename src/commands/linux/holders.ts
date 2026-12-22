/** Who is running and what they hold: pstree, pidof, killall, lsof, fuser. */
import { findUser } from "@/lib/access";
import type { Process } from "@/lib/machine";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command, TerminalLine } from "@/types/types";
import { send, signalName } from "./processes";
import { shortName } from "@/lib/liveFiles";
import { directoryOf } from "@/lib/packages";
import { table } from "./ps";
import { listening, serviceName } from "./sockets";
import { err, info, lines, parseFlags, text } from "./util";

// ---- pstree --------------------------------------------------------------------------------

const PLAIN = { fork: "-+-", only: "---", branch: "|-", last: "`-", down: "| " };
const DRAWN = { fork: "─┬─", only: "───", branch: "├─", last: "└─", down: "│ " };

const pstree: Command = {
  name: "pstree",
  description: "Draw the processes as a tree",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { bool: "acplnsuAUhTtg", long: ["arguments", "show-pids", "compact-not", "ascii", "unicode", "numeric-sort", "show-parents", "uid-changes", "long"] });
    if (f.unknown) {
      io.write([err(`pstree: ${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\nUsage: pstree [-acglpsStTuZ] [ -h | -H PID ] [ -n | -N type ]\n              [ -A | -G | -U ] [ PID | USER ]`)]);
      return 1;
    }
    const all = table(session, ["pstree", ...args].join(" "));
    const [who] = f.operands;
    const user = who !== undefined && !/^\d+$/.test(who);
    if (user && !findUser(session.vfs, who)) {
      io.write([err(`No such user name: ${who}`)]);
      return 1;
    }
    const has = (short: string, long: string) => f.has(short, long);
    const signs = has("A", "ascii") || !(io.interpreter.isLive(io) || has("U", "unicode")) ? PLAIN : DRAWN;
    const withArguments = has("a", "arguments");
    const parent = (p: Process) => all.find((q) => q.pid === p.ppid);
    const label = (p: Process) => {
      const words = p.command.replace(/^-/, "").split(" ");
      const notes = [...(has("p", "show-pids") ? [String(p.pid)] : []), ...(has("u", "uid-changes") && parent(p) && parent(p)!.user !== p.user ? [p.user] : [])];
      return shortName(p.command) + (notes.length > 0 ? (withArguments ? `,${notes.join(",")}` : `(${notes.join(",")})`) : "") + (withArguments && words.length > 1 ? ` ${words.slice(1).join(" ")}` : "");
    };
    const children = (p: Process) => all.filter((q) => q.ppid === p.pid && q.pid !== p.pid).sort((a, b) => (has("n", "numeric-sort") ? a.pid - b.pid : shortName(a.command) < shortName(b.command) ? -1 : Number(shortName(a.command) > shortName(b.command)) || a.pid - b.pid));

    /** A tree as rows of text: the first one starts with the name. */
    const draw = (p: Process): string[] => {
      const name = label(p);
      if (withArguments) {
        const list = children(p);
        return [name, ...list.flatMap((c, i) => draw(c).map((row, k) => `  ${k === 0 ? (i === list.length - 1 ? signs.last : signs.branch) : i === list.length - 1 ? "  " : signs.down}${row}`))];
      }
      // Branches that look the same are drawn once, with how many there are.
      const branches: { rows: string[]; times: number }[] = [];
      for (const rows of children(p).map(draw)) {
        const same = has("p", "show-pids") || has("c", "compact-not") ? undefined : branches.find((b) => b.rows.join("\n") === rows.join("\n"));
        if (same) same.times++;
        else branches.push({ rows, times: 1 });
      }
      const several = branches.map(({ rows, times }) => (times === 1 ? rows : rows.map((row, i) => (i === 0 ? `${times}*[${row}` : " ".repeat(`${times}*[`.length) + row) + (i === rows.length - 1 ? "]" : ""))));
      if (several.length === 0) return [name];
      const gap = " ".repeat(name.length + 1);
      return several.flatMap((rows, i) => {
        const last = i === several.length - 1;
        return rows.map((row, k) => (i === 0 && k === 0 ? name + (several.length === 1 ? signs.only : signs.fork) : k === 0 ? gap + (last ? signs.last : signs.branch) : `${gap}${last ? "  " : signs.down}`) + row);
      });
    };

    let tops: Process[];
    if (user) tops = all.filter((p) => p.user === who && parent(p)?.user !== who);
    else {
      const top = all.find((p) => p.pid === Number(who ?? all[0]?.pid));
      tops = top ? [top] : [];
    }
    if (tops.length === 0) return 1;
    const line = (rows: string[], p: Process) => {
      // -s: from the first process down to this one.
      for (let up = parent(p); has("s", "show-parents") && up; up = parent(up)) rows = rows.map((row, i) => (i === 0 ? label(up!) + signs.only : " ".repeat(label(up!).length + 3)) + row);
      return rows;
    };
    io.write(lines(tops.flatMap((p, i) => [...(i > 0 ? [""] : []), ...line(draw(p), p)])));
  },
};

// ---- pidof, killall --------------------------------------------------------------------------

const pidof: Command = {
  name: "pidof",
  description: "Find the numbers of the processes of a program",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "scnqx", value: "oS" });
    const skip = f.all("o").flatMap((o) => o.split(","));
    const found = session.machine.list().filter((p) => f.operands.some((name) => shortName(p.command) === name.split("/").pop()) && !skip.includes(String(p.pid))).map((p) => p.pid).reverse();
    session.status = Number(found.length === 0);
    return f.has("q") || found.length === 0 ? [] : lines([(f.has("s") ? found.slice(0, 1) : found).join(f.get("S") ?? " ")]);
  },
};

const killall: Command = {
  name: "killall",
  description: "End every process of a program",
  execute: (args, session: ShellSession) => {
    if (args.includes("-l")) return lines(["HUP INT QUIT ILL TRAP ABRT BUS FPE KILL USR1 SEGV USR2 PIPE ALRM TERM STKFLT CHLD CONT STOP TSTP"]);
    const sign = args.find((a) => /^-(\d+|SIG[A-Z]+|[A-Z]{2,}\d?)$/.test(a));
    const f = parseFlags(args.filter((a) => a !== sign), { bool: "eIgiqrvw", value: "su", long: ["quiet", "verbose", "exact", "ignore-case", "regexp", "wait"], longValue: ["signal", "user"] });
    const wanted = f.get("s", "signal") ?? sign?.slice(1) ?? "TERM";
    const signal = signalName(wanted);
    if (!signal) return [err(`${wanted}: unknown signal; killall -l lists signals.`)];
    const user = f.get("u", "user");
    if (f.operands.length === 0 && user === undefined) return [err("Usage: killall [OPTION]... [--] NAME...\n       killall -l, --list\n       killall -V, --version")];
    let any = false;
    const said = (f.operands.length > 0 ? f.operands : [undefined]).flatMap((name): TerminalLine[] => {
      const matches = (p: Process) => name === undefined || (f.has("r", "regexp") ? new RegExp(name).test(shortName(p.command)) : f.has("I", "ignore-case") ? shortName(p.command).toLowerCase() === name.toLowerCase() : shortName(p.command) === name);
      const found = session.machine.list().filter((p) => matches(p) && (user === undefined || p.user === user));
      if (found.length === 0) return f.has("q", "quiet") ? [] : [err(`${name ?? user}: no process found`)];
      return found.flatMap((p) => {
        const problem = send(session, p, signal);
        if (problem) return [err(`${shortName(p.command)}(${p.pid}): ${problem}`)];
        any = true;
        return f.has("v", "verbose") ? [info(`Killed ${shortName(p.command)}(${p.pid}) with signal ${wanted === "TERM" ? 15 : wanted}`)] : [];
      });
    });
    session.status = Number(!any);
    return said;
  },
};

// ---- lsof, fuser -------------------------------------------------------------------------------

interface Handle {
  p: Process;
  fd: string;
  type: string;
  size: string;
  node: string;
  name: string;
}

/** What a process has open, as far as anyone can tell from its command. */
const handles = (session: ShellSession, p: Process): Handle[] => {
  // Only root sees what the processes of others have open.
  if (session.user.uid !== 0 && p.user !== session.user.name) return [];
  const node = (path: string) => String(100_000 + [...path].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 900_000, 7));
  const home = findUser(session.vfs, p.user)?.home ?? "/";
  const cwd = p.tty !== "?" ? session.cwd : "/";
  const program = p.command.replace(/^-/, "").split(/[\s:]/)[0];
  const file = (path: string, fd: string): Handle => {
    const item = session.getFile(path);
    return { p, fd, type: item?.type === "directory" ? "DIR" : "REG", size: String(item?.size ?? 4096), node: node(path), name: path };
  };
  // "sshd: ..." is what it says it does, not what it was given.
  const named = (/^\S+: /.test(p.command) ? [] : p.command.split(" ").slice(1)).filter((w) => !w.startsWith("-")).map((w) => session.resolvePath(w, cwd === "/" ? home : cwd)).filter((path) => session.getFile(path)?.type === "file");
  const sockets = listening(session).filter((s) => s.pid === p.pid);
  return [
    file(cwd, "cwd"), file("/", "rtd"), { ...file(program.startsWith("/") ? program : `${directoryOf(program)}/${program}`, "txt"), type: "REG", size: String(p.memory * 256) },
    ...(p.tty === "?" ? [] : ["0u", "1u", "2u"].map((fd) => ({ p, fd, type: "CHR", size: "0t0", node: p.tty.replace(/\D/g, "") || "3", name: `/dev/${p.tty}` }))),
    ...named.map((path, i) => file(path, `${i + 3}r`)),
    ...sockets.map((s, i) => ({ p, fd: `${named.length + i + 3}u`, type: "IPv4", size: "0t0", node: s.protocol.toUpperCase(), name: `${s.local ? "127.0.0.1" : "*"}:${s.port}${s.protocol === "tcp" ? " (LISTEN)" : ""}` })),
  ];
};
const isSocket = (h: Handle) => h.type === "IPv4";
const DEVICE = { DIR: "8,1", REG: "8,1", CHR: "136,0" } as Record<string, string>;

const lsof: Command = {
  name: "lsof",
  description: "List what the processes have open: files and ports",
  execute: (args, session: ShellSession) => {
    // -i alone is every connection; -i :80 may come in one word or two.
    const words: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const glued = args[i].match(/^-([nPltR]*)i(.*)$/);
      if (!glued) words.push(args[i]);
      else {
        if (glued[1]) words.push(`-${glued[1]}`);
        const next = !glued[2] && args[i + 1] !== undefined && /^(:|@|[46]|tcp|udp)/i.test(args[i + 1]) ? args[++i] : "";
        words.push(`--net=${glued[2] || next}`);
      }
    }
    const f = parseFlags(words, { bool: "anPtlRUV", value: "puscdD+", long: [], longValue: ["net"] });
    if (f.unknown) return [err(`lsof: illegal option character: ${f.unknown}\nlsof 4.95.0\n latest revision: https://github.com/lsof-org/lsof\n usage: [-?abhKlnNoOPRtUvVX] [+|-c c] [+|-d s] [+D D] [+|-E] [+|-e s] [+|-f[gG]]\nUse the \`\`-h'' option to get more help information.`)];
    const directory = f.operands.indexOf("+D");
    const files = f.operands.filter((o) => o !== "+D");
    const tests: ((h: Handle) => boolean)[] = [];
    const net = f.get("net");
    if (net !== undefined) {
      const m = net.match(/^([46])?(tcp|udp)?(?:@([^:]+))?(?::([\w,-]+))?$/i);
      if (!m) return [err(`lsof: unacceptable Internet address in: -i ${net}`)];
      const ports = m[4]?.split(",").map((p) => {
        const [from, to = from] = p.split("-").map((n) => (/^\d+$/.test(n) ? Number(n) : [22, 80, 443, 3306, 5432, 6379].find((k) => serviceName(k) === n) ?? -1));
        return [from, to];
      });
      tests.push((h) => {
        const port = Number(h.name.match(/:(\d+)/)?.[1]);
        return isSocket(h) && m[1] !== "6" && (!m[2] || h.node.toLowerCase() === m[2].toLowerCase()) && (!ports || ports.some(([a, b]) => port >= a && port <= b));
      });
    }
    const pids = f.get("p")?.split(",");
    if (pids) tests.push((h) => pids.includes(String(h.p.pid)));
    const users = f.get("u")?.split(",");
    if (users) tests.push((h) => (users[0].startsWith("^") ? !users.includes(`^${h.p.user}`) : users.includes(h.p.user)));
    const commands = f.all("c");
    if (commands.length > 0) tests.push((h) => commands.some((c) => shortName(h.p.command).startsWith(c)));
    const problems: TerminalLine[] = [];
    if (files.length > 0) {
      const paths = files.filter((name) => {
        if (!session.pathExists(name)) problems.push(err(`lsof: status error on ${name}: ${session.whyMissing(name)}`));
        return session.pathExists(name);
      }).map((name) => session.resolvePath(name));
      tests.push((h) => paths.some((path) => h.name === path || (directory >= 0 && h.name.startsWith(`${path}/`))));
    }
    // Several conditions are alternatives, unless -a joins them.
    const shows = (h: Handle) => tests.length === 0 || (f.has("a") ? tests.every((t) => t(h)) : tests.some((t) => t(h)));
    const states = f.get("s");
    const found = session.machine.list().flatMap((p) => handles(session, p)).filter(shows).filter((h) => !states || !isSocket(h) || new RegExp(states.split(":")[1] ?? "", "i").test(h.name));
    session.status = Number(found.length === 0 || problems.length > 0);
    if (f.has("t")) return [...problems, ...lines([...new Set(found.map((h) => String(h.p.pid)))])];
    if (found.length === 0) return problems;
    const cells = found.map((h) => [
      shortName(h.p.command).slice(0, 9), String(h.p.pid), f.has("l") ? String(findUser(session.vfs, h.p.user)?.uid ?? 0) : h.p.user, `${h.fd}${/^\d/.test(h.fd) ? " " : "  "}`, h.type, isSocket(h) ? String(20_000 + h.p.pid) : DEVICE[h.type], h.size, h.node,
      f.has("P") ? h.name : h.name.replace(/:(\d+)/, (whole, port) => (isSocket(h) && serviceName(Number(port)) ? `:${serviceName(Number(port))}` : whole)),
    ]);
    const titles = ["COMMAND", "PID", "USER", "FD", "TYPE", "DEVICE", "SIZE/OFF", "NODE", "NAME"];
    const width = (i: number) => Math.max(titles[i].length, ...cells.map((r) => r[i].length));
    const widths = titles.map((_, i) => width(i));
    // Everything goes to the right. The letters after a descriptor stick out of its column.
    const line = (row: string[]) => row.map((cell, i) => (i === 8 ? cell : i === 0 ? cell.padEnd(widths[i]) : i === 3 ? cell.padStart(6) : cell.padStart(widths[i]))).join(" ");
    return [...problems, ...lines([line(titles.map((t) => (t === "FD" ? "FD  " : t))), ...cells.map((r) => line(r))])];
  },
};

const fuser: Command = {
  name: "fuser",
  description: "Find who uses a file or a port",
  execute: (args, session: ShellSession) => {
    const sign = args.find((a) => /^-(\d+|SIG[A-Z]+|[A-Z]{3,}\d?)$/.test(a));
    const f = parseFlags(args.filter((a) => a !== sign), { bool: "kvuimsaw", value: "n", long: ["kill", "verbose", "user", "interactive", "silent"], longValue: ["namespace"] });
    if (f.operands.length === 0) return [err("No process specification given\nUsage: fuser [-fIMuvw] [-a|-s] [-4|-6] [-c|-m|-n SPACE]\n             [-k [-i] [-SIGNAL]] NAME...\n       fuser -l\n       fuser -V")];
    const space = f.get("n", "namespace");
    const result: TerminalLine[] = [];
    let any = false;
    const verbose = f.has("v", "verbose");
    for (const name of f.operands) {
      const port = name.match(/^(\d+)\/(tcp|udp)$/) ?? (space && space !== "file" ? name.match(/^(\d+)()$/) : null);
      const protocol = port?.[2] || space;
      if (!port && !session.pathExists(name)) {
        result.push(err(`Specified filename ${name} does not exist.`));
        continue;
      }
      const path = session.resolvePath(name);
      const users = session.machine.list().flatMap((p) => {
        const held = handles(session, p).filter((h) => (port ? isSocket(h) && h.node.toLowerCase() === protocol && h.name.split(" ")[0].endsWith(`:${port[1]}`) : !isSocket(h) && h.name === path));
        return held.length === 0 ? [] : [{ p, code: held.map((h) => ({ cwd: "c", rtd: "r", txt: "e" })[h.fd] ?? (verbose ? "F" : "")).join("") }];
      });
      if (users.length === 0) continue;
      any = true;
      const label = `${port ? `${port[1]}/${protocol}` : path}:`.padEnd(20);
      if (verbose) {
        const access = (code: string) => ["F", "r", "c", "e", "m"].map((c) => (code.includes(c) ? c : ".")).join("");
        result.push(info(`${" ".repeat(21)}${"USER".padEnd(8)}    PID ACCESS COMMAND\n${users.map(({ p, code }, i) => `${(i === 0 ? label : "").padEnd(21)}${p.user.padEnd(8)} ${String(p.pid).padStart(6)} ${access(code)}  ${shortName(p.command)}`).join("\n")}`));
      } else if (!f.has("s", "silent")) {
        // The numbers go to the output, everything else to the errors.
        result.push({ ...info(""), ...text(`${label} `)[0], type: "error", info: true }, ...users.flatMap(({ p, code }) => [...text(`${String(p.pid).padStart(6)}`), ...(code ? [{ ...text(code)[0], type: "error" as const, info: true }] : [])]), { ...text("\n")[0], type: "error", info: true });
      }
      if (f.has("k", "kill")) for (const { p } of users) {
        const problem = send(session, p, signalName(sign?.slice(1) ?? "KILL") ?? "KILL");
        if (problem) result.push(err(`Could not kill process ${p.pid}: ${problem}`));
      }
    }
    session.status = Number(!any);
    return result;
  },
};

export const holders: Record<string, Command> = { pstree, pidof, killall, lsof, fuser };
