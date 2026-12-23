/**
 * A shell, or one command, inside a container. It is a ShellSession on the
 * container's own files and processes, with only the programs its image has.
 */
import { generic, programs } from "@/commands/docker/programs";
import { busybox } from "@/commands/docker/busybox";
import { installHint, OPTIONAL } from "@/commands/docker/packages";
import type { Os } from "@/commands/docker/catalog";
import type { Command } from "@/types/types";
import type { Machine } from "./machine";
import type { User } from "./access";
import { ShellSession } from "./ShellSession";
import { BINARY, VirtualFileSystem } from "./vfs";
import type { Host, ParsedUrl, WebResult } from "./web";

/** What a container can reach over its networks. */
export interface ContainerNetwork {
  lookup(host: string): Host | null;
  isOffline(): boolean;
  /** The session of the main process of a container that listens there. */
  reach(host: string, port: number): ContainerSession | null;
  request(url: ParsedUrl, method: string, data?: string): WebResult;
}

export interface ContainerOptions {
  /** What runs: ["bash"], ["nginx", "-g", "daemon off;"]. */
  argv: string[];
  user: User;
  env: Record<string, string>;
  cwd: string;
  machine: Machine;
  os: Os;
  /** Ports of the image. */
  ports: number[];
  network: ContainerNetwork;
}

export class ContainerSession extends ShellSession {
  readonly os: Os;
  readonly ports: number[];
  /** Bytes of memory everything in the container may use together. */
  memoryLimit?: () => number | undefined;
  private readonly network: ContainerNetwork;

  constructor(vfs: VirtualFileSystem, o: ContainerOptions) {
    super(vfs, { user: o.user, env: { ...o.env }, cwd: o.cwd, machine: o.machine, command: o.argv.join(" ") });
    this.os = o.os;
    this.ports = o.ports;
    this.network = o.network;
    this.shellName = /(^|\/)bash$/.test(o.argv[0]) ? "bash" : "sh";
    // An image may bring its own prompt, as an environment variable.
    const plain = this.shellName === "bash" ? "\\u@\\h:\\w\\$ " : o.os === "alpine" ? "\\w \\$ " : "\\$ ";
    this.shellVars = { PS2: "> ", ...(o.env.PS1 === undefined && { PS1: `\\[\\e[1m\\]${plain}\\[\\e[0m\\]` }) };
    if (!/(^|\/)(ba|a)?sh$/.test(o.argv[0])) {
      // Only a shell sets these: `docker run alpine env` does not list them.
      delete this.envVars.PWD;
      delete this.envVars.OLDPWD;
    }
  }

  /** Where a program is, if the container has it. */
  findBinary(name: string): string | undefined {
    if (name.includes("/")) return this.vfs.stat(name)?.content?.startsWith(BINARY) ? name : undefined;
    const dirs = (this.envVars.PATH ?? "/usr/bin:/bin").split(":").filter(Boolean);
    return dirs.map((d) => `${d}/${name}`).find((p) => this.vfs.stat(p)?.content?.startsWith(BINARY));
  }

  findCommand(name: string): Command | undefined {
    const path = this.findBinary(name);
    const base = name.split("/").pop()!;
    if (path && this.vfs.stat(path)!.content!.startsWith(`${BINARY}service`)) return generic(base);
    // An image without a shell (FROM scratch) has none of the usual tools either.
    if (!path && !this.vfs.stat("/bin/sh")) return undefined;
    if (Object.hasOwn(programs, base)) return path ? programs[base] : undefined;
    if (name.includes("/") && !path) return undefined;
    if (OPTIONAL.has(base) && !path) return undefined;
    if (this.os === "alpine") {
      if (Object.hasOwn(busybox, base)) return busybox[base];
      if (/^(apt|dpkg|chage$|gpasswd$|users$|visudo$)/.test(base)) return undefined;
    }
    return super.findCommand(base);
  }

  get commandNames(): string[] {
    const here = (this.envVars.PATH ?? "").split(":").flatMap((d) => this.vfs.list(d).map((f) => f.name));
    return [...new Set([...super.commandNames.filter((n) => this.findCommand(n) || this.locate(n)), ...here])];
  }

  hintFor(name: string): string | undefined {
    if (name === "docker") return "(you are inside the container: type exit to go back to the host, where docker lives)";
    return installHint(name, this.os);
  }

  lookup(host: string): Host | null {
    return this.network.lookup(host);
  }

  get offline(): boolean {
    return this.network.isOffline();
  }

  reach(host: string, port: number): ContainerSession | null {
    return this.network.reach(host, port);
  }

  request(url: ParsedUrl, method = "GET", data?: string): WebResult {
    return this.network.request(url, method, data);
  }
}
