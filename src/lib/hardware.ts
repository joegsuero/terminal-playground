/** The computer itself: its kernel, processor, memory and disks. /proc and the commands that describe it read them here. */
import type { Machine } from "./machine";

export const KERNEL = { name: "Linux", release: "5.15.0-generic", version: "#72-Ubuntu SMP", machine: "x86_64", system: "GNU/Linux" };
/** What the kernel was started with. */
export const COMMAND_LINE = `BOOT_IMAGE=/boot/vmlinuz-${KERNEL.release} root=/dev/sda1 ro`;
export const CORES = 4;
export const MODEL = "Intel(R) Xeon(R) CPU @ 2.20GHz";

/** Memory of the computer, in KiB, like the rest of these. */
export const MEMORY = 8_192_000;
export const SWAP = 2_097_152;
/** What the kernel has before any program. */
const SYSTEM = 1180 * 1024;
const [BUFFERS, CACHE, SHARED] = [61_440, 487_424, 17_352];

export const memoryUse = (machine: Machine) => {
  const used = SYSTEM + machine.list().reduce((n, p) => n + p.memory, 0);
  return { total: MEMORY, used, free: MEMORY - used - BUFFERS - CACHE, shared: SHARED, buffers: BUFFERS, cache: CACHE, available: MEMORY - used - SHARED };
};

export interface Disk {
  device: string;
  type: string;
  /** In blocks of 1 KiB. */
  size: number;
  used: number;
  at: string;
  options: string;
  uuid?: string;
}
export const DISKS: Disk[] = [
  { device: "/dev/sda1", type: "ext4", size: 20_971_520, used: 8_912_896, at: "/", options: "rw,relatime,errors=remount-ro", uuid: "7c1f2a94-3b0e-4d6a-9f58-2ad6c1e07b33" },
  { device: "/dev/sda2", type: "ext4", size: 104_857_600, used: 47_185_920, at: "/home", options: "rw,relatime", uuid: "e2b8d1c7-90af-4e25-8c3b-5f7a64d2910e" },
  { device: "tmpfs", type: "tmpfs", size: 4_194_304, used: 0, at: "/tmp", options: "rw,nosuid,nodev,size=4194304k" },
];
/** What is mounted that is not on a disk: device, place, type and options. */
const VIRTUAL = [["sysfs", "/sys", "sysfs", "rw,nosuid,nodev,noexec,relatime"], ["proc", "/proc", "proc", "rw,nosuid,nodev,noexec,relatime"], ["udev", "/dev", "devtmpfs", `rw,nosuid,relatime,size=${Math.floor(MEMORY / 2)}k,mode=755`], ["devpts", "/dev/pts", "devpts", "rw,nosuid,noexec,relatime,gid=5,mode=620,ptmxmode=000"]];

/** Everything that is mounted: device, place, type and options. */
export const MOUNTS: string[][] = [...VIRTUAL, ...DISKS.map((d) => [d.device, d.at, d.type, d.options])];

/** What the kernel says while it starts: seconds since then, level, text. */
export const KERNEL_MESSAGES: [at: number, level: string, text: string][] = [
  [0, "notice", `Linux version ${KERNEL.release} (buildd@lcy02-amd64-080) ${KERNEL.version}`], [0, "info", `Command line: ${COMMAND_LINE}`], [0, "info", "x86/fpu: Supporting XSAVE feature 0x001: 'x87 floating point registers'"],
  [0, "info", "Hypervisor detected: KVM"], [0.000012, "info", "tsc: Detected 2200.000 MHz processor"], [0.008724, "info", `Memory: ${MEMORY - 412_000}K/${MEMORY}K available`], [0.094113, "info", `smp: Brought up 1 node, ${CORES} CPUs`],
  [0.312870, "info", "PCI: Using configuration type 1 for base access"], [0.581206, "info", "NET: Registered PF_INET protocol family"], [0.902331, "warn", "ACPI: PCI Interrupt Link [LNKA] enabled at IRQ 10"],
  [1.204418, "notice", "scsi 0:0:0:0: Direct-Access     QEMU     QEMU HARDDISK    2.5+ PQ: 0 ANSI: 5"], [1.225904, "notice", "sd 0:0:0:0: [sda] 251658240 512-byte logical blocks: (129 GB/120 GiB)"], [1.231775, "info", " sda: sda1 sda2"],
  [1.398452, "info", "EXT4-fs (sda1): mounted filesystem with ordered data mode. Opts: (null)"], [1.812006, "info", "systemd[1]: Detected virtualization kvm."], [1.812944, "info", "systemd[1]: Detected architecture x86-64."],
  [2.640118, "info", "EXT4-fs (sda2): mounted filesystem with ordered data mode. Opts: (null)"], [3.007731, "info", "e1000: eth0 NIC Link is Up 1000 Mbps Full Duplex, Flow Control: RX"], [3.009412, "info", "IPv6: ADDRCONF(NETDEV_CHANGE): eth0: link becomes ready"],
  [4.118203, "warn", "kauditd_printk_skb: 22 callbacks suppressed"],
];
