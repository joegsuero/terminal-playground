/** The processes of the simulated computer. Panes on one file system share it. */
import { Journal } from "./journal";
import type { Logins } from "./logins";
import type { Packages } from "./packages";
import type { Services } from "./services";
import type { VirtualFileSystem } from "./vfs";
import type { Server } from "./web";
import type { Command } from "@/types/types";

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
  /** The service it belongs to: "nginx.service". */
  unit?: string;
  /** Where it is, and the variables it has. */
  cwd?(): string;
  env?(): Record<string, string>;
  /** CPUs it keeps busy: 0.5 is half of one. */
  busy?: number;
  /** End it. Returns false if the process ignores the signal. */
  kill?: (signal: string) => boolean;
}

/** How long ago the computer started when its page opens, unless it was used more recently. */
const BOOT = 83 * 60_000;

/** What the kernel starts. The rest are services. */
const first = (booted: number): Process[] =>
  ([[1, 0, "/sbin/init", 13_584], [2, 0, "[kthreadd]", 0]] as const).map(([pid, ppid, command, memory]) => ({ pid, ppid, user: "root", tty: "?", command, memory, started: booted + pid * 10 }));

export class Machine {
  readonly booted: number;
  /** Port -> the program that listens on it. */
  readonly servers: Map<number, Server>;
  /** Terminal ("pts/0") -> shows some text in it. */
  readonly terminals = new Map<string, (text: string) => void>();
  readonly journal: Journal;
  /** Programs that did not come with the playground: the page that embeds a terminal brought them (src/embed/commands.ts). */
  readonly programs = new Map<string, Command>();
  /** What runs by itself. Containers have none. */
  services?: Services;
  packages?: Packages;
  /** Who is here. Nobody logs in to a container. */
  logins?: Logins;
  /** The program that is running right now. It is in the table only once it takes its time. */
  asking?: Process;
  private next: number;
  private opened = 0;
  private table: Map<number, Process>;

  /**
   * @param container it starts with no processes, and the first one is number 1.
   * @param servers the ports, when it shares them with another one (containers of a pod).
   */
  constructor(container = false, vfs?: VirtualFileSystem, servers = new Map<number, Server>()) {
    this.servers = servers;
    this.journal = new Journal(vfs);
    this.booted = container ? Date.now() : Math.min(Date.now() - 60_000, Math.max(Date.now() - BOOT, this.journal.last + 20_000));
    this.next = container ? 1 : 1200;
    this.table = new Map(container ? [] : first(this.booted).map((p) => [p.pid, p]));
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

  start(p: Omit<Process, "pid" | "started" | "memory"> & Partial<Pick<Process, "pid" | "started" | "memory">>): Process {
    const process = { memory: 2_048, pid: this.next, started: Date.now(), ...p };
    this.table.set(process.pid, process);
    if (process.pid === this.next) this.next += this.next === 1 ? 6 : 1;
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
