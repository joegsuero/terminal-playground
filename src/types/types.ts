/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Manual } from "@/commands/linux/manual";
import type { Changes } from "@/lib/fsChanges";
import type { ProcessIO, Running } from "@/lib/process";

export interface DockerContainer {
  id: string;
  name: string;
  /** Image reference as given to `docker run`, e.g. "nginx" or "node:16-alpine". */
  image: string;
  /** Id of the image it was created from, so `docker rmi` can tell it is in use. */
  imageId?: string;
  status: "running" | "stopped" | "created";
  /** "HOST:CONTAINER" port pairs, e.g. "8080:80". */
  ports: string[];
  /** ISO time for containers made by the current engine; older saves hold a label. */
  created: string;
  // Optional so containers saved by older versions still load.
  /** Entrypoint and command, as `docker ps` shows them. */
  command?: string;
  /** The same, in words. */
  argv?: string[];
  env?: string[];
  workdir?: string;
  user?: string;
  hostname?: string;
  /** `-t` and `-i`: it has a terminal, and its input stays open. */
  tty?: boolean;
  stdin?: boolean;
  /** "SOURCE:TARGET" or "SOURCE:TARGET:ro" mounts, e.g. "my_volume:/data". */
  mounts?: string[];
  /** What it changed in the files of its image. Kept up to date when saving. */
  changes?: Changes;
  /** What its main process printed. */
  logs?: LogEntry[];
  /** Older saves: the one network it was on. */
  network?: string;
  networks?: NetworkAttachment[];
  links?: string[];
  exitCode?: number;
  /** `docker run --rm`: removed when it stops. */
  autoRemove?: boolean;
  /** `--restart`: always, unless-stopped, on-failure[:N]. */
  restart?: string;
  /** It ended and waits to be started again. */
  restarting?: boolean;
  restarts?: number;
  labels?: Record<string, string>;
  startedAt?: string;
  finishedAt?: string;
  /** `docker pause`. It still counts as running. */
  paused?: boolean;
  /** It went over its memory limit. */
  oomKilled?: boolean;
  /** Limits and other settings, named as in the HostConfig of `docker inspect`. */
  host?: Record<string, unknown>;
  /** Ports it declares, published or not: "80/tcp". */
  exposed?: string[];
  /** Of the published ports ("8080:80") that are not 0.0.0.0 and TCP. */
  bindings?: Record<string, { ip?: string; udp?: boolean }>;
  /** Directories kept in memory, empty at each start. */
  tmpfs?: string[];
  /** `--health-cmd` and the like, over what the image says. */
  healthcheck?: HealthOptions;
  health?: HealthState;
  stopSignal?: string;
  stopTimeout?: number;
}

/** HEALTHCHECK, with its times in seconds. */
export interface HealthOptions {
  /** ["CMD", ...words], ["CMD-SHELL", line] or ["NONE"]. */
  test?: string[];
  interval?: number;
  timeout?: number;
  retries?: number;
  startPeriod?: number;
  startInterval?: number;
}

export interface HealthState {
  status: "starting" | "healthy" | "unhealthy";
  failing: number;
  log: { start: string; end: string; code: number; output: string }[];
}

/** A container on a network. */
export interface NetworkAttachment {
  name: string;
  /** Its address there, from when it starts. */
  ip?: string;
  /** They asked for this address (--ip): no other will do. */
  fixed?: boolean;
  /** Other names it answers to there. */
  aliases?: string[];
}

export interface LogEntry {
  /** Milliseconds since 1970. */
  at: number;
  text: string;
  /** From standard error. */
  err?: boolean;
  /** Not from the program: the playground says what is not real. */
  note?: boolean;
}

export interface DockerImage {
  /** "sha256:" + 64 hex (older saves: shorter). */
  id: string;
  repository: string;
  tag: string;
  size: string;
  /** Catalog image it behaves like (set by commit/tag/load); defaults to repository. */
  base?: string;
  /** ISO time or, in older saves, a label. */
  created: string;
}

export interface TerminalSegment {
  text: string;
  /** "note" renders dimmed: asides from the simulator, not program output. */
  color?: 'dir' | 'device' | 'exec' | 'link' | 'broken' | 'compressed' | 'note' | 'match' | 'file' | 'number' | 'separator' | 'default';
}

export interface TerminalLine {
  id: string;
  type: "command" | "output" | "error";
  content: string;
  segments?: TerminalSegment[];
  /** On an "error" line: goes to stderr but is not a failure (wget's progress). */
  info?: boolean;
  /** `content` is the exact text: no line break is added after it. */
  raw?: boolean;
  /** Screen only: the text did not end its line, so the next one continues it. */
  partial?: boolean;
  timestamp: Date;
}

/**
 * Output that keeps coming after the command starts (ping, tail -f). The line
 * editor calls `tick` on a timer until it returns `next: null`, or calls
 * `interrupt` when the user presses Ctrl+C.
 */
export interface CommandStream {
  /** Milliseconds until the first tick. */
  delay: number;
  /** The next chunk of output, and the ms until the next tick (null: finished). */
  tick: () => { lines: TerminalLine[]; next: number | null };
  /** Ctrl+C: the last lines to print (ping's statistics), if any. */
  interrupt: () => TerminalLine[];
}

export interface Command {
  name: string;
  description: string;
  execute: (
    args: string[],
    fs: any,
    commandHistory?: string[],
    stdin?: string
  ) => TerminalLine[];
  /**
   * The live version of the command, used when it runs alone and straight to
   * the screen (no pipe, no redirect, last on the line). Return null to fall
   * back to `execute`: bad arguments, or nothing to follow.
   */
  follow?: (args: string[], fs: any) => { lines: TerminalLine[]; stream: CommandStream | null } | null;
  /**
   * For commands that run other commands, ask questions or open an editor.
   * Used instead of `execute`. Returns the exit status (default: 1 if it wrote
   * an error, 0 otherwise).
   */
  run?: (args: string[], session: any, io: ProcessIO) => Running<number | void>;
  /** With these arguments it reads what the user types until Ctrl+D (`cat` alone). */
  readsKeyboard?: (args: string[]) => boolean;
  /** It answers each of those lines at once, as `cat` does. */
  byLine?: (args: string[]) => boolean;
  /** It answers --help itself. */
  ownHelp?: boolean;
  /** Its page for `man`, when it is not one of commands/linux/manual.ts. */
  manual?: Manual;
}

export interface Lesson {
  id: string;
  title: string;
  description: string;
  commands: string[];
  commandExplanations: string[];
  expectedOutputs?: string[];
}
