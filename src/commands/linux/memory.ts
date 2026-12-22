/** How much memory there is and who has it: free, vmstat. */
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { err, lines, parseFlags } from "./util";

/** Memory of the computer, in KiB. */
export const MEMORY = 8_192_000;
const SWAP = 2_097_152;
/** What the kernel has before any program. */
const KERNEL = 1180 * 1024;
const [BUFFERS, CACHE, SHARED] = [61_440, 487_424, 17_352];

export const memoryUse = (session: ShellSession) => {
  const used = KERNEL + session.machine.list().reduce((n, p) => n + p.memory, 0);
  return { total: MEMORY, used, free: MEMORY - used - BUFFERS - CACHE, shared: SHARED, buffers: BUFFERS, cache: CACHE, available: MEMORY - used - SHARED };
};

const UNITS: Record<string, number> = { b: 1, bytes: 1, k: 1024, kibi: 1024, kilo: 1000, m: 1024 ** 2, mebi: 1024 ** 2, mega: 1e6, g: 1024 ** 3, gibi: 1024 ** 3, giga: 1e9, tebi: 1024 ** 4, tera: 1e12 };

/** 1.2Gi, 536Mi: three characters of number at most. */
const human = (kib: number, si: boolean): string => {
  const step = si ? 1000 : 1024;
  let n = kib * 1024;
  let i = 0;
  while (n >= step) {
    n /= step;
    i++;
  }
  return `${i > 0 && n < 9.95 ? n.toFixed(1) : Math.floor(n)}${["B", "K", "M", "G", "T"][i]}${i > 0 && !si ? "i" : ""}`;
};

/** Print now and then again and again: what -s and vmstat do. */
const repeat = function* (print: () => void, seconds: number, times: number): Running<void> {
  for (let i = 0; i < times; i++) {
    if (i > 0) yield { wait: seconds * 1000 };
    print();
  }
};

export const free: Command = {
  name: "free",
  description: "Show how much memory is used and how much is left",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { bool: "bkmghwtlLv", value: "sc", long: [...Object.keys(UNITS).filter((u) => u.length > 1), "human", "si", "wide", "total", "line"], longValue: ["seconds", "count"] });
    if (f.unknown || f.lacks) {
      io.write([err(f.unknown ? `free: ${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\n\nUsage:\n free [options]\n\nFor more details see free(1).` : `free: option requires an argument -- '${f.lacks}'`)]);
      return 1;
    }
    const [seconds, count] = [f.get("s", "seconds"), f.get("c", "count")];
    for (const [value, what] of [[seconds, "seconds"], [count, "count"]]) if (value !== undefined && !(Number(value) > 0)) {
      io.write([err(`free: ${what} argument \`${value}' ${what === "seconds" ? "failed" : "is not a positive number"}`)]);
      return 1;
    }
    const unit = Object.keys(UNITS).find((u) => f.has(u));
    const show = (kib: number) => (f.has("h", "human") ? human(kib, f.has("si")) : String(Math.floor((kib * 1024) / (unit ? UNITS[unit] : 1024))));
    const wide = f.has("w", "wide");
    const print = () => {
      const m = memoryUse(session);
      if (f.has("L", "line")) return io.write(lines([[["SwapUse", 0], ["CachUse", m.buffers + m.cache], [" MemUse", m.used], ["MemFree", m.free]].map(([title, n]) => `${title} ${show(n as number).padStart(11)} `).join("")]));
      const row = (title: string, cells: number[]) => title.padEnd(9) + cells.map((n) => show(n).padStart(11)).join(" ");
      const titles = ["total", "used", "free", "shared", ...(wide ? ["buffers", "cache"] : ["buff/cache"]), "available"];
      io.write(lines([
        " ".repeat(9) + titles.map((t) => t.padStart(11)).join(" "),
        row("Mem:", [m.total, m.used, m.free, m.shared, ...(wide ? [m.buffers, m.cache] : [m.buffers + m.cache]), m.available]),
        row("Swap:", [SWAP, 0, SWAP]),
        ...(f.has("t", "total") ? [row("Total:", [m.total + SWAP, m.used, m.free + SWAP])] : []),
        ...(seconds !== undefined ? [""] : []),
      ]));
    };
    yield* repeat(print, Number(seconds ?? 1), count ? Number(count) : seconds ? Infinity : 1);
  },
};

export const vmstat: Command = {
  name: "vmstat",
  description: "Watch memory, disk and processor, line by line",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { bool: "awsnt", value: "S" });
    const [delay, count] = f.operands;
    const wrong = f.unknown ? `invalid option -- '${f.unknown}'` : [delay, count].some((n) => n !== undefined && !/^[1-9]\d*$/.test(n)) ? `failed to parse argument: '${[delay, count].find((n) => n !== undefined && !/^[1-9]\d*$/.test(n))}'` : null;
    if (wrong) {
      io.write([err(`vmstat: ${wrong}\n\nUsage:\n vmstat [options] [delay [count]]\n\nFor more details see vmstat(8).`)]);
      return 1;
    }
    const m = memoryUse(session);
    if (f.has("s")) {
      const rows: [number, string][] = [[m.total, "K total memory"], [m.used, "K used memory"], [m.free, "K free memory"], [m.buffers, "K buffer memory"], [m.cache, "K swap cache"], [SWAP, "K total swap"], [0, "K used swap"], [SWAP, "K free swap"], [Math.floor(session.machine.booted / 1000), "boot time"], [Math.max(...session.machine.list().map((p) => p.pid)), "forks"]];
      return void io.write(lines(rows.map(([n, what]) => `${String(n).padStart(13)} ${what}`)));
    }
    const unit = { k: 1000, K: 1024, m: 1e6, M: 1024 ** 2 }[f.get("S") ?? "K"] ?? 1024;
    const titles = ["procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu-------", " r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu"];
    let first = true;
    const around = (n: number) => Math.floor(n * (0.6 + Math.random() * 0.8));
    const print = () => {
      const now = memoryUse(session);
      const busy = session.machine.list().filter((p) => /^(yes|stress|while )/.test(p.command)).length;
      const user = Math.min(99, 1 + busy * 25);
      const cells = [[2, busy], [2, 0], [6, 0], ...[now.free, now.buffers, now.cache].map((n) => [6, Math.floor((n * 1024) / unit)]), [4, 0], [4, 0], [5, first ? around(40) : 0], [5, around(20)], [4, around(120)], [4, around(200)], [2, user], [2, 1], [2, 99 - user], [2, 0], [2, 0], [2, 0]];
      io.write(lines([...(first ? titles : []), cells.map(([width, n]) => String(n).padStart(width)).join(" ")]));
      first = false;
    };
    yield* repeat(print, Number(delay ?? 1), delay === undefined ? 1 : count === undefined ? Infinity : Number(count));
  },
};
