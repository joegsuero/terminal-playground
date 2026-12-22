/**
 * The Docker environment: a shell on the computer Docker runs on, with the
 * simulated `docker` command added. `docker run -it` and `docker exec -it`
 * open a ContainerSession in front of it until `exit`.
 */
import { DockerEngine } from "./DockerEngine";
import { docker } from "@/commands/docker/cli";
import { completeDocker } from "@/commands/docker/complete";
import { hostNetwork, hostPorts } from "@/commands/docker/net";
import { wake } from "@/commands/docker/runtime";
import { HELP } from "@/commands/docker/system";
import { help as shellHelp } from "@/commands/linux/help";
import { lines } from "@/commands/linux/util";
import type { Command } from "@/types/types";
import { ANSI } from "./ansi";
import type { ContainerSession } from "./ContainerSession";
import { APP_DIR, DOCKER_HOSTNAME } from "./dockerHost";
import type { CompletionResult } from "./repl";
import { ShellSession } from "./ShellSession";
import type { Host, ParsedUrl, WebResult } from "./web";

const help: Command = {
  ...shellHelp,
  execute: (args, session) =>
    args.length > 0
      ? shellHelp.execute(args, session)
      : lines([HELP, "", "The shell commands work here too (ls, cat, nano, grep, pipes...): `man NAME` explains one."]),
};

export class DockerSession extends ShellSession {
  readonly engine: DockerEngine;

  constructor(engine: DockerEngine) {
    super(engine.host, { hostname: DOCKER_HOSTNAME, cwd: APP_DIR });
    this.engine = engine;
    wake(engine);
  }

  findCommand(name: string): Command | undefined {
    if (name === "docker") return docker;
    return name === "help" ? help : super.findCommand(name);
  }

  hintFor(name: string): string | undefined {
    return name === "docker-compose" ? "(docker-compose is now a part of docker: use `docker compose`, with a space)" : super.hintFor(name);
  }

  get commandNames(): string[] {
    return ["docker", ...super.commandNames];
  }

  /** The container the user is in, if any. */
  private get container() {
    const { current } = this;
    if (current === this) return undefined;
    return this.engine.containers.find((c) => {
      const process = this.engine.processes.get(c.id);
      return process && (process.session === current || process.guests.has(current as ContainerSession));
    });
  }

  // ---- Network ----------------------------------------------------------------

  lookup(host: string): Host | null {
    return hostNetwork(this.engine).lookup(host);
  }

  request(url: ParsedUrl, method = "GET", data?: string): WebResult {
    return hostNetwork(this.engine).request(url, method, data);
  }

  openPorts() {
    return hostPorts(this.engine).map(({ port, local }) => ({ port, local, name: "docker-proxy" }));
  }

  // ---- ReplSession surface --------------------------------------------------

  welcome(): string {
    return (
      ANSI.bold + "Docker sandbox" + ANSI.reset +
      ANSI.dim + " — a simulated daemon. Pull, run and break containers freely." + ANSI.reset + "\r\n" +
      ANSI.dim + "Type " + ANSI.reset + ANSI.brightCyan + "docker --help" + ANSI.reset +
      ANSI.dim + " for commands · " + ANSI.reset + ANSI.brightCyan + "Ctrl+B %" + ANSI.reset +
      ANSI.dim + " splits the pane." + ANSI.reset +
      "\r\n\r\n"
    );
  }

  getStatus(): string {
    const c = this.container;
    if (c) return `inside ${c.name}`;
    const running = this.engine.containers.filter((x) => x.status === "running").length;
    return `${running}/${this.engine.containers.length} running`;
  }

  complete(before: string): CompletionResult {
    if (this.current !== this) return super.complete(before);
    const word = before.match(/\S*$/)![0];
    // Only the command being typed matters: what follows the last | && ; or (.
    const words = before.slice(before.search(/[^|&;(]*$/), before.length - word.length).trim().split(/\s+/).filter(Boolean);
    if (words[0] === "sudo") words.shift();
    const options = words[0] === "docker" ? completeDocker(this.engine, words.slice(1)) : null;
    if (!options) return super.complete(before);
    return { word, options: [...new Set(options)].filter((o) => o.startsWith(word)).sort() };
  }
}
