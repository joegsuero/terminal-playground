/** Looking at processes and ending them. */
import { Command, TerminalLine } from "@/types/types";
import type { Process } from "@/lib/machine";
import { Exit, ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { cut, fill, hasScreen, isText, KEY, show, sizeOf, STYLE } from "@/lib/screen/frame";
import { err, lines, parseFlags } from "./util";

const two = (n: number) => String(n).padStart(2, "0");
const clock = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
const MEMORY = 8_192_000;

/** The table, with the command that is asking for it. */
const table = (session: ShellSession, self: string): Process[] => [
  ...session.machine.list(),
  { pid: session.machine.list().reduce((n, p) => Math.max(n, p.pid), 0) + 1, ppid: session.pid, user: session.user.name, tty: session.process.tty, command: self, started: Date.now(), memory: 3_200 },
];

const shortName = (command: string) => command.replace(/^\[|\]$/g, "").replace(/^-/, "").split(/[\s:]/)[0].split("/").pop()!;
const since = (p: Process) => (Date.now() - p.started > 86_400_000 ? new Date(p.started).toDateString().slice(4, 10) : clock(new Date(p.started)).slice(0, 5));

export const ps: Command = {
  name: "ps",
  description: "List processes",
  execute: (args, session: ShellSession) => {
    const all = table(session, ["ps", ...args].join(" "));
    const letters = args.map((a) => a.replace(/^-/, "")).join("");
    if (args.some((a) => a.startsWith("-p"))) {
      const wanted = args.join(" ").match(/\d+/g)?.map(Number) ?? [];
      const found = all.filter((p) => wanted.includes(p.pid));
      session.status = Number(found.length === 0);
      return lines(["    PID TTY          TIME CMD", ...found.map((p) => `${String(p.pid).padStart(7)} ${p.tty.padEnd(8)} 00:00:00 ${shortName(p.command)}`)]);
    }
    if (letters.includes("u") && !letters.includes("f")) {
      // "aux": everyone's. "u" alone: only yours.
      const shown = letters.includes("a") || letters.includes("x") ? all : all.filter((p) => p.user === session.user.name);
      return lines([
        "USER         PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND",
        ...shown.map((p) => `${p.user.padEnd(8)} ${String(p.pid).padStart(7)}  0.0 ${((p.memory / MEMORY) * 100).toFixed(1).padStart(4)} ${String(p.memory * 3).padStart(6)} ${String(p.memory).padStart(5)} ${p.tty.padEnd(8)} ${(p.command.startsWith("-") ? "Ss" : p.command.startsWith("ps") ? "R+" : "S").padEnd(4)} ${since(p)}   0:00 ${p.command}`),
      ]);
    }
    const everyone = /[eA]/.test(letters);
    const shown = everyone ? all : all.filter((p) => p.tty === session.process.tty);
    if (letters.includes("f")) {
      return lines(["UID          PID    PPID  C STIME TTY          TIME CMD", ...shown.map((p) => `${p.user.padEnd(8)} ${String(p.pid).padStart(7)} ${String(p.ppid).padStart(7)}  0 ${since(p)} ${p.tty.padEnd(8)} 00:00:00 ${p.command}`)]);
    }
    return lines(["    PID TTY          TIME CMD", ...shown.map((p) => `${String(p.pid).padStart(7)} ${p.tty.padEnd(8)} 00:00:00 ${shortName(p.command)}`)]);
  },
};

const upFor = (session: ShellSession) => {
  const minutes = Math.floor((Date.now() - session.machine.booted) / 60_000);
  return `up ${Math.floor(minutes / 60)}:${two(minutes % 60)}`;
};

export const uptime: Command = {
  name: "uptime",
  description: "Show how long the system has been running",
  execute: (_args, session: ShellSession) => lines([` ${clock(new Date())} ${upFor(session)},  1 user,  load average: 0.15, 0.25, 0.18`]),
};

/** How busy a process looks now: a little, and never the same. */
const load = (p: Process) => {
  if (/^(top|htop)\b/.test(p.command)) return 0.3 + Math.random() * 0.7;
  if (/^(yes|while |stress)\b/.test(p.command)) return 97 + Math.random() * 3;
  return p.tty === "?" && p.memory > 6000 && Math.random() < 0.3 ? Math.random() * 0.7 : 0;
};

interface Row {
  p: Process;
  cpu: number;
}
const cpuTime = (p: Process) => {
  const s = ((Date.now() - p.started) / 1000) * (p.memory / 4_000_000);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`;
};

const topHead = (session: ShellSession, rows: Row[]): string[] => {
  const all = rows.map((r) => r.p);
  const used = all.reduce((n, p) => n + p.memory, 0) / 1024 + 1180;
  const mib = (n: number) => n.toFixed(1).padStart(8);
  const user = Math.min(98, 1.1 + rows.reduce((n, r) => n + r.cpu, 0) / 4);
  const stopped = session.jobs.all().filter((j) => j.state === "Stopped").length;
  const count = (n: number) => String(n).padStart(3);
  return [
    `top - ${clock(new Date())} ${upFor(session)},  1 user,  load average: 0.15, 0.25, 0.18`,
    `Tasks: ${count(all.length)} total,   1 running, ${count(all.length - 1 - stopped)} sleeping, ${count(stopped)} stopped,   0 zombie`,
    `%Cpu(s): ${user.toFixed(1).padStart(4)} us,  0.8 sy,  0.0 ni, ${(99.2 - user).toFixed(1).padStart(4)} id,  0.0 wa,  0.0 hi,  0.0 si,  0.0 st`,
    `MiB Mem : ${mib(8000)} total, ${mib(8000 - used - 536)} free, ${mib(used)} used, ${mib(536)} buff/cache`,
    `MiB Swap: ${mib(2048)} total, ${mib(2048)} free, ${mib(0)} used. ${mib(8000 - used)} avail Mem`,
    "",
  ];
};
const TOP_COLUMNS = "    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND";
const topRow = ({ p, cpu }: Row, whole = false) =>
  `${String(p.pid).padStart(7)} ${p.user.padEnd(8)}  20   0 ${String(p.memory * 3).padStart(7)} ${String(p.memory).padStart(6)} ${String(Math.floor(p.memory / 2)).padStart(6)} ${cpu > 50 || /^h?top\b/.test(p.command) ? "R" : "S"} ${cpu.toFixed(1).padStart(5)} ${((p.memory / MEMORY) * 100).toFixed(1).padStart(5)} ${cpuTime(p).padStart(9)} ${whole ? p.command : shortName(p.command)}`;

const SORTS: Record<string, (a: Row, b: Row) => number> = {
  P: (a, b) => b.cpu - a.cpu || b.p.memory - a.p.memory,
  M: (a, b) => b.p.memory - a.p.memory,
  N: (a, b) => b.p.pid - a.p.pid,
  T: (a, b) => a.p.started - b.p.started,
};

export const top: Command = {
  name: "top",
  description: "Show what uses the processor and the memory",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    // The shell lists it itself once it waits; until then, or in a pipe, it does it here.
    const listed = () => (session.machine.list().some((p) => /^top\b/.test(p.command) && p.tty === session.process.tty) ? session.machine.list() : table(session, ["top", ...args].join(" ")));
    const take = () => listed().map((p) => ({ p, cpu: load(p) })).sort(SORTS.P);
    const option = (name: string) => args[args.indexOf(name) + 1];
    if (args.some((a) => /^-\w*b/.test(a)) || !hasScreen(io)) {
      const rows = take();
      io.write(lines([...topHead(session, rows), TOP_COLUMNS, ...rows.map((r) => topRow(r))]));
      return;
    }
    let wait = args.includes("-d") ? Math.max(0.1, Number(option("-d")) || 3) : 3;
    let only = args.includes("-u") ? option("-u") : "";
    let sort = "P";
    let reverse = false;
    let whole = args.includes("-c");
    let from = 0;
    let message = "";
    let asking: { label: string; text: string; then: (answer: string) => void } | null = null;
    let help = false;
    let rows = take();
    let due = Date.now() + wait * 1000;
    const kill = (pid: string, signal: string) => {
      const name = signalName(signal || "15");
      const problem = name ? send(session, session.machine.get(Number(pid)), name) : "Invalid signal";
      message = problem ? `Failed signal pid '${pid}' with '${signal || 15}': ${problem}` : "";
      rows = take();
    };
    for (;;) {
      const size = sizeOf(session);
      const shown = rows.filter((r) => !only || r.p.user === only).sort(SORTS[sort]);
      if (reverse) shown.reverse();
      from = Math.max(0, Math.min(from, shown.length - 1));
      const head = topHead(session, rows);
      head[5] = asking ? asking.label + asking.text : message ? `${STYLE.reverse}${message}${STYLE.reset}` : "";
      const screen = help
        ? ["Help for Interactive Commands - procps-ng", "", "  P  sort by %CPU          M  sort by %MEM", "  N  sort by PID           T  sort by time", "  R  reverse the order     c  whole command or its name", "  u  only one user         k  kill a process", "  d  seconds between updates", "  Up, Down  scroll         q  quit", "", "Press any key to go back"]
        : [...head, STYLE.reverse + fill(TOP_COLUMNS, size.columns) + STYLE.reset, ...shown.slice(from).map((r) => (r.cpu > 50 || /^top\b/.test(r.p.command) ? `${STYLE.bold}${topRow(r, whole)}${STYLE.reset}` : topRow(r, whole)))];
      const key = yield* show({ lines: screen.slice(0, size.rows).map((l) => cut(l, size.columns)), cursor: asking ? [5, (asking.label + asking.text).length] : undefined }, Math.max(1, due - Date.now()));
      if (Date.now() >= due) {
        rows = take();
        due = Date.now() + wait * 1000;
      }
      if (key === null) continue;
      message = "";
      if (help) {
        help = false;
        continue;
      }
      if (asking) {
        if (key === KEY.escape) asking = null;
        else if (key === KEY.backspace) asking.text = asking.text.slice(0, -1);
        else if (key === KEY.enter) {
          const { then, text } = asking;
          asking = null;
          then(text.trim());
        } else if (isText(key)) asking.text += key;
        continue;
      }
      const first = String(shown[from]?.p.pid ?? "");
      if (key === "q") return;
      if (Object.hasOwn(SORTS, key)) sort = key;
      else if (key === "R") reverse = !reverse;
      else if (key === "c") whole = !whole;
      else if (key === "h" || key === "?") help = true;
      else if (key === KEY.down) from++;
      else if (key === KEY.up) from--;
      else if (key === " ") due = 0;
      else if (key === "u") asking = { label: "Which user (blank for all) ", text: "", then: (name) => (only = name) };
      else if (key === "d" || key === "s") asking = { label: `Change delay from ${wait.toFixed(1)} to `, text: "", then: (n) => (wait = Number(n) > 0 ? Number(n) : wait) };
      else if (key === "k")
        asking = {
          label: `PID to signal/kill [default pid = ${first}] `,
          text: "",
          then: (pid) => (asking = { label: `Send pid ${pid || first} signal [15/sigterm] `, text: "", then: (signal) => kill(pid || first, signal) }),
        };
    }
  },
};

export const htop: Command = {
  name: "htop",
  description: "Watch the processes, with colours and a cursor",
  execute: () => [err("Error opening terminal: unknown.")],
  *run(_args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    if (!hasScreen(io)) {
      io.write([err("Error opening terminal: unknown.")]);
      return 1;
    }
    let sort = "P";
    let tree = false;
    let at = 0;
    let query: { kind: "search" | "filter"; text: string } | null = null;
    let filter = "";
    let picking: number | null = null;
    let message = "";
    const cores = [0, 1, 2, 3];
    let busy = cores.map(() => Math.random() * 6);
    const take = () => session.machine.list().map((p) => ({ p, cpu: load(p) }));
    let rows = take();
    let due = Date.now() + 1500;
    const bar = (label: string, share: number, text: string, width: number) => {
      const room = Math.max(4, width - 6);
      const full = Math.round(share * room);
      const cells = [...("|".repeat(full).padEnd(room - text.length).slice(0, room - text.length) + text)];
      return `${STYLE.cyan}${label.padStart(3)}${STYLE.reset}${STYLE.bold}[${STYLE.reset}${STYLE.green}${cells.slice(0, full).join("")}${STYLE.reset}${STYLE.grey}${cells.slice(full).join("")}${STYLE.reset}${STYLE.bold}]${STYLE.reset}`;
    };
    for (;;) {
      const { rows: height, columns } = sizeOf(session);
      const half = Math.floor(columns / 2) - 1;
      const used = rows.reduce((n, r) => n + r.p.memory, 0) / 1024 + 1180;
      const tasks = rows.length;
      const g = (mib: number) => `${(mib / 1024).toFixed(2)}G`;
      const meters = [
        [bar("0", busy[0] / 100, `${busy[0].toFixed(1)}%`, half), `Tasks: ${STYLE.bold}${tasks}${STYLE.reset}, 1 running`],
        [bar("1", busy[1] / 100, `${busy[1].toFixed(1)}%`, half), "Load average: 0.15 0.25 0.18"],
        [bar("2", busy[2] / 100, `${busy[2].toFixed(1)}%`, half), `Uptime: ${upFor(session).slice(3).padStart(5, "0")}:00`],
        [bar("3", busy[3] / 100, `${busy[3].toFixed(1)}%`, half), ""],
        [bar("Mem", used / 8000, `${g(used)}/7.81G`, half), ""],
        [bar("Swp", 0, "0K/2.00G", half), ""],
      ].map(([a, b]) => `${a}  ${b}`);
      let shown = rows.filter((r) => !filter || r.p.command.includes(filter)).sort(SORTS[sort]);
      const depth = new Map<number, number>();
      if (tree) {
        const walk = (pid: number, level: number): Row[] => shown.filter((r) => r.p.ppid === pid).sort(SORTS.N).reverse().flatMap((r) => (depth.set(r.p.pid, level), [r, ...walk(r.p.pid, level + 1)]));
        const known = new Set(shown.map((r) => r.p.pid));
        shown = shown.filter((r) => !known.has(r.p.ppid)).sort(SORTS.N).reverse().flatMap((r) => (depth.set(r.p.pid, 0), [r, ...walk(r.p.pid, 1)]));
      }
      at = Math.max(0, Math.min(at, shown.length - 1));
      const room = Math.max(1, height - meters.length - 3);
      const top = Math.max(0, Math.min(at - Math.floor(room / 2), shown.length - room));
      const head = "    PID USER      PRI  NI  VIRT   RES   SHR S  CPU% MEM%   TIME+  Command";
      const size = (kib: number) => (kib >= 10_000 ? `${Math.round(kib / 1024)}M` : String(kib)).padStart(5);
      const body = shown.slice(top, top + room).map((r, i) => {
        const text = `${String(r.p.pid).padStart(7)} ${r.p.user.padEnd(9)}  20   0 ${size(r.p.memory * 3)} ${size(r.p.memory)} ${size(Math.floor(r.p.memory / 2))} ${r.cpu > 50 ? "R" : "S"} ${r.cpu.toFixed(1).padStart(5)} ${((r.p.memory / MEMORY) * 100).toFixed(1).padStart(4)} ${cpuTime(r.p).padStart(8)}  ${"  ".repeat(Math.max(0, (depth.get(r.p.pid) ?? 0) - 1))}${(depth.get(r.p.pid) ?? 0) > 0 ? "└─ " : ""}${r.p.command}`;
        return top + i === at ? `\x1b[30;46m${fill(text, columns)}${STYLE.reset}` : r.p.user === session.user.name ? text : `${STYLE.grey}${text}${STYLE.reset}`;
      });
      while (body.length < room) body.push("");
      const signals = ["15 SIGTERM", " 9 SIGKILL", " 1 SIGHUP ", " 2 SIGINT ", "19 SIGSTOP", "18 SIGCONT"];
      if (picking !== null) signals.forEach((s, i) => (body[i] = `${i === picking ? "\x1b[30;46m" : STYLE.reverse} ${s} ${STYLE.reset} ${cut(body[i], columns - 14)}`));
      const label = (key: string, what: string) => `${key}\x1b[30;46m${what}${STYLE.reset}`;
      const bottom = query
        ? `${query.kind === "search" ? "Search" : "Filter"}: ${query.text}`
        : picking !== null
          ? `${label("Enter", "Send   ")}${label("Esc", "Cancel ")}`
          : message || [["F3", "Search"], ["F4", "Filter"], ["F5", tree ? "List  " : "Tree  "], ["F6", "SortBy"], ["F9", "Kill  "], ["F10", "Quit"]].map(([k, w]) => label(k, w)).join("");
      const key = yield* show({ lines: [...meters, "", `\x1b[30;42m${fill(head, columns)}${STYLE.reset}`, ...body, bottom].slice(0, height).map((l) => cut(l, columns)), cursor: query ? [height - 1, 8 + query.text.length] : undefined }, Math.max(1, due - Date.now()));
      if (Date.now() >= due) {
        rows = take();
        busy = cores.map((_, i) => Math.min(99, Math.random() * 6 + (i === 0 ? rows.reduce((n, r) => n + (r.cpu > 50 ? r.cpu : 0), 0) : 0)));
        due = Date.now() + 1500;
      }
      if (key === null) continue;
      message = "";
      if (query) {
        if (key === KEY.escape) {
          if (query.kind === "filter") filter = "";
          query = null;
        } else if (key === KEY.enter) query = null;
        else {
          if (key === KEY.backspace) query.text = query.text.slice(0, -1);
          else if (isText(key)) query.text += key;
          const { text, kind } = query;
          if (kind === "filter") filter = text;
          else if (text) at = Math.max(0, shown.findIndex((r) => r.p.command.includes(text)));
        }
        continue;
      }
      if (picking !== null) {
        if (key === KEY.down) picking = Math.min(signals.length - 1, picking + 1);
        else if (key === KEY.up) picking = Math.max(0, picking - 1);
        else if (key === KEY.escape || key === "q") picking = null;
        else if (key === KEY.enter) {
          const problem = send(session, shown[at]?.p, signalName(signals[picking].trim().split(" ")[0])!);
          message = problem ? `${STYLE.red}${problem}${STYLE.reset}` : "";
          picking = null;
          rows = take();
        }
        continue;
      }
      if (key === "q" || key === "\x1b[21~") return;
      if (key === KEY.down || key === "j") at++;
      else if (key === KEY.up) at--;
      else if (key === KEY.pageDown) at += room;
      else if (key === KEY.pageUp) at -= room;
      else if (key === KEY.home) at = 0;
      else if (key === KEY.end) at = shown.length - 1;
      else if (key === "P" || key === "M" || key === "T" || key === "N") [sort, tree] = [key, false];
      else if (key === ">" || key === "\x1b[17~") [sort, tree] = ["PMTN"["PMTN".indexOf(sort) + 1] ?? "P", false];
      else if (key === "t" || key === "\x1b[15~") tree = !tree;
      else if (key === "/" || key === "\x1bOR" || key === "\x1b[13~") query = { kind: "search", text: "" };
      else if (key === "\\" || key === "\x1bOS" || key === "\x1b[14~") query = { kind: "filter", text: filter };
      else if (key === "k" || key === "\x1b[20~") picking = 0;
    }
  },
};

const SIGNALS = ["", "HUP", "INT", "QUIT", "ILL", "TRAP", "ABRT", "BUS", "FPE", "KILL", "USR1", "SEGV", "USR2", "PIPE", "ALRM", "TERM", "STKFLT", "CHLD", "CONT", "STOP", "TSTP"];
/** 9, KILL and SIGKILL are the same signal. */
const signalName = (text: string): string | undefined => {
  const name = /^\d+$/.test(text) ? SIGNALS[Number(text)] : text.toUpperCase().replace(/^SIG/, "");
  return name !== undefined && (SIGNALS.includes(name) || name === "0") ? name || "0" : undefined;
};

/** Send a signal: null when it was sent, or why it was not. */
const send = (session: ShellSession, p: Process | undefined, signal: string): string | null => {
  if (!p) return "No such process";
  if (session.user.uid !== 0 && p.user !== session.user.name) return "Operation not permitted";
  if (signal === "0") return null;
  if (p.pid === session.pid) {
    // An interactive bash ignores everything but KILL and HUP.
    if (signal === "KILL" || signal === "HUP") throw new Exit(137);
    return null;
  }
  if (p.kill) p.kill(signal);
  else if (p.pid > 2 && p.tty === "?") session.machine.end(p.pid);
  return null;
};

export const kill: Command = {
  name: "kill",
  description: "End a process, or send it another signal",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const usage = () => {
      io.write([err("kill: usage: kill [-s sigspec | -n signum | -sigspec] pid | jobspec ... or kill -l [sigspec]")]);
      return 2;
    };
    if (args.length === 0) return usage();
    if (args[0] === "-l") {
      io.write(lines([SIGNALS.slice(1).map((s, i) => `${String(i + 1).padStart(2)}) SIG${s}`).join("  ")]));
      return;
    }
    let signal = "TERM";
    let targets = args;
    if (args[0] === "-s" || args[0] === "-n") {
      signal = args[1] ?? "";
      targets = args.slice(2);
    } else if (/^-./.test(args[0]) && args[0] !== "--") {
      signal = args[0].slice(1);
      targets = args.slice(1);
    } else if (args[0] === "--") targets = args.slice(1);
    const name = signalName(signal);
    if (!name) {
      io.write([err(`bash: kill: ${signal}: invalid signal specification`)]);
      return 1;
    }
    if (targets.length === 0) return usage();
    const problems: TerminalLine[] = [];
    for (const t of targets) {
      if (t.startsWith("%")) {
        const job = session.jobs.find(t);
        const problem = job ? send(session, job.process, name) : "no such job";
        if (problem) problems.push(err(`bash: kill: ${t}: ${problem}`));
      } else if (!/^\d+$/.test(t)) problems.push(err(`bash: kill: ${t}: arguments must be process or job IDs`));
      else {
        const problem = send(session, session.machine.get(Number(t)), name);
        if (problem) problems.push(err(`bash: kill: (${t}) - ${problem}`));
      }
    }
    io.write(problems);
  },
};

const matching = (session: ShellSession, args: string[]) => {
  const f = parseFlags(args, { bool: "flxna", value: "u" });
  if (f.operands.length === 0 && f.get("u") === undefined) return null;
  const regex = new RegExp(f.has("x") ? `^(?:${f.operands[0]})$` : f.operands[0] ?? "");
  return session.machine.list().filter((p) => regex.test(f.has("f") ? p.command : shortName(p.command)) && (f.get("u") === undefined || p.user === f.get("u")));
};

export const pgrep: Command = {
  name: "pgrep",
  description: "Find processes by name",
  execute: (args, session: ShellSession) => {
    const found = matching(session, args);
    if (!found) return [err("pgrep: no matching criteria specified\nTry `pgrep --help' for more information.")];
    session.status = Number(found.length === 0);
    return lines(found.map((p) => (args.some((a) => /^-[a-z]*[la]/.test(a)) ? `${p.pid} ${args.some((a) => /^-[a-z]*a/.test(a)) ? p.command : shortName(p.command)}` : String(p.pid))));
  },
};

export const pkill: Command = {
  name: "pkill",
  description: "End processes by name",
  execute: (args, session: ShellSession) => {
    const signal = args.find((a) => /^-(\d+|[A-Z]+)$/.test(a));
    const found = matching(session, args.filter((a) => a !== signal));
    if (!found) return [err("pkill: no matching criteria specified\nTry `pkill --help' for more information.")];
    session.status = Number(found.length === 0);
    return found.flatMap((p) => {
      const problem = send(session, p, signalName(signal?.slice(1) ?? "TERM") ?? "TERM");
      return problem ? [err(`pkill: killing pid ${p.pid} failed: ${problem}`)] : [];
    });
  },
};
