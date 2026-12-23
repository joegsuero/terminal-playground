/** /proc, /dev and the programs of a computer: files that show how it is now. */
import { DEVICES } from "./devices";
import { COMMAND_LINE, CORES, DISKS, KERNEL, memoryUse, MODEL, MOUNTS, SWAP } from "./hardware";
import type { Machine, Process } from "./machine";
import { FileSystemItem, LiveFiles, newDirectory, newFile, newLink, programFile } from "./vfs";

/** When the programs were installed: they are older than anything of the user's. */
const INSTALLED = new Date("2025-04-22T13:08:00.000Z");

/** Programs only an administrator needs. */
const ADMIN = new Set("addgroup adduser agetty apachectl chgpasswd chpasswd chroot cron delgroup deluser fdisk fsck groupadd groupdel groupmod ifconfig init invoke-rc.d iptables ldconfig losetup lsmod mkfs modprobe netplan nginx nologin poweroff reboot route rsyslogd service shutdown sshd swapon sysctl update-rc.d useradd userdel usermod vipw visudo".split(" "));
const GAMES = new Set(["cowsay", "cowthink", "figlet", "fortune", "lolcat", "sl"]);
export const directoryOf = (program: string) => (ADMIN.has(program) ? "/usr/sbin" : GAMES.has(program) ? "/usr/games" : "/usr/bin");

const SIZES: Record<string, number> = { bash: 1_446_024, sh: 129_784, ls: 142_312, cat: 39_384, vim: 3_938_488, vi: 3_938_488, nginx: 1_330_808, sshd: 921_416, git: 4_066_416, docker: 41_832_608, awk: 743_120, grep: 187_088, curl: 334_736, ssh: 846_888, sudo: 277_936, su: 55_680 };
/** Programs that run as their owner, whoever starts them. */
const SETUID = new Set(["sudo", "su", "passwd", "mount", "umount", "newgrp", "chsh", "chfn", "gpasswd"]);

const programItem = (name: string): FileSystemItem => {
  let n = 11;
  for (const c of name) n = (n * 31 + c.charCodeAt(0)) % 9973;
  return { ...newFile(name, programFile(name), "root", SETUID.has(name) ? "-rwsr-xr-x" : "-rwxr-xr-x"), size: SIZES[name] ?? 14_600 + n * 24, modified: INSTALLED };
};

const own = (item: FileSystemItem, name: string, modified: Date): FileSystemItem => ({ ...item, name, modified });

/** The short name of a process: what `ps` shows without its arguments. */
export const shortName = (command: string) => command.replace(/^\[|\]$/g, "").replace(/^-/, "").split(/[\s:]/)[0].split("/").pop()!;

const pad = (n: number) => `${String(n).padStart(8)} kB`;

const processor = (n: number) => `processor	: ${n}
vendor_id	: GenuineIntel
cpu family	: 6
model		: 79
model name	: ${MODEL}
stepping	: 0
cpu MHz		: 2200.000
cache size	: 56320 KB
physical id	: 0
siblings	: ${CORES}
core id		: ${n}
cpu cores	: ${CORES}
flags		: fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush mmx fxsr sse sse2 ss ht syscall nx rdtscp lm constant_tsc pni ssse3 fma cx16 sse4_1 sse4_2 movbe popcnt aes xsave avx avx2
bogomips	: 4400.00

`;

export interface LiveOptions {
  machine: Machine;
  hostname: () => string;
  /** Names of the programs that are installed. Without it, /usr/bin is only what is in it. */
  programs?: () => string[];
  /** Other files that come with the programs: path -> content. */
  files?: () => Record<string, string>;
  /** A number for a user or a group. */
  idOf: (name: string, group?: boolean) => number;
}

export class SystemFiles implements LiveFiles {
  constructor(private readonly o: LiveOptions) {}

  /** The files of /proc that are not about one process. */
  private readonly kernel: Record<string, () => string> = {
    cmdline: () => `${COMMAND_LINE}\n`,
    cpuinfo: () => Array.from({ length: CORES }, (_, i) => processor(i)).join(""),
    filesystems: () => "nodev\tsysfs\nnodev\ttmpfs\nnodev\tproc\nnodev\tdevtmpfs\nnodev\toverlay\n\text4\n",
    loadavg: () => `0.15 0.25 0.18 1/${this.o.machine.list().length + 1} ${this.o.machine.list().reduce((n, p) => Math.max(n, p.pid), 0)}\n`,
    meminfo: () => {
      const m = memoryUse(this.o.machine);
      return [["MemTotal", m.total], ["MemFree", m.free], ["MemAvailable", m.available], ["Buffers", m.buffers], ["Cached", m.cache - 31_104], ["SwapCached", 0], ["Active", 812_440], ["Inactive", 604_112], ["Shmem", m.shared], ["Slab", 98_304], ["SReclaimable", 31_104], ["SwapTotal", SWAP], ["SwapFree", SWAP], ["Dirty", 120]].map(([k, v]) => `${`${k}:`.padEnd(15)} ${pad(v as number)}\n`).join("");
    },
    partitions: () => {
      const parts = DISKS.filter((d) => d.uuid);
      const row = (minor: number, size: number, name: string) => `   8 ${String(minor).padStart(8)} ${String(size).padStart(10)} ${name}\n`;
      return `major minor  #blocks  name\n\n${row(0, parts.reduce((n, d) => n + d.size, 0), "sda")}${parts.map((d, i) => row(i + 1, d.size, d.device.replace("/dev/", ""))).join("")}`;
    },
    stat: () => {
      const idle = Math.floor((Date.now() - this.o.machine.booted) / 10);
      const row = (name: string, n: number) => `${name} ${Math.floor(idle * 0.012 * n)} 0 ${Math.floor(idle * 0.008 * n)} ${Math.floor(idle * 0.97 * n)} 120 0 40 0 0 0\n`;
      return row("cpu ", CORES) + Array.from({ length: CORES }, (_, i) => row(`cpu${i}`, 1)).join("") + `btime ${Math.floor(this.o.machine.booted / 1000)}\nprocesses ${this.o.machine.list().length + 1200}\nprocs_running 1\nprocs_blocked 0\n`;
    },
    swaps: () => `Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n/swap.img                               file\t\t${SWAP}\t\t0\t\t-2\n`,
    uptime: () => {
      const seconds = (Date.now() - this.o.machine.booted) / 1000;
      return `${seconds.toFixed(2)} ${(seconds * CORES * 0.97).toFixed(2)}\n`;
    },
    version: () => `Linux version ${KERNEL.release} (buildd@lcy02-amd64-080) (gcc (Ubuntu 11.4.0-1ubuntu1~22.04) 11.4.0, GNU ld (GNU Binutils for Ubuntu) 2.38) ${KERNEL.version}\n`,
    "net/dev": () => "Inter-|   Receive                                                |  Transmit\n face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n    lo:  184320    1204    0    0    0     0          0         0   184320    1204    0    0    0     0       0          0\n  eth0: 98213404   71022    0    0    0     0          0         0  4402118   30110    0    0    0     0       0          0\n",
    "sys/fs/file-max": () => "9223372036854775807\n",
    "sys/kernel/hostname": () => `${this.o.hostname()}\n`,
    "sys/kernel/osrelease": () => `${KERNEL.release}\n`,
    "sys/kernel/ostype": () => "Linux\n",
    "sys/kernel/pid_max": () => "4194304\n",
    "sys/kernel/random/uuid": () => `${crypto.randomUUID()}\n`,
    "sys/net/ipv4/ip_forward": () => "0\n",
    "sys/vm/swappiness": () => "60\n",
    "sys/vm/overcommit_memory": () => "0\n",
  };

  private process(pid: string): Process | undefined {
    const { machine } = this.o;
    return machine.asking && String(machine.asking.pid) === pid ? machine.asking : machine.get(Number(pid));
  }

  /** The files of /proc/PID. */
  private about(p: Process): Record<string, FileSystemItem> {
    const { idOf } = this.o;
    const [uid, gid] = [idOf(p.user), idOf(p.user, true)];
    const kernel = p.memory === 0;
    const name = shortName(p.command).slice(0, 15);
    const state = p.stopped ? "T (stopped)" : this.o.machine.asking === p ? "R (running)" : "S (sleeping)";
    const status = [`Name:\t${name}`, "Umask:\t0022", `State:\t${state}`, `Tgid:\t${p.pid}`, "Ngid:\t0", `Pid:\t${p.pid}`, `PPid:\t${p.ppid}`, "TracerPid:\t0", `Uid:\t${Array(4).fill(uid).join("\t")}`, `Gid:\t${Array(4).fill(gid).join("\t")}`, "FDSize:\t256", ...(kernel ? [] : [`VmPeak:\t${pad(p.memory * 3 + 512)}`, `VmSize:\t${pad(p.memory * 3)}`, `VmRSS:\t${pad(p.memory)}`, `VmSwap:\t${pad(0)}`]), "Threads:\t1", "Cpus_allowed_list:\t0-3", ""].join("\n");
    const words = kernel ? "" : p.command.replace(/^(\S+: .*)$/, "$1").split(/ +/).join("\0") + "\0";
    const text = (content: string, mode = "-r--r--r--") => newFile("", content, p.user, mode);
    const link = (target: string) => ({ ...newLink("", target, p.user), size: 0 });
    return {
      cmdline: text(words),
      comm: text(`${name}\n`, "-rw-r--r--"),
      cwd: link(p.cwd?.() ?? "/"),
      environ: text(Object.entries(p.env?.() ?? {}).map(([k, v]) => `${k}=${v}\0`).join(""), "-r--------"),
      exe: link(p.command.startsWith("/") ? p.command.split(" ")[0] : `${directoryOf(name)}/${name}`),
      fd: newDirectory("", "dr-x------", p.user),
      mounts: text(this.mounts()),
      stat: text(`${p.pid} (${name}) ${state[0]} ${p.ppid} ${p.pid} ${p.pid} ${p.tty === "?" ? 0 : 34_816} -1 4194304 ${p.memory} 0 0 0 1 0 0 0 20 0 1 0 ${Math.max(0, Math.floor((p.started - this.o.machine.booted) / 10))} ${p.memory * 3072} ${Math.floor(p.memory / 4)}\n`),
      status: text(status),
    };
  }

  private mounts(): string {
    const more = [["tmpfs", "/run", "tmpfs", "rw,nosuid,nodev,size=838860k,mode=755"], ["tmpfs", "/dev/shm", "tmpfs", "rw,nosuid,nodev"]];
    return [...MOUNTS, ...more].map((m) => `${m.join(" ")} 0 0\n`).join("");
  }

  private terminals(): string[] {
    return [...new Set(this.o.machine.list().map((p) => p.tty))].filter((t) => t.startsWith("pts/")).map((t) => t.slice(4));
  }

  private terminal(n: string): FileSystemItem {
    const owner = this.o.machine.list().find((p) => p.tty === `pts/${n}`)?.user ?? "root";
    return { ...newFile(n, "", owner, "crw--w----", "tty"), device: `pts/${n}` };
  }

  /** Everything directly in a directory of /proc or /dev. Undefined when it is not one. */
  private inside(abs: string): FileSystemItem[] | undefined {
    const { machine } = this.o;
    const booted = new Date(machine.booted);
    const now = new Date();
    if (abs === "/dev") {
      return [
        ...Object.entries(DEVICES).map(([name, d]) => own({ ...newFile(name, "", "root", d.mode, d.group ?? "root"), device: name }, name, booted)),
        own(newLink("", "/proc/self/fd", "root"), "fd", booted),
        ...["stdin", "stdout", "stderr"].map((name, i) => own(newLink("", `/proc/self/fd/${i}`, "root"), name, booted)),
        own(newDirectory("", "drwxr-xr-x", "root"), "pts", booted),
        own(newDirectory("", "drwxrwxrwt", "root"), "shm", booted),
      ];
    }
    if (abs === "/dev/pts") return this.terminals().map((n) => this.terminal(n));
    if (abs === "/dev/shm") return [];
    if (abs !== "/proc" && !abs.startsWith("/proc/")) return undefined;
    const rest = abs.slice("/proc/".length);
    if (rest === "") {
      const names = [...new Set(Object.keys(this.kernel).map((k) => k.split("/")[0]))];
      return [
        ...(machine.asking && !machine.get(machine.asking.pid) ? [...machine.list(), machine.asking] : machine.list()).map((p) => own(newDirectory("", "dr-xr-xr-x", p.user), String(p.pid), new Date(p.started))),
        ...names.map((name) => this.kernelItem(name, now)),
        own(newLink("", "self/mounts", "root"), "mounts", now),
        own(newLink("", String(machine.asking?.pid ?? machine.list().at(-1)?.pid ?? 1), "root"), "self", now),
      ];
    }
    const [first, second, extra] = rest.split("/");
    if (/^\d+$/.test(first)) {
      const p = this.process(first);
      if (!p || extra !== undefined) return undefined;
      if (second === undefined) return Object.entries(this.about(p)).map(([name, item]) => own(item, name, now));
      if (second !== "fd") return undefined;
      return [0, 1, 2].map((n) => own(newLink("", p.tty === "?" ? "/dev/null" : `/dev/${p.tty}`, p.user), String(n), now));
    }
    const under = Object.keys(this.kernel).filter((k) => k.startsWith(`${rest}/`)).map((k) => k.slice(rest.length + 1).split("/")[0]);
    return under.length === 0 ? undefined : [...new Set(under)].map((name) => this.kernelItem(`${rest}/${name}`, now));
  }

  private kernelItem(path: string, modified: Date): FileSystemItem {
    const name = path.split("/").pop()!;
    const read = this.kernel[path];
    // The size of these files is always 0: what they say is made when they are read.
    return own(read ? { ...newFile("", read(), "root", path.startsWith("sys/") ? "-rw-r--r--" : "-r--r--r--"), size: 0 } : newDirectory("", "dr-xr-xr-x", "root"), name, modified);
  }

  /** What `installed` found last, and for which programs. */
  private known?: { names: string; items: Map<string, FileSystemItem> };

  /** Every program, and the files that come with them, by path. */
  private installed(): Map<string, FileSystemItem> {
    const programs = this.o.programs?.() ?? [];
    const names = programs.join(" ");
    if (this.known?.names === names) return this.known.items;
    const items = new Map(programs.map((name) => [`${directoryOf(name)}/${name}`, programItem(name)]));
    for (const [path, content] of Object.entries(this.o.files?.() ?? {})) items.set(path, own(newFile("", content, "root"), path.slice(path.lastIndexOf("/") + 1), INSTALLED));
    this.known = { names, items };
    return items;
  }

  getItem(abs: string): FileSystemItem | null {
    const slash = abs.lastIndexOf("/");
    const [dir, name] = [abs.slice(0, slash) || "/", abs.slice(slash + 1)];
    if (dir === "/") return null;
    if (abs.startsWith("/proc/") || abs.startsWith("/dev/")) {
      const item = this.inside(dir)?.find((i) => i.name === name);
      return item ? (item.type === "file" && abs.startsWith("/proc/") ? { ...item, size: 0 } : item) : null;
    }
    if (dir.startsWith("/usr/") && this.o.programs) return this.installed().get(abs) ?? null;
    return null;
  }

  list(abs: string): FileSystemItem[] {
    if (abs.startsWith("/usr/") && this.o.programs) return [...this.installed()].filter(([path]) => path.slice(0, path.lastIndexOf("/")) === abs).map(([, item]) => item);
    return (this.inside(abs) ?? []).map((i) => (i.type === "file" && abs.startsWith("/proc") ? { ...i, size: 0 } : i));
  }

  isFixed(abs: string): boolean {
    return /^\/(proc|dev\/pts)(\/|$)/.test(abs) || (abs.startsWith("/dev/") && this.getItem(abs) !== null);
  }
}
