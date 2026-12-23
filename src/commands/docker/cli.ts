/** The `docker` command: finds the subcommand, runs it and prints what it answers. */
import { rawText } from "@/lib/process";
import type { ProcessIO, Running } from "@/lib/process";
import type { DockerSession } from "@/lib/DockerSession";
import type { Command } from "@/types/types";
import { commands, DockerError, DockerOutput } from ".";
import { COMPOSE_HELP } from "./compose";
import { HELP, usageFor, VERSION_LINE } from "./system";
import { err, note, out } from "@/commands/linux/util";

/** Subcommands whose own errors end with 125, to tell them from the container's status. */
const DAEMON_ERROR = new Set(["run", "create"]);

/** What `docker ARGS` answers without asking the daemon, or null. */
const helpText = (args: string[]): string | null => {
  const [sub, ...rest] = args;
  if (!sub || sub === "--help" || sub === "-h") return HELP;
  if (sub === "--version" || sub === "-v") return VERSION_LINE;
  // `docker run IMAGE CMD --help` passes --help to CMD, not to docker.
  if (sub === "compose") return rest.includes("--help") && !["exec", "run"].some((x) => rest.includes(x)) ? COMPOSE_HELP : null;
  if (rest[0] === "--help" || (rest.includes("--help") && !["exec", "run", "create"].includes(sub))) return usageFor(sub);
  return null;
};

export const docker: Command = {
  name: "docker",
  description: "Build images and run containers",
  ownHelp: true,
  execute: () => [],
  *run(args: string[], session: DockerSession, io: ProcessIO): Running<number | void> {
    const help = helpText(args);
    if (help) {
      io.write([out(help)]);
      return;
    }
    const [sub, ...rest] = args;
    const handler = Object.hasOwn(commands, sub) ? commands[sub] : undefined;
    if (!handler) {
      io.write([err(`docker: '${sub}' is not a docker command.\nSee 'docker --help'`)]);
      return 1;
    }
    let reply: DockerOutput;
    try {
      const answer = handler(rest, session.engine, { session, io });
      if (typeof answer === "object" && "next" in answer) return yield* answer;
      reply = typeof answer === "string" ? { out: answer } : answer;
    } catch (e) {
      if (!(e instanceof DockerError)) throw e;
      io.write([err(e.message)]);
      return DAEMON_ERROR.has(sub) ? 125 : 1;
    }
    if (reply.raw) io.write([rawText(reply.raw)]);
    if (reply.out) io.write([out(reply.out)]);
    if (reply.err) io.write([err(reply.err)]);
    if (reply.note) io.write([note(reply.note)]);
    return reply.code;
  },
};
