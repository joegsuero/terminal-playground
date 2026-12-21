/* eslint-disable @typescript-eslint/no-explicit-any */
export type TrainingMode = "linux" | "docker";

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
  command?: string;
  env?: string[];
  /** "SOURCE:TARGET" mounts, e.g. "my_volume:/data". */
  mounts?: string[];
  network?: string;
  links?: string[];
  exitCode?: number;
  /** `docker run --rm`: removed when it stops. */
  autoRemove?: boolean;
  startedAt?: string;
  finishedAt?: string;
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
  color?: 'dir' | 'exec' | 'link' | 'compressed' | 'note' | 'default';
}

export interface TerminalLine {
  id: string;
  type: "command" | "output" | "error";
  content: string;
  segments?: TerminalSegment[];
  timestamp: Date;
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
}

export interface Lesson {
  id: string;
  title: string;
  description: string;
  commands: string[];
  commandExplanations: string[];
  expectedOutputs?: string[];
}
