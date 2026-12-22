/** The processes of the simulated computer. Panes on one file system share it. */
import type { VirtualFileSystem } from "./vfs";

export interface Process {
  pid: number;
  ppid: number;
  user: string;
  /** "?" for a service. */
  tty: string;
  command: string;
  started: number;
  /** Resident memory in KiB. */
  memory: number;
  /** End it. Returns false if the process ignores the signal. */
  kill?: (signal: string) => boolean;
}

const BOOT = 83 * 60_000;

/** What runs on a small server that nobody is using. */
const services = (booted: number): Process[] =>
  (
    [
      [1, 0, "root", "/sbin/init", 13_584],
      [2, 0, "root", "[kthreadd]", 0],
      [412, 1, "root", "/lib/systemd/systemd-journald", 17_920],
      [688, 1, "root", "/usr/sbin/cron -f", 2_816],
      [812, 1, "root", "sshd: /usr/sbin/sshd -D", 9_216],
      [934, 1, "www-data", "nginx: worker process", 6_144],
    ] as const
  ).map(([pid, ppid, user, command, memory]) => ({ pid, ppid, user, tty: "?", command, memory, started: booted + pid * 10 }));

export class Machine {
  readonly booted = Date.now() - BOOT;
  private next = 1200;
  private terminals = 0;
  private table = new Map(services(this.booted).map((p) => [p.pid, p]));

  private static known = new WeakMap<VirtualFileSystem, Machine>();
  static of(vfs: VirtualFileSystem): Machine {
    const machine = Machine.known.get(vfs) ?? new Machine();
    Machine.known.set(vfs, machine);
    return machine;
  }

  newTerminal(): string {
    return `pts/${this.terminals++}`;
  }

  start(p: Omit<Process, "pid" | "started" | "memory"> & { memory?: number }): Process {
    const process = { memory: 2_048, ...p, pid: this.next++, started: Date.now() };
    this.table.set(process.pid, process);
    return process;
  }

  end(pid: number): void {
    this.table.delete(pid);
  }

  get(pid: number): Process | undefined {
    return this.table.get(pid);
  }

  list(): Process[] {
    return [...this.table.values()].sort((a, b) => a.pid - b.pid);
  }
}
