/** About this computer: its processor, disks, name and messages. */
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { MONTHS, strftime } from "@/lib/strftime";
import { STYLE } from "@/lib/screen/frame";
import type { Command, TerminalLine } from "@/types/types";
import { MEMORY } from "./memory";
import { badFlag, err, info, joinPath, lines, note, parseFlags, save } from "./util";
import { globRegex, hasGlob } from "@/lib/glob";
import { posixRegex } from "@/lib/regex";

export const KERNEL = { name: "Linux", release: "5.15.0-generic", version: "#72-Ubuntu SMP", machine: "x86_64", system: "GNU/Linux" };
export const CORES = 4;
const MODEL = "Intel(R) Xeon(R) CPU @ 2.20GHz";

const hint = (cmd: string) => `Try '${cmd} --help' for more information.`;
export const hostName = (session: ShellSession) => (session.getFile("/etc/hostname")?.content ?? session.envVars.HOSTNAME ?? "localhost").trim();

// ---- uname, arch, nproc, tty, sync, uuidgen -------------------------------------------------

const uname: Command = {
  name: "uname",
  description: "Print the name and version of the system",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "asnrvmpio", long: ["all", "kernel-name", "nodename", "kernel-release", "kernel-version", "machine", "processor", "hardware-platform", "operating-system"] });
    if (f.unknown) return [badFlag("uname", f.unknown)];
    if (f.operands.length > 0) return [err(`uname: extra operand ‘${f.operands[0]}’\n${hint("uname")}`)];
    const all = f.has("a", "all");
    const parts: [flags: string[], value: string][] = [
      [["s", "kernel-name"], KERNEL.name], [["n", "nodename"], hostName(session)], [["r", "kernel-release"], KERNEL.release], [["v", "kernel-version"], KERNEL.version],
      [["m", "machine"], KERNEL.machine], [["p", "processor"], KERNEL.machine], [["i", "hardware-platform"], KERNEL.machine], [["o", "operating-system"], KERNEL.system],
    ];
    return lines([(args.length === 0 ? parts.slice(0, 1) : parts.filter(([flags]) => all || f.has(...flags))).map(([, value]) => value).join(" ")]);
  },
};

const arch: Command = { name: "arch", description: "Print the kind of processor", execute: () => lines([KERNEL.machine]) };

const nproc: Command = {
  name: "nproc",
  description: "Print how many processors there are",
  execute: (args) => {
    const f = parseFlags(args, { bool: "", long: ["all"], longValue: ["ignore"] });
    if (f.unknown) return [badFlag("nproc", f.unknown)];
    const ignore = f.get("ignore") ?? "0";
    return /^\d+$/.test(ignore) ? lines([String(Math.max(1, CORES - Number(ignore)))]) : [err(`nproc: invalid number: ‘${ignore}’`)];
  },
};

const tty: Command = {
  name: "tty",
  description: "Print the name of this terminal",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    const terminal = io.in === null;
    if (!args.includes("-s")) io.write(lines([terminal ? `/dev/${session.process.tty}` : "not a tty"]));
    return Number(!terminal);
  },
};

const sync: Command = { name: "sync", description: "Write to disk what is waiting in memory", execute: () => [] };

const uuidgen: Command = {
  name: "uuidgen",
  description: "Make an identifier nobody else has",
  execute: (args) => {
    const f = parseFlags(args, { bool: "rt", long: ["random", "time"] });
    if (f.unknown) return [badFlag("uuidgen", f.unknown)];
    const digit = () => Math.floor(Math.random() * 16);
    return lines(["xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => (c === "x" ? digit() : (digit() & 3) | 8).toString(16))]);
  },
};

// ---- lscpu, lsblk, df, mount ------------------------------------------------------------------

const lscpu: Command = {
  name: "lscpu",
  description: "Describe the processor",
  execute: (args) => {
    const f = parseFlags(args, { bool: "Je", long: ["json", "extended"] });
    if (f.unknown) return [badFlag("lscpu", f.unknown)];
    if (f.has("e", "extended")) return lines(["CPU NODE SOCKET CORE L1d:L1i:L2:L3 ONLINE", ...Array.from({ length: CORES }, (_, i) => `  ${i}    0      0    ${i} ${i}:${i}:${i}:0          yes`)]);
    const facts: [string, string][] = [
      ["Architecture", KERNEL.machine], ["  CPU op-mode(s)", "32-bit, 64-bit"], ["  Address sizes", "46 bits physical, 48 bits virtual"], ["  Byte Order", "Little Endian"],
      ["CPU(s)", String(CORES)], ["  On-line CPU(s) list", `0-${CORES - 1}`], ["Vendor ID", "GenuineIntel"], ["  Model name", MODEL], ["    CPU family", "6"], ["    Model", "79"],
      ["    Thread(s) per core", "1"], ["    Core(s) per socket", String(CORES)], ["    Socket(s)", "1"], ["    BogoMIPS", "4400.00"],
      ["Virtualization features", ""], ["  Hypervisor vendor", "KVM"], ["  Virtualization type", "full"],
      ["Caches (sum of all)", ""], ["  L1d", "128 KiB (4 instances)"], ["  L1i", "128 KiB (4 instances)"], ["  L2", "1 MiB (4 instances)"], ["  L3", "55 MiB (1 instance)"],
      ["NUMA", ""], ["  NUMA node(s)", "1"], ["  NUMA node0 CPU(s)", `0-${CORES - 1}`],
    ];
    if (f.has("J", "json")) return lines(["{", '   "lscpu": [', facts.map(([k, v]) => `      {\n         "field": "${k.trim()}:",\n         "data": "${v}"\n      }`).join(","), "   ]", "}"]);
    return lines(facts.map(([k, v]) => `${k}:`.padEnd(26) + v));
  },
};

interface Disk {
  device: string;
  type: string;
  /** In blocks of 1 KiB. */
  size: number;
  used: number;
  at: string;
  options: string;
  uuid?: string;
}
const DISKS: Disk[] = [
  { device: "/dev/sda1", type: "ext4", size: 20_971_520, used: 8_912_896, at: "/", options: "rw,relatime,errors=remount-ro", uuid: "7c1f2a94-3b0e-4d6a-9f58-2ad6c1e07b33" },
  { device: "/dev/sda2", type: "ext4", size: 104_857_600, used: 47_185_920, at: "/home", options: "rw,relatime", uuid: "e2b8d1c7-90af-4e25-8c3b-5f7a64d2910e" },
  { device: "tmpfs", type: "tmpfs", size: 4_194_304, used: 0, at: "/tmp", options: "rw,nosuid,nodev,size=4194304k" },
];
const VIRTUAL = [["sysfs", "/sys", "sysfs", "rw,nosuid,nodev,noexec,relatime"], ["proc", "/proc", "proc", "rw,nosuid,nodev,noexec,relatime"], ["udev", "/dev", "devtmpfs", `rw,nosuid,relatime,size=${Math.floor(MEMORY / 2)}k,mode=755`], ["devpts", "/dev/pts", "devpts", "rw,nosuid,noexec,relatime,gid=5,mode=620,ptmxmode=000"]];

/** The disk a path is on: the one mounted nearest above it. */
const diskOf = (abs: string) => [...DISKS].sort((a, b) => b.at.length - a.at.length).find((d) => abs === d.at || abs.startsWith(d.at === "/" ? "/" : `${d.at}/`))!;

const df: Command = {
  name: "df",
  description: "Show how full the disks are",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "hHTiakPlm", value: "txB", long: ["human-readable", "si", "print-type", "inodes", "all", "total", "local"], longValue: ["type", "exclude-type", "block-size", "output"] });
    if (f.unknown) return [badFlag("df", f.unknown)];
    const problems: TerminalLine[] = [];
    let disks = DISKS;
    if (f.operands.length > 0) disks = f.operands.flatMap((path) => {
      if (session.pathExists(path)) return [diskOf(session.resolvePath(path))];
      problems.push(err(`df: ${path}: ${session.whyMissing(path)}`));
      return [];
    });
    const [only, not] = [f.all("t", "type"), f.all("x", "exclude-type")];
    disks = disks.filter((d) => (only.length === 0 || only.includes(d.type)) && !not.includes(d.type));
    if (disks.length === 0) return problems.length > 0 ? problems : [err("df: no file systems processed")];
    const inodes = f.has("i", "inodes");
    const step = f.has("H", "si") ? 1000 : 1024;
    const scaled = f.has("h", "human-readable", "H", "si");
    const show = (kib: number): string => {
      if (inodes && !scaled) return String(kib);
      if (!scaled) return String(f.has("m") || f.get("B", "block-size") === "M" ? Math.ceil(kib / 1024) : kib);
      let n = inodes ? kib : kib * 1024;
      let i = 0;
      while (n >= step) {
        n /= step;
        i++;
      }
      // Like the real one, always up: 8.5G used is never shown as less.
      return n === 0 ? "0" : `${i > 0 && n < 10 ? (Math.ceil(n * 10) / 10).toFixed(1) : Math.ceil(n)}${["", "K", "M", "G", "T"][i]}`;
    };
    const cells = (name: string, type: string, total: number, used: number, at: string) => {
      // Root keeps a twentieth of a disk for itself: it is neither used nor available.
      const left = type === "ext4" && !inodes ? Math.max(0, total - used - Math.floor(total / 20)) : total - used;
      return [name, type, show(total), show(used), show(left), `${used === 0 ? 0 : Math.ceil((used / (used + left)) * 100)}%`, at];
    };
    const amounts = (d: Disk) => (inodes ? [d.size / 16, Math.floor(d.used / 96)] : [d.size, d.used]);
    const rows = disks.map((d) => cells(d.device, d.type, amounts(d)[0], amounts(d)[1], d.at));
    if (f.has("total")) rows.push(cells("total", "-", disks.reduce((n, d) => n + amounts(d)[0], 0), disks.reduce((n, d) => n + amounts(d)[1], 0), "-"));
    const titles = ["Filesystem", "Type", inodes ? "Inodes" : scaled ? "Size" : f.has("m") ? "1M-blocks" : "1K-blocks", inodes ? "IUsed" : "Used", inodes ? "IFree" : scaled ? "Avail" : "Available", inodes ? "IUse%" : "Use%", "Mounted on"];
    const kept = titles.map((_, i) => i).filter((i) => i !== 1 || f.has("T", "print-type"));
    const all = [titles, ...rows];
    const widths = titles.map((_, i) => Math.max(...all.map((r) => r[i].length), i === 0 ? 14 : i > 1 && i < 5 ? 5 : 0));
    return [...problems, ...lines(all.map((r) => kept.map((i) => (i === 6 ? r[i] : i < 2 ? r[i].padEnd(widths[i]) : r[i].padStart(widths[i]))).join(" ")))];
  },
};

const lsblk: Command = {
  name: "lsblk",
  description: "List the disks and their partitions",
  execute: (args) => {
    const f = parseFlags(args, { bool: "fbdnlpaiJ", value: "o", long: ["fs", "bytes", "nodeps", "noheadings", "list", "paths"], longValue: ["output"] });
    if (f.unknown) return [err(`lsblk: ${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\n${hint("lsblk")}`)];
    const size = (kib: number) => (f.has("b", "bytes") ? String(kib * 1024) : `${Math.round(kib / 1024 ** 2)}G`);
    const parts = DISKS.filter((d) => d.uuid);
    const whole = parts.reduce((n, d) => n + d.size, 0);
    const row = (name: string, depth: string, values: Record<string, string>) => ({ NAME: depth + (f.has("p", "paths") ? `/dev/${name}` : name), RM: "0", RO: "0", FSTYPE: "", FSVER: "", LABEL: "", UUID: "", MOUNTPOINTS: "", MOUNTPOINT: values.MOUNTPOINTS ?? "", "FSUSE%": "", FSAVAIL: "", MODEL: "", ...values });
    const list = f.has("l", "list");
    const rows: Record<string, string>[] = [
      row("sda", "", { "MAJ:MIN": "8:0", SIZE: size(whole), TYPE: "disk", MODEL: "QEMU HARDDISK" }),
      ...(f.has("d", "nodeps") ? [] : parts.map((d, i) => row(d.device.replace("/dev/", ""), list ? "" : i === parts.length - 1 ? "└─" : "├─", { "MAJ:MIN": `8:${i + 1}`, SIZE: size(d.size), TYPE: "part", MOUNTPOINTS: d.at, FSTYPE: d.type, FSVER: "1.0", UUID: d.uuid!, FSAVAIL: `${((d.size - d.used - d.size / 20) / 1024 ** 2).toFixed(1)}G`, "FSUSE%": `${Math.round((d.used / d.size) * 100)}%` }))),
    ];
    const columns = f.get("o", "output")?.toUpperCase().split(",") ?? (f.has("f", "fs") ? ["NAME", "FSTYPE", "FSVER", "LABEL", "UUID", "FSAVAIL", "FSUSE%", "MOUNTPOINTS"] : ["NAME", "MAJ:MIN", "RM", "SIZE", "RO", "TYPE", "MOUNTPOINTS"]);
    const unknown = columns.find((c) => !(c in rows[0]));
    if (unknown) return [err(`lsblk: unknown column: ${unknown}`)];
    const right = new Set(["MAJ:MIN", "RM", "SIZE", "RO", "FSAVAIL", "FSUSE%"]);
    const width = (c: string) => Math.max(c.length, ...rows.map((r) => r[c].length));
    const line = (cells: string[]) => cells.map((cell, i) => (i === cells.length - 1 && !right.has(columns[i]) ? cell : right.has(columns[i]) && columns[i] !== "MAJ:MIN" ? cell.padStart(width(columns[i])) : cell.padEnd(width(columns[i])))).join(" ");
    return lines([...(f.has("n", "noheadings") ? [] : [line(columns)]), ...rows.map((r) => line(columns.map((c) => r[c])))]);
  },
};

const mount: Command = {
  name: "mount",
  description: "List what is mounted, and where",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "alrwv", value: "to", long: ["all", "bind"], longValue: ["types", "options"] });
    if (f.unknown) return [badFlag("mount", f.unknown)];
    if (f.operands.length === 0 && !f.has("a", "all")) {
      const wanted = f.get("t", "types")?.split(",");
      const rows = [...VIRTUAL, ...DISKS.map((d) => [d.device, d.at, d.type, d.options])];
      return lines(rows.filter((r) => !wanted || wanted.includes(r[2])).map(([device, at, type, options]) => `${device} on ${at} type ${type} (${options})`));
    }
    const at = f.operands[f.operands.length - 1] ?? "/";
    session.status = 32;
    if (session.user.uid !== 0) return [err(`mount: ${at}: must be superuser to use mount.\n       dmesg(1) may have more information after failed mount system call.`)];
    if (!session.pathExists(at)) return [err(`mount: ${at}: mount point does not exist.`)];
    return [err(`mount: ${at}: special device ${f.operands[0]} does not exist.`), note("The playground has no other disks to mount.")];
  },
};

const umount: Command = {
  name: "umount",
  description: "Take a disk out of the tree of files",
  execute: (args, session: ShellSession) => {
    const [at] = args.filter((a) => !a.startsWith("-"));
    if (at === undefined) return [err(`umount: bad usage\n${hint("umount")}`)];
    session.status = 32;
    const disk = DISKS.find((d) => d.at === session.resolvePath(at) || d.device === at);
    if (!disk) return [err(`umount: ${at}: ${session.pathExists(at) ? "not mounted." : "no mount point specified."}`)];
    return [err(session.user.uid !== 0 ? `umount: ${at}: must be superuser to unmount.` : `umount: ${at}: target is busy.`)];
  },
};

// ---- lsb_release, hostnamectl, dmesg --------------------------------------------------------------

const release = (session: ShellSession): Record<string, string> =>
  Object.fromEntries((session.getFile("/etc/os-release")?.content ?? "").split("\n").map((l) => l.match(/^(\w+)="?(.*?)"?$/)).filter((m) => m !== null).map((m) => [m![1], m![2]]));
const prettyName = (r: Record<string, string>) => r.PRETTY_NAME ?? [r.NAME ?? "Linux", r.VERSION].filter(Boolean).join(" ");

const lsbRelease: Command = {
  name: "lsb_release",
  description: "Say which distribution this is",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "aidrcsv", long: ["all", "id", "description", "release", "codename", "short", "version"] });
    if (f.unknown) return [err(`Usage: lsb_release [options]\n\nlsb_release: error: no such option: ${f.unknown.startsWith("--") ? f.unknown : `-${f.unknown}`}`)];
    const r = release(session);
    const facts: [string[], string, string][] = [
      [["i", "id"], "Distributor ID", r.NAME?.replace(/ (GNU\/)?Linux$/, "") ?? "Linux"], [["d", "description"], "Description", prettyName(r)],
      [["r", "release"], "Release", r.VERSION_ID ?? r.VERSION ?? "n/a"], [["c", "codename"], "Codename", r.VERSION_CODENAME ?? "n/a"],
    ];
    const shown = facts.filter(([flags]) => f.has("a", "all") || f.has(...flags));
    return [info("No LSB modules are available."), ...lines(shown.map(([, title, value]) => (f.has("s", "short") ? value : `${title}:\t${value}`)))];
  },
};

const hostnamectl: Command = {
  name: "hostnamectl",
  description: "Show or change the name of this computer",
  execute: (args, session: ShellSession) => {
    const [action = "status", name] = args.filter((a) => !a.startsWith("-"));
    if (action === "set-hostname" || (action === "hostname" && name !== undefined)) {
      if (name === undefined) return [err("Too few arguments.")];
      if (session.user.uid !== 0) return [err(`Could not set static hostname: Interactive authentication required.`)];
      if (!/^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,62}[a-zA-Z0-9])?$/.test(name)) return [err(`Could not set static hostname: Invalid static hostname '${name}'`)];
      const problem = save(session, "/etc/hostname", `${name}\n`);
      if (problem) return [err(`Could not set static hostname: ${problem}`)];
      session.envVars.HOSTNAME = name;
      return [];
    }
    if (action === "hostname") return lines([hostName(session)]);
    if (action !== "status") return [err(`Unknown command verb ${action}.`)];
    const facts: [string, string][] = [
      ["Static hostname", hostName(session)], ["Icon name", "computer-vm"], ["Chassis", "vm"], ["Machine ID", "4b1d6a0f2c9e47d58e3a7f105b62c8d4"], ["Boot ID", "9e27c4b8a1f04d63b5207ce8f31a9d46"], ["Virtualization", "kvm"],
      ["Operating System", prettyName(release(session))], ["Kernel", `${KERNEL.name} ${KERNEL.release}`], ["Architecture", "x86-64"],
    ];
    return lines(facts.map(([k, v]) => `${k.padStart(17)}: ${v}`));
  },
};

/** What the kernel says while it starts: seconds since then, level, text. */
const MESSAGES: [at: number, level: string, text: string][] = [
  [0, "notice", `Linux version ${KERNEL.release} (${KERNEL.version}) x86_64`], [0, "info", "Command line: BOOT_IMAGE=/boot/vmlinuz root=/dev/sda1 ro quiet"], [0, "info", "x86/fpu: Supporting XSAVE feature 0x001: 'x87 floating point registers'"],
  [0, "info", "Hypervisor detected: KVM"], [0.000012, "info", "tsc: Detected 2200.000 MHz processor"], [0.008724, "info", `Memory: ${MEMORY - 412_000}K/${MEMORY}K available`], [0.094113, "info", `smp: Brought up 1 node, ${CORES} CPUs`],
  [0.312870, "info", "PCI: Using configuration type 1 for base access"], [0.581206, "info", "NET: Registered PF_INET protocol family"], [0.902331, "warn", "ACPI: PCI Interrupt Link [LNKA] enabled at IRQ 10"],
  [1.204418, "notice", "scsi 0:0:0:0: Direct-Access     QEMU     QEMU HARDDISK    2.5+ PQ: 0 ANSI: 5"], [1.225904, "notice", "sd 0:0:0:0: [sda] 251658240 512-byte logical blocks: (129 GB/120 GiB)"], [1.231775, "info", " sda: sda1 sda2"],
  [1.398452, "info", "EXT4-fs (sda1): mounted filesystem with ordered data mode. Opts: (null)"], [1.812006, "info", "systemd[1]: Detected virtualization kvm."], [1.812944, "info", "systemd[1]: Detected architecture x86-64."],
  [2.640118, "info", "EXT4-fs (sda2): mounted filesystem with ordered data mode. Opts: (null)"], [3.007731, "info", "e1000: eth0 NIC Link is Up 1000 Mbps Full Duplex, Flow Control: RX"], [3.009412, "info", "IPv6: ADDRCONF(NETDEV_CHANGE): eth0: link becomes ready"],
  [4.118203, "warn", "kauditd_printk_skb: 22 callbacks suppressed"],
];

const dmesg: Command = {
  name: "dmesg",
  description: "Print the messages of the kernel",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "THtxekr", value: "l", long: ["ctime", "human", "notime", "decode"], longValue: ["level"] });
    if (f.unknown) return [err(`dmesg: ${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\n${hint("dmesg")}`)];
    if (session.user.uid !== 0) return [err("dmesg: read kernel buffer failed: Operation not permitted")];
    const levels = f.get("l", "level")?.split(",");
    const bad = levels?.find((l) => !["emerg", "alert", "crit", "err", "warn", "notice", "info", "debug"].includes(l));
    if (bad) return [err(`dmesg: unknown level '${bad}'`)];
    return lines(MESSAGES.filter(([, level]) => !levels || levels.includes(level)).map(([at, level, message]) => {
      const when = f.has("t", "notime") ? "" : f.has("T", "ctime", "H", "human", "e") ? `[${strftime("%a %b %e %H:%M:%S %Y", new Date(session.machine.booted + at * 1000))}] ` : `[${at.toFixed(6).padStart(12)}] `;
      return `${f.has("x", "decode") ? `kern  :${level.padEnd(6)}: ` : ""}${when}${message}`;
    }));
  },
};

// ---- cal ----------------------------------------------------------------------------------------------

const WEEK = 20;
const center = (words: string, width: number) => " ".repeat(Math.max(0, Math.floor((width - words.length) / 2))) + words;

/** A month as eight rows of the same width. `today` is marked when it is in it. */
const monthRows = (year: number, month: number, options: { monday: boolean; withYear: boolean; today: Date | null }): string[] => {
  const first = new Date(year, month, 1).getDay();
  const skip = options.monday ? (first + 6) % 7 : first;
  const days = new Date(year, month + 1, 0).getDate();
  const { today } = options;
  const cells = Array.from({ length: 42 }, (_, i) => {
    const day = i - skip + 1;
    if (day < 1 || day > days) return "  ";
    const text = String(day).padStart(2);
    return today && today.getFullYear() === year && today.getMonth() === month && today.getDate() === day ? `${STYLE.reverse}${text}${STYLE.reset}` : text;
  });
  return [
    center(`${MONTHS[month]}${options.withYear ? ` ${year}` : ""}`, WEEK).padEnd(WEEK),
    options.monday ? "Mo Tu We Th Fr Sa Su" : "Su Mo Tu We Th Fr Sa",
    ...Array.from({ length: 6 }, (_, r) => cells.slice(r * 7, r * 7 + 7).join(" ")),
  ];
};

const cal: Command = {
  name: "cal",
  description: "Show a calendar",
  execute: () => [],
  *run(args: string[], _session: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { bool: "13ymsj", value: "n", long: ["one", "three", "year", "monday", "sunday"], longValue: ["months"] });
    const fail = (message: string) => {
      io.write([err(`cal: ${message}`)]);
      return 1;
    };
    if (f.unknown) return fail(`${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\n${hint("cal")}`);
    if (f.has("j")) return fail("the playground does not number the days of the year");
    const now = new Date();
    // cal 2026, cal 3 2026, cal 14 3 2026, cal march 2026
    const words = f.operands;
    if (words.length > 3) return fail(`bad usage\n${hint("cal")}`);
    const yearText = words.length > 0 ? words[words.length - 1] : String(now.getFullYear());
    const monthText = words.length > 1 ? words[words.length - 2] : words.length === 1 && !/^\d+$/.test(yearText) ? yearText : undefined;
    const year = monthText === yearText ? now.getFullYear() : Number(yearText);
    if (!(year >= 1 && year <= 9999)) return fail(`illegal year value: use positive integer`);
    let month = now.getMonth();
    if (monthText !== undefined) {
      month = /^\d+$/.test(monthText) ? Number(monthText) - 1 : MONTHS.findIndex((m) => monthText.length >= 3 && m.toLowerCase().startsWith(monthText.toLowerCase()));
      if (month < 0 || month > 11) return fail(/^\d+$/.test(monthText) ? "illegal month value: use 1-12" : `unknown month name: ${monthText}`);
    }
    const today = !io.interpreter.isLive(io) ? null : words.length === 3 ? new Date(year, month, Number(words[0])) : now;
    const wholeYear = f.has("y", "year") || (words.length === 1 && monthText === undefined);
    const count = wholeYear ? 12 : f.has("3", "three") ? 3 : Number(f.get("n", "months") ?? 1);
    if (!(count >= 1 && count <= 120)) return fail("invalid month argument");
    const from = wholeYear ? 0 : f.has("3", "three") ? month - 1 : month;
    const gap = " ".repeat(wholeYear ? 3 : 2);
    const months = Array.from({ length: count }, (_, i) => new Date(year, from + i, 1)).map((d) => monthRows(d.getFullYear(), d.getMonth(), { monday: f.has("m", "monday"), withYear: !wholeYear, today }));
    const rows: string[] = wholeYear ? [center(String(year), WEEK * 3 + gap.length * 2), ""] : [];
    for (let i = 0; i < months.length; i += 3) {
      const line = months.slice(i, i + 3);
      if (i > 0) rows.push("");
      for (let r = 0; r < 8; r++) rows.push(line.map((m) => m[r]).join(gap));
    }
    while (rows[rows.length - 1].trim() === "") rows.pop();
    io.write(lines(rows));
  },
};

// ---- whereis, locate -----------------------------------------------------------------------------------

const whereis: Command = {
  name: "whereis",
  description: "Find the program of a command",
  execute: (args, session: ShellSession) => {
    const names = args.filter((a) => !a.startsWith("-"));
    if (names.length === 0) return [err(`whereis: not enough arguments\n${hint("whereis")}`)];
    return lines(names.map((n) => {
      const path = session.findCommand(n) ? `/usr/bin/${n}` : session.findProgram(n);
      return `${n}:${path ? ` ${path}` : ""}`;
    }));
  },
};

const locate: Command = {
  name: "locate",
  description: "Find files anywhere by part of their name",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "icbewqr0A", value: "ln", long: ["ignore-case", "count", "basename", "existing", "regex", "all"], longValue: ["limit", "regexp"] });
    if (f.unknown) return [badFlag("locate", f.unknown)];
    const patterns = [...f.operands, ...f.all("regexp")];
    if (patterns.length === 0) return [err("locate: no pattern to search for specified")];
    const flags = f.has("i", "ignore-case") ? "i" : "";
    const tests = patterns.map((p) => (f.has("r", "regexp", "regex") ? posixRegex(p, { extended: f.has("regex"), flags }) : hasGlob(p) ? globRegex(p, flags) : globRegex(`*${p}*`, flags)));
    const found: string[] = [];
    const visit = (dir: string) => {
      for (const item of [...session.getDirectory(dir)].sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const path = joinPath(dir, item.name);
        const subject = f.has("b", "basename") ? item.name : path;
        if (f.has("A", "all") ? tests.every((t) => t.test(subject)) : tests.some((t) => t.test(subject))) found.push(path);
        if (item.type === "directory") visit(path);
      }
    };
    visit("/");
    session.status = Number(found.length === 0);
    return lines(f.has("c", "count") ? [String(found.length)] : found.slice(0, Number(f.get("l", "n", "limit") ?? Infinity)));
  },
};
const updatedb: Command = {
  name: "updatedb",
  description: "Renew the list of files that locate uses",
  execute: (_args, session: ShellSession) => (session.user.uid === 0 ? [note("Here locate always looks at the files as they are now.")] : [err("updatedb: can not open a temporary file for `/var/lib/plocate/plocate.db'")]),
};

export const system: Record<string, Command> = { uname, arch, nproc, tty, sync, uuidgen, lscpu, df, lsblk, mount, umount, lsb_release: lsbRelease, hostnamectl, dmesg, cal, whereis, locate, updatedb };
