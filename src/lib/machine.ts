/** The processes of the simulated computer. Panes on one file system share it. */
import { Journal } from "./journal";
import type { VirtualFileSystem } from "./vfs";
import type { Server } from "./web";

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
  /** From -20, the first in line for the processor, to 19. */
  nice?: number;
  stopped?: boolean;
  /** Where it is, and the variables it has. */
  cwd?(): string;
  env?(): Record<string, string>;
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
  readonly booted: number;
  /** Port -> the program that listens on it. */
  readonly servers = new Map<number, Server>();
  /** Terminal ("pts/0") -> shows some text in it. */
  readonly terminals = new Map<string, (text: string) => void>();
  readonly journal: Journal;
  /** The program that is running right now. It is in the table only once it takes its time. */
  asking?: Process;
  private next: number;
  private opened = 0;
  private table: Map<number, Process>;

  /** @param container it starts with no processes, and the first one is number 1. */
  constructor(container = false, vfs?: VirtualFileSystem) {
    this.journal = new Journal(vfs);
    this.booted = Date.now() - (container ? 0 : BOOT);
    this.next = container ? 1 : 1200;
    this.table = new Map(container ? [] : services(this.booted).map((p) => [p.pid, p]));
  }

  private static known = new WeakMap<VirtualFileSystem, Machine>();
  static of(vfs: VirtualFileSystem): Machine {
    const machine = Machine.known.get(vfs) ?? new Machine(false, vfs);
    Machine.known.set(vfs, machine);
    return machine;
  }

  newTerminal(): string {
    return `pts/${this.opened++}`;
  }

  /** Say which program runs now, for those who ask about themselves (/proc/self). */
  ask(p: Omit<Process, "pid" | "started" | "memory">): void {
    this.asking = { memory: 3_200, ...p, pid: this.next, started: Date.now() };
  }

  start(p: Omit<Process, "pid" | "started" | "memory"> & { memory?: number }): Process {
    const process = { memory: 2_048, ...p, pid: this.next, started: Date.now() };
    this.table.set(process.pid, process);
    this.next += this.next === 1 ? 6 : 1;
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
