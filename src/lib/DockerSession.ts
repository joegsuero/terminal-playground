/**
 * The Docker environment: a shell on the computer Docker runs on, with the
 * simulated `docker` command added. After `docker run -it` or `docker exec -it`
 * it is attached to a shell inside the container until `exit`.
 */
import { DockerEngine } from "./DockerEngine";
import type { Attach } from "@/commands/docker/util";
import { docker } from "@/commands/docker/cli";
import { completeDocker } from "@/commands/docker/complete";
import { containerPrompt, runInContainer, SHELL_COMMANDS } from "@/commands/docker/containerShell";
import { stopContainer } from "@/commands/docker/containers";
import { HELP } from "@/commands/docker/system";
import { help as shellHelp } from "@/commands/linux/help";
import { lines, note } from "@/commands/linux/util";
import type { Command, TerminalLine } from "@/types/types";
import { ANSI } from "./ansi";
import { APP_DIR, DOCKER_HOSTNAME } from "./dockerHost";
import type { CompletionResult, ExecResult } from "./repl";
import { ShellSession } from "./ShellSession";
import { generateId } from "./terminalUtils";

const help: Command = {
  ...shellHelp,
  execute: (args, session) =>
    args.length > 0
      ? shellHelp.execute(args, session)
      : lines([HELP, "", "The shell commands work here too (ls, cat, nano, grep, pipes...): `man NAME` explains one."]),
};

export class DockerSession extends ShellSession {
  readonly engine: DockerEngine;
  private attached: (Attach & { cwd: string }) | null = null;

  constructor(engine: DockerEngine) {
    super(engine.host, { hostname: DOCKER_HOSTNAME, cwd: APP_DIR });
    this.engine = engine;
  }

  findCommand(name: string): Command | undefined {
    if (name === "docker") return docker;
    return name === "help" ? help : super.findCommand(name);
  }

  get commandNames(): string[] {
    return ["docker", ...super.commandNames];
  }

  // ---- Inside a container ---------------------------------------------------

  /** From now on, what is typed goes to a shell in the container. */
  attach(to: Attach): void {
    this.attached = { ...to, cwd: "/" };
  }

  private get container() {
    return this.attached ? this.engine.containers.find((c) => c.id === this.attached!.containerId) : undefined;
  }

  execute(input: string): ExecResult {
    const line = input.trim();
    if (!this.attached || !line) return super.execute(input);
    this.commandHistory.push(line);
    return this.executeInContainer(line);
  }

  private executeInContainer(line: string): ExecResult {
    const c = this.container;
    if (!c || c.status !== "running") {
      this.attached = null;
      return { lines: [note("(the container is no longer running — you are back on the host)")] };
    }
    if (line === "clear") return { lines: [], clear: true };
    const r = runInContainer(this.engine, c, line, this.attached!.cwd);
    this.attached!.cwd = r.cwd;
    if (r.exit) {
      if (this.attached!.stopOnExit) stopContainer(this.engine, c.id);
      this.attached = null;
      return { lines: [] };
    }
    const shown: TerminalLine[] = [];
    const add = (type: TerminalLine["type"], content: string) => shown.push({ id: generateId(), type, content, timestamp: new Date() });
    if (r.out) add("output", r.out);
    if (r.err) add("error", r.err);
    if (r.note) shown.push(note(r.note));
    return { lines: shown };
  }

  // ---- ReplSession surface --------------------------------------------------

  prompt(): string {
    const c = this.container;
    if (this.attached && c) return ANSI.bold + containerPrompt(this.engine, c, this.attached.cwd) + ANSI.reset;
    return super.prompt();
  }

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
    if (this.attached && c) return `inside ${c.name}`;
    const running = this.engine.containers.filter((x) => x.status === "running").length;
    return `${running}/${this.engine.containers.length} running`;
  }

  complete(before: string): CompletionResult {
    const word = before.match(/\S*$/)![0];
    // Only the command being typed matters: what follows the last | && ; or (.
    const words = before.slice(before.search(/[^|&;(]*$/), before.length - word.length).trim().split(/\s+/).filter(Boolean);
    if (words[0] === "sudo") words.shift();
    const options = this.attached ? (words.length === 0 ? SHELL_COMMANDS : []) : words[0] === "docker" ? completeDocker(this.engine, words.slice(1)) : null;
    if (!options) return super.complete(before);
    return { word, options: [...new Set(options)].filter((o) => o.startsWith(word)).sort() };
  }
}
