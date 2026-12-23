/** Looking at processes and ending them. */
import { Command, TerminalLine } from "@/types/types";
import type { Process } from "@/lib/machine";
import { Exit, ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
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

export const top: Command = {
  name: "top",
  description: "Show what uses the processor and the memory",
  execute: (_args, session: ShellSession) => {
    const all = table(session, "top");
    const used = all.reduce((n, p) => n + p.memory, 0) / 1024 + 1180;
    const mib = (n: number) => n.toFixed(1).padStart(8);
    return lines([
      `top - ${clock(new Date())} ${upFor(session)},  1 user,  load average: 0.15, 0.25, 0.18`,
      `Tasks: ${String(all.length).padStart(3)} total,   1 running, ${String(all.length - 1).padStart(3)} sleeping,   0 stopped,   0 zombie`,
      "%Cpu(s):  2.3 us,  1.2 sy,  0.0 ni, 96.5 id,  0.0 wa,  0.0 hi,  0.0 si,  0.0 st",
      `MiB Mem : ${mib(8000)} total, ${mib(8000 - used - 536)} free, ${mib(used)} used, ${mib(536)} buff/cache`,
      `MiB Swap: ${mib(2048)} total, ${mib(2048)} free, ${mib(0)} used. ${mib(8000 - used)} avail Mem`,
      "",
      "    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND",
      ...all.map((p) => `${String(p.pid).padStart(7)} ${p.user.padEnd(8)}  20   0 ${String(p.memory * 3).padStart(7)} ${String(p.memory).padStart(6)} ${String(Math.floor(p.memory / 2)).padStart(6)} ${p.command === "top" ? "R" : "S"} ${(p.command === "top" ? "0.3" : "0.0").padStart(5)} ${((p.memory / MEMORY) * 100).toFixed(1).padStart(5)}   0:00.00 ${shortName(p.command)}`),
    ]);
  },
};

const SIGNALS = ["", "HUP", "INT", "QUIT", "ILL", "TRAP", "ABRT", "BUS", "FPE", "KILL", "USR1", "SEGV", "USR2", "PIPE", "ALRM", "TERM"];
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
