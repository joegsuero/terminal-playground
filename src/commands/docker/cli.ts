/** The `docker` command: finds the subcommand, runs it and prints what it answers. */
import { rawText } from "@/lib/process";
import type { ProcessIO, Running } from "@/lib/process";
import type { DockerSession } from "@/lib/DockerSession";
import type { Command } from "@/types/types";
import { commands, DockerError, DockerOutput, NOT_HERE } from ".";
import { COMPOSE_HELP } from "./compose";
import { checkContext } from "./context";
import { HELP, VERSION_LINE } from "./system";
import { GROUPS, usageFor } from "./usage";
import { fail, notSimulated, parseOptions } from "./util";
import { err, note, out } from "@/commands/linux/util";

/** Commands whose own errors end with 125, to tell them from the container's status. */
const DAEMON_ERROR = new Set(["run", "create"]);
/** Commands that take another command, which may have a --help of its own. */
const RUNNERS = new Set(["run", "exec", "create"]);

/** `docker container run -d nginx` -> "container run" and what comes after. */
const split = (args: string[]): { command: string; rest: string[] } => {
  const n = Object.hasOwn(GROUPS, args[0]) && args[1] && !args[1].startsWith("-") ? 2 : 1;
  return { command: args.slice(0, n).join(" "), rest: args.slice(n) };
};

/** What `docker ARGS` answers without asking the daemon, or null. */
const helpText = (args: string[]): string | null => {
  const [sub] = args;
  if (!sub) return HELP;
  if (sub === "compose") return args.includes("--help") && !["exec", "run"].some((x) => args.includes(x)) ? COMPOSE_HELP : null;
  const { command, rest } = split(args);
  const at = rest.indexOf("--help");
  if (at < 0 || (RUNNERS.has(command.split(" ").pop()!) && rest.slice(0, at).some((w) => !w.startsWith("-")))) return null;
  return usageFor(command);
};

/** Options before the subcommand: `docker -H tcp://server ps`. Returns the rest, or the text they ask for. */
const readGlobal = (args: string[]): string[] | string => {
  const o = parseOptions("", args, { bool: ["-D", "--debug", "-v", "--version", "-h", "--help", "--tls", "--tlsverify"], value: ["--config", "-c", "--context", "-H", "--host", "-l", "--log-level", "--tlscacert", "--tlscert", "--tlskey"], stopAtPositional: true });
  if (o.has("-v", "--version")) return VERSION_LINE;
  if (o.has("-h", "--help")) return HELP;
  const context = o.get("-c", "--context");
  if (context !== undefined) checkContext(context);
  const level = o.get("-l", "--log-level");
  if (level !== undefined && !["debug", "info", "warn", "error", "fatal"].includes(level)) fail(`Unable to parse logging level: ${level}`);
  const host = o.get("-H", "--host");
  if (host !== undefined && !/^unix:\/\/(\/var\/run\/docker\.sock)?$/.test(host)) fail(`Cannot connect to the Docker daemon at ${host}. Is the docker daemon running?`);
  return o.positional;
};

export const docker: Command = {
  name: "docker",
  description: "Build images and run containers",
  ownHelp: true,
  execute: () => [],
  *run(args: string[], session: DockerSession, io: ProcessIO): Running<number | void> {
    let reply: DockerOutput;
    let command = "";
    try {
      const given = args[0]?.startsWith("-") ? readGlobal(args) : args;
      const help = typeof given === "string" ? given : helpText(given);
      if (help) {
        io.write([out(help)]);
        return;
      }
      const [sub, ...rest] = given;
      command = split(given as string[]).command;
      if (NOT_HERE.has(sub)) notSimulated(`docker ${sub}`);
      const handler = Object.hasOwn(commands, sub) ? commands[sub] : fail(`docker: '${sub}' is not a docker command.\nSee 'docker --help'`);
      const answer = handler(rest, session.engine, { session, io });
      if (typeof answer === "object" && "next" in answer) return yield* answer;
      reply = typeof answer === "string" ? { out: answer } : answer;
    } catch (e) {
      if (!(e instanceof DockerError)) throw e;
      if (e.message) io.write([err(e.message)]);
      if (e.note) io.write([note(e.note)]);
      return e.code ?? (DAEMON_ERROR.has(command.split(" ").pop()!) ? 125 : 1);
    }
    if (reply.raw) io.write([rawText(reply.raw)]);
    if (reply.out) io.write([out(reply.out)]);
    if (reply.err) io.write([err(reply.err)]);
    if (reply.note) io.write([note(reply.note)]);
    return reply.code;
  },
};
