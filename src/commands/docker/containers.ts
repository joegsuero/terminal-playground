/**
 * Container commands: run, create, attach, start, stop, restart, kill, pause,
 * update, rm, logs, exec, commit, port, top, diff, cp and container prune.
 */
import type { PaneSize } from "@/lib/repl";
import type { DockerEngine } from "@/lib/DockerEngine";
import type { DockerContainer, DockerImage, LogEntry } from "@/types/types";
import { gunzip, packTar, unpackTar } from "@/lib/archive";
import { Interpreter } from "@/lib/interpreter";
import { Input, nowhere, rawText } from "@/lib/process";
import { err, info, note, out } from "@/commands/linux/util";
import { transfer } from "@/lib/mounts";
import { changeConfig } from "./imageConfig";
import { hostPid } from "./containerJson";
import { emitContainer } from "./events";
import { changesOf, detailsOf, filesOf, historyOf, imageFiles, layerOf } from "./files";
import { ensureImage, entriesOf, itemsIn, refuseScreen } from "./images";
import { isUp, sizesOf } from "./ps";
import { announceStart, cancelRestart, cannotStart, ContainerProcess, createProcess, forget, openSession, opensShell, signalName, signalNumber } from "./runtime";
import { labelsFrom, readEnv, readHealth, readHost, readLabels, readLimits, readMounts, readNetworks, readPorts, readSignal } from "./runOptions";
import { OutOfMemory } from "./serve";
import { USAGE } from "./usage";
import {
  assignAddresses,
  attachments,
  Client,
  DockerCommandFunction,
  DockerError,
  DockerOutput,
  fail,
  findContainer,
  formatSize,
  insidePort,
  newId,
  ParsedOptions,
  parseRef,
  pruneCommand,
  randomName,
  readOptions,
  requireArgs,
  requireContainer,
  stableId,
  table,
  takenOn,
  timeOption,
} from "./util";

export { containerJson, stats } from "./containerJson";
export { commandText, createdText, isUp, ps, stateOf, statusText } from "./ps";

const now = () => new Date().toISOString();

const quoteWord = (w: string) => (/[\s"'$;&|<>()*?]/.test(w) || w === "" ? `'${w}'` : w);

// ---- Starting and stopping ------------------------------------------------------

interface Failure {
  problem: string;
  code: number;
  note?: string;
}

const current = (engine: DockerEngine, c: DockerContainer) => engine.containers.find((o) => o.id === c.id)!;

/** What keeps a container from starting, before anything of it runs. */
const obstacle = (engine: DockerEngine, c: DockerContainer): string | null => {
  const device = (c.host?.Devices as { PathOnHost: string }[] | undefined)?.[0];
  if (device) return `error gathering device information while adding custom device "${device.PathOnHost}": no such file or directory`;
  if (c.host?.DeviceRequests) return 'could not select device driver "" with capabilities: [[gpu]]';
  for (const p of c.ports) {
    const [host] = p.split(":");
    const { ip = "0.0.0.0", udp = false } = c.bindings?.[p] ?? {};
    const clash = (o: DockerContainer) =>
      o.ports.some((q) => {
        const other = o.bindings?.[q] ?? {};
        return q.split(":")[0] === host && !!other.udp === udp && ([ip, other.ip ?? "0.0.0.0"].includes("0.0.0.0") || ip === other.ip);
      });
    if (engine.containers.some((o) => o.id !== c.id && o.status === "running" && clash(o))) {
      return `driver failed programming external connectivity on endpoint ${c.name} (${stableId(`${c.id}/${attachments(c)[0].name}`)}): Bind for ${ip}:${host} failed: port is already allocated`;
    }
  }
  if (attachments(c).some((a) => a.fixed && a.ip && takenOn(engine, a.name, c).has(a.ip))) return "Address already in use";
  return null;
};

/**
 * Create the main process of a container and mark it as running. The caller
 * takes the first step, so that whoever is watching sees it from the start.
 */
export const startContainer = (engine: DockerEngine, c: DockerContainer, options: { stdin?: Input | null; size?: PaneSize } = {}): ContainerProcess | Failure => {
  const reason = obstacle(engine, c);
  if (reason) return { problem: `Error response from daemon: ${reason}`, code: 125 };
  engine.update(c.id, { networks: assignAddresses(engine, c) });
  const process = createProcess(engine, current(engine, c), options);
  if ("reason" in process) {
    return {
      problem: `Error response from daemon: failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: ${process.reason}: unknown`,
      code: process.code,
      note: noShellNote(process.reason),
    };
  }
  engine.update(c.id, { status: "running", startedAt: now(), exitCode: undefined, oomKilled: undefined, paused: undefined });
  announceStart(engine, c.id);
  return process;
};

const noShellNote = (reason: string) => (/exec: "(\/bin\/)?bash"/.test(reason) ? "(alpine and busybox images have no bash: use sh instead)" : undefined);

/** Stop a container. Returns whether its program ended by itself when asked to. */
export const stopContainer = (engine: DockerEngine, id: string, signal = "TERM"): boolean => {
  cancelRestart(engine, id);
  const c = engine.containers.find((o) => o.id === id);
  const process = engine.processes.get(id);
  if (process && c) {
    emitContainer(engine, c, "kill", { signal: String(signalNumber(signal)) });
    process.thaw();
    const listened = process.stop(signal);
    if (!listened) emitContainer(engine, c, "kill", { signal: "9" });
    return listened;
  }
  // It was waiting for its next try, or an older save had it running.
  if (c?.status === "running") engine.update(id, { status: "stopped", exitCode: 137, finishedAt: now() });
  return true;
};

/** `docker stop`: with the signal of the image or the one it was created with. */
const stopNicely = (engine: DockerEngine, c: DockerContainer, signal?: string): boolean => {
  const listened = stopContainer(engine, c.id, signalName(signal ?? c.stopSignal ?? detailsOf(engine, c.imageId, c.image).config.stopSignal ?? "TERM") ?? "TERM");
  emitContainer(engine, c, "stop");
  return listened;
};

// ---- run / create -----------------------------------------------------------

const NOT_ENFORCED = "(this playground keeps these security settings, and inspect shows them, but it does not enforce them)";

const createFrom = (cmd: "run" | "create", args: string[], engine: DockerEngine, { session, io }: Client) => {
  const o = readOptions(cmd, args, true);
  requireArgs(cmd, o.positional, 1, `docker ${cmd} [OPTIONS] IMAGE [COMMAND] [ARG...]`);
  const [ref, ...command] = o.positional;
  const see = `\nSee 'docker ${cmd} --help'.`;
  const daemon = (text: string) => fail(`docker: Error response from daemon: ${text}`);
  const attached = o.all("-a", "--attach").map((a) => a.toLowerCase());
  const badStream = attached.find((a) => !["stdin", "stdout", "stderr"].includes(a));
  if (badStream) fail(`invalid argument "${badStream}" for "-a, --attach" flag: valid streams are STDIN, STDOUT and STDERR${see}`);
  if (attached.length > 0 && o.has("-d", "--detach")) fail("docker: conflicting options: cannot specify both --attach and --detach.");
  const restart = o.get("--restart");
  if (restart && !/^(no|always|unless-stopped|on-failure(:\d+)?)$/.test(restart)) fail(`docker: invalid restart policy '${restart}'.${see}`);
  if (restart && restart !== "no" && o.has("--rm")) fail(`docker: conflicting options: --restart and --rm.${see}`);
  const health = readHealth(cmd, o);
  const host = readHost(cmd, o);
  const stopTimeout = o.get("--stop-timeout");
  if (stopTimeout !== undefined && !/^-?\d+$/.test(stopTimeout)) fail(`invalid argument "${stopTimeout}" for "--stop-timeout" flag: strconv.ParseInt: parsing "${stopTimeout}": invalid syntax${see}`);
  const policy = o.get("--pull") ?? "missing";
  if (!["always", "missing", "never"].includes(policy)) fail(`docker: invalid pull option: '${policy}': must be one of "always", "missing" or "never".${see}`);
  const cidfile = o.get("--cidfile");
  if (cidfile && session.pathExists(cidfile)) fail(`docker: container ID file found, make sure the other container isn't running or delete ${cidfile}.${see}`);

  const pulled = ensureImage(engine, ref, { policy, platform: o.get("--platform") });
  if (pulled.out.length > 0 && !o.has("-q", "--quiet")) io.write([info(pulled.out.join("\n"))]);
  const image: DockerImage = pulled.image ?? fail(pulled.err ?? "");
  const { config } = detailsOf(engine, image.id, ref);

  const name = o.get("--name");
  if (name) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(name)) daemon(`Invalid container name (${name}), only [a-zA-Z0-9][a-zA-Z0-9_.-] are allowed.${see}`);
    const clash = engine.containers.find((c) => c.name === name);
    if (clash) daemon(`Conflict. The container name "/${name}" is already in use by container "${clash.id}". You have to remove (or rename) that container to be able to reuse that name.${see}`);
  }
  const networks = readNetworks(cmd, o, engine);
  const links = o.all("--link");
  for (const l of links) {
    const [ref, alias] = l.split(":");
    const target = findContainer(engine, ref) ?? daemon(`could not get container for ${ref}: No such container: ${ref}.`);
    if (target.status !== "running") daemon(`Cannot link to a non running container: /${target.name} AS /${name ?? "container"}/${alias ?? target.name}.`);
  }

  const entry = o.get("--entrypoint");
  // A command, or another entrypoint, replaces the image's own command.
  const argv = [...(entry === undefined ? config.entrypoint : entry === "" ? [] : [entry]), ...(command.length > 0 ? command : entry === undefined ? config.cmd : [])];
  if (argv.length === 0) daemon(`no command specified.${see}`);
  const c: DockerContainer = {
    id: newId(),
    name: name ?? randomName(engine),
    image: ref,
    imageId: image.id,
    status: "created",
    ...readPorts(cmd, o, config, engine),
    created: now(),
    command: argv.map(quoteWord).join(" "),
    argv,
    env: readEnv(o.all("-e", "--env"), o.all("--env-file"), session, cmd),
    ...readMounts(cmd, o, config.volumes, engine, session),
    networks,
    links,
    workdir: o.get("-w", "--workdir"),
    user: o.get("-u", "--user"),
    hostname: o.get("-h", "--hostname"),
    tty: o.has("-t", "--tty") || undefined,
    stdin: o.has("-i", "--interactive") || attached.includes("stdin") || undefined,
    autoRemove: o.has("--rm") || undefined,
    restart,
    labels: labelsFrom(cmd, o, session),
    host,
    healthcheck: health,
    stopSignal: readSignal(o.get("--stop-signal")),
    stopTimeout: stopTimeout === undefined ? undefined : Number(stopTimeout),
  };
  engine.setContainers([...engine.containers, c]);
  emitContainer(engine, c, "create");
  if (cidfile && !session.createFile(cidfile, c.id)) fail(`docker: failed to create the container ID file: open ${cidfile}: ${session.problem.toLowerCase()}.`);
  if (host?.CapAdd || host?.CapDrop || host?.SecurityOpt || host?.Privileged) io.write([note(NOT_ENFORCED)]);
  return { c, detached: o.has("-d", "--detach"), attached };
};

export const create: DockerCommandFunction = (args, engine, client) => {
  try {
    return createFrom("create", args, engine, client).c.id;
  } catch (e) {
    // Here what the daemon says comes as it is, with the usual status.
    if (e instanceof DockerError && e.message.startsWith("docker: Error response")) throw new DockerError(e.message.replace(/^docker: /, "").replace(/\.?(\nSee 'docker [\s\S]*)?$/, ""), e.note, 1);
    throw e;
  }
};

export const run: DockerCommandFunction = function* (args, engine, client) {
  const { io, session } = client;
  const { c, detached, attached } = createFrom("run", args, engine, client);
  if (c.tty && !detached && io.in) fail("the input device is not a TTY");
  const process = startContainer(engine, c, { stdin: c.stdin ? io.in : null, size: session.size });
  if ("problem" in process) {
    if (detached) io.write([out(c.id)]);
    if (c.autoRemove) forget(engine, c.id);
    io.write([err(`docker: ${process.problem}.`), ...(process.note ? [note(process.note)] : [])]);
    return process.code;
  }
  if (detached) {
    process.step();
    io.write([out(c.id)]);
    return 0;
  }
  const shown = (stream: string) => attached.length === 0 || attached.includes(stream);
  return yield* process.watch({ out: shown("stdout") ? io.out : nowhere, err: shown("stderr") ? io.err : nowhere }, { keyboard: !!c.stdin && !io.in, signal: true });
};

// ---- pause / unpause / update ---------------------------------------------------

export const pause: DockerCommandFunction = (args, engine) =>
  eachContainer("pause", args, engine, (c) => {
    const process = engine.processes.get(c.id);
    if (!process) return `Error response from daemon: container ${c.id} is not running`;
    if (c.paused) return `Error response from daemon: container ${c.id} is already paused`;
    process.freeze();
    engine.update(c.id, { paused: true });
    emitContainer(engine, c, "pause");
    return null;
  });

export const unpause: DockerCommandFunction = (args, engine) =>
  eachContainer("unpause", args, engine, (c) => {
    if (!c.paused) return `Error response from daemon: Container ${c.id} is not paused`;
    engine.update(c.id, { paused: undefined });
    engine.processes.get(c.id)?.thaw();
    emitContainer(engine, c, "unpause");
    return null;
  });

export const update: DockerCommandFunction = (args, engine) => {
  if (!args.some((a) => a.startsWith("-"))) {
    requireArgs("update", args, 1, "docker update [OPTIONS] CONTAINER [CONTAINER...]");
    fail("you must provide one or more flags when using this command");
  }
  return eachContainer("update", args, engine, (c, o) => {
    const complain = (why: string) => fail(`Error response from daemon: Cannot update container ${c.id}: ${why}`);
    const restart = o.get("--restart");
    if (restart !== undefined && !/^(no|always|unless-stopped|on-failure(:\d+)?)$/.test(restart)) complain(`invalid restart policy '${restart}'`);
    if (restart && restart !== "no" && c.autoRemove) complain("Restart policy cannot be updated because AutoRemove is enabled for the container");
    const limits = readLimits("update", o, c.host, complain);
    engine.update(c.id, { ...(restart !== undefined && { restart }), host: { ...c.host, ...limits } });
    emitContainer(engine, c, "update");
    return null;
  });
};

/** Put this terminal in front of a container that is running. */
export const attach: DockerCommandFunction = function* (args, engine, { io }) {
  const o = readOptions("attach", args);
  requireArgs("attach", o.positional, 1, "docker attach [OPTIONS] CONTAINER", true);
  const c = requireContainer(engine, o.positional[0]);
  if (c.paused) fail("You cannot attach to a paused container, unpause it first");
  if (c.restarting) fail("You cannot attach to a restarting container, wait until it is running");
  const process = engine.processes.get(c.id) ?? fail("You cannot attach to a stopped container, start it first");
  emitContainer(engine, c, "attach");
  return yield* process.watch(io, { keyboard: !!c.stdin && !o.has("--no-stdin"), signal: true });
};

// ---- start / stop / restart / kill / rm --------------------------------------

/** Run `fn` on each named container, printing its name or its error, like Docker. */
const eachContainer = (cmd: string, args: string[], engine: DockerEngine, fn: (c: DockerContainer, o: ParsedOptions) => string | null): DockerOutput => {
  const o = readOptions(cmd, args);
  requireArgs(cmd, o.positional, 1, USAGE[cmd].usage);
  const out: string[] = [];
  const err: string[] = [];
  for (const ref of o.positional) {
    const c = findContainer(engine, ref);
    if (!c) {
      err.push(`Error response from daemon: No such container: ${ref}`);
      continue;
    }
    const problem = fn(c, o);
    if (problem) err.push(problem);
    else out.push(ref);
  }
  return { out: out.join("\n") || undefined, err: err.join("\n") || undefined };
};

export const start: DockerCommandFunction = function* (args, engine, client) {
  const { io, session } = client;
  const o = readOptions("start", args);
  requireArgs("start", o.positional, 1, USAGE.start.usage);
  if (o.has("-a", "--attach", "-i", "--interactive") && o.positional.length > 1) fail("you cannot start and attach multiple containers at once");
  const watching = o.has("-a", "--attach", "-i", "--interactive");
  const failed: string[] = [];
  let status = 0;
  for (const ref of o.positional) {
    const c = findContainer(engine, ref);
    const running = c && engine.processes.get(c.id);
    if (c?.paused) {
      io.write([err("Error response from daemon: cannot start a paused container, try unpause instead")]);
      failed.push(ref);
      continue;
    }
    const process = running ?? (c ? startContainer(engine, c, { size: session.size }) : { problem: `Error response from daemon: No such container: ${ref}`, code: 1 });
    if ("problem" in process) {
      io.write([err(process.problem)]);
      failed.push(ref);
    } else if (watching) status = yield* process.watch(io, { keyboard: o.has("-i", "--interactive"), signal: true });
    else {
      if (!running) process.step();
      io.write([out(ref)]);
    }
  }
  if (failed.length === 0) return status;
  io.write([err(`Error: failed to start containers: ${failed.join(", ")}`)]);
  return 1;
};

const DEAF = (seconds: number) => `(this program does not listen to the stop signal, so a real Docker waits ${seconds} second${seconds === 1 ? "" : "s"} here and then kills it: exit code 137)`;

const waitTime = (cmd: string, o: ParsedOptions, c: DockerContainer): number => {
  const text = o.get("-t", "--time");
  if (text !== undefined && !/^-?\d+$/.test(text)) fail(`invalid argument "${text}" for "-t, --time" flag: strconv.ParseInt: parsing "${text}": invalid syntax\nSee 'docker ${cmd} --help'.`);
  return Number(text ?? c.stopTimeout ?? 10);
};

export const stop: DockerCommandFunction = (args, engine) => {
  let deaf: number | undefined;
  const reply = eachContainer("stop", args, engine, (c, o) => {
    const seconds = waitTime("stop", o, c);
    const signal = readSignal(o.get("-s", "--signal"), "");
    if (isUp(c) && !stopNicely(engine, c, signal)) deaf = Math.max(deaf ?? 0, seconds);
    return null;
  });
  return { ...reply, note: deaf ? DEAF(deaf) : undefined };
};

export const kill: DockerCommandFunction = (args, engine) =>
  eachContainer("kill", args, engine, (c, o) => {
    if (c.status !== "running") return `Error response from daemon: cannot kill container: ${c.name}: container ${c.id} is not running`;
    const signal = signalName(readSignal(o.get("-s", "--signal"), "") ?? "KILL")!;
    // These two do not end a program that has not asked for them.
    if (["WINCH", "USR1", "USR2", "HUP"].includes(signal)) emitContainer(engine, c, "kill", { signal: String(signalNumber(signal)) });
    else stopContainer(engine, c.id, signal);
    return null;
  });

export const restart: DockerCommandFunction = (args, engine) =>
  eachContainer("restart", args, engine, (c, o) => {
    waitTime("restart", o, c);
    const signal = readSignal(o.get("-s", "--signal"), "");
    // --rm must not take it away in between.
    engine.update(c.id, { autoRemove: undefined });
    if (c.status === "running") stopNicely(engine, current(engine, c), signal);
    cancelRestart(engine, c.id);
    engine.update(c.id, { autoRemove: c.autoRemove, restarts: 0 });
    const process = startContainer(engine, current(engine, c));
    if ("problem" in process) return `Error response from daemon: Cannot restart container ${c.name}: ${process.problem.replace("Error response from daemon: ", "")}`;
    process.step();
    if (engine.containers.some((x) => x.id === c.id)) emitContainer(engine, c, "restart");
    return null;
  });

export const rm: DockerCommandFunction = (args, engine) =>
  eachContainer("rm", args, engine, (c, o) => {
    if (o.has("-l", "--link")) return `Error response from daemon: No such link: /${c.name}`;
    if (isUp(c) && !o.has("-f", "--force")) {
      const why = c.paused ? "container is paused and must be unpaused first" : c.restarting ? "container is restarting: stop the container before removing or force remove" : "container is running: stop the container before removing or force remove";
      return `Error response from daemon: cannot remove container "/${c.name}": ${why}`;
    }
    forget(engine, c.id);
    if (o.has("-v", "--volumes")) engine.removeAnonymousVolumes(c);
    return null;
  });

export const containerPrune = pruneCommand(
  "container prune",
  () => "WARNING! This will remove all stopped containers.",
  (engine, _, wanted) => {
    const gone = engine.containers.filter((c) => !isUp(c) && wanted(c));
    const freed = gone.reduce((n, c) => n + sizesOf(engine, c).own, 0);
    gone.forEach((c) => forget(engine, c.id));
    const body = gone.length ? `Deleted Containers:\n${gone.map((c) => c.id).join("\n")}\n\n` : "";
    return `${body}Total reclaimed space: ${formatSize(freed)}`;
  }
);

// ---- logs / exec ----------------------------------------------------------------

/** Where the last `count` lines start. What the playground says between them is not a line of the log. */
export const startOfTail = (list: LogEntry[], count: number): number => {
  let start = list.length;
  for (let left = count; start > 0 && left > 0; start--) if (!list[start - 1].note) left--;
  return start;
};

export const logs: DockerCommandFunction = function* (args, engine, { io }) {
  const o = readOptions("logs", args);
  requireArgs("logs", o.positional, 1, USAGE.logs.usage, true);
  const c = requireContainer(engine, o.positional[0]);
  const log = c.host?.LogConfig as { Type: string; Config: Record<string, string> } | undefined;
  if (log?.Type === "none") fail("Error response from daemon: configured logging driver does not support reading");
  const [since, until] = [timeOption(o, "--since") ?? -Infinity, timeOption(o, "--until") ?? Infinity];
  const inTime = (l: LogEntry) => l.at >= since && l.at <= until;
  // The labels and variables that --log-opt asks to keep with each line.
  const picked = (names: string | undefined, all: Record<string, string>) => (names ?? "").split(",").filter((n) => Object.hasOwn(all, n)).map((n) => `${n}=${all[n]}`);
  const details = o.has("--details") ? `${[...picked(log?.Config.labels, c.labels ?? {}), ...picked(log?.Config.env, readLabels(c.env ?? []))].sort().join(",")} ` : "";
  const show = (list: LogEntry[]) => {
    for (const l of list) {
      if (l.note) {
        io.write([note(l.text)]);
        continue;
      }
      const time = o.has("-t", "--timestamps") ? `${new Date(l.at).toISOString().replace("Z", "000000Z")} ` : "";
      const line = rawText(time + details + l.text, "output");
      if (l.err) io.err.write({ ...line, info: true });
      else io.out.write(line);
    }
  };
  // The list changes while we look at it: old lines leave it, and the last one can grow.
  const all = c.logs ?? [];
  const chosen = all.filter(inTime);
  const tail = o.get("-n", "--tail");
  // Anything that is not a number means all of them, as in the real one.
  const wanted = tail !== undefined && /^\d+$/.test(tail) ? Number(tail) : chosen.length;
  show(chosen.slice(startOfTail(chosen, wanted)));
  if (!o.has("-f", "--follow")) return 0;
  let last = all[all.length - 1];
  while (engine.processes.has(c.id)) {
    yield { wait: 200 };
    const now = engine.containers.find((x) => x.id === c.id)?.logs ?? all;
    const fresh = now.slice(last ? now.indexOf(last) + 1 : 0);
    show(fresh.filter(inTime));
    last = now[now.length - 1] ?? last;
    if (Date.now() > until) break;
  }
  return 0;
};

export const exec: DockerCommandFunction = function* (args, engine, { io, session: client }) {
  const o = readOptions("exec", args, true);
  requireArgs("exec", o.positional, 2, USAGE.exec.usage);
  const [ref, ...argv] = o.positional;
  const c = requireContainer(engine, ref);
  if (c.restarting) fail(`Error response from daemon: Container ${c.id} is restarting, wait until the container is running`);
  if (c.paused) fail(`Error response from daemon: Container ${c.id} is paused, unpause the container before exec`);
  const main = engine.processes.get(c.id) ?? fail(`Error response from daemon: container ${c.id} is not running`);
  const keyboard = o.has("-i", "--interactive");
  const tty = o.has("-t", "--tty");
  if (tty && io.in) fail("the input device is not a TTY");
  const cwd = o.get("-w", "--workdir");
  if (cwd && !main.session.isDirectory(cwd)) fail(`OCI runtime exec failed: exec failed: unable to start container process: chdir to cwd ("${cwd}") set in config.json failed: no such file or directory: unknown`);
  const session = openSession(engine, c, argv, main.session.machine, { user: o.get("-u", "--user"), env: readEnv(o.all("-e", "--env"), o.all("--env-file"), client), cwd, tty, size: client.size });
  main.guests.add(session);
  const run = newId();
  emitContainer(engine, c, `exec_create: ${argv.join(" ")}`, { execID: run });
  emitContainer(engine, c, `exec_start: ${argv.join(" ")}`, { execID: run });
  let status = 0;
  try {
    const problem = cannotStart(session, argv);
    if (problem) {
      const hint = noShellNote(problem.reason) ?? session.hintFor(argv[0]);
      io.write([err(`OCI runtime exec failed: exec failed: unable to start container process: ${problem.reason}: unknown`), ...(hint ? [note(hint)] : [])]);
      return (status = problem.code);
    }
    if (opensShell(argv) && tty && keyboard && !o.has("-d", "--detach")) {
      yield { attach: session };
      return (status = session.lastExit);
    }
    const detached = o.has("-d", "--detach");
    const shell = new Interpreter(session, detached ? nowhere : io.interpreter.screen);
    const inner = detached ? { in: new Input(""), out: nowhere, err: nowhere } : { in: keyboard ? io.in : new Input(""), out: io.out, err: io.err };
    const body = shell.isolated(() => shell.call(argv, inner, { functions: false }), inner);
    if (!detached) return (status = yield* body);
    main.session.startJob(argv.join(" "), body);
    main.session.jobs.arm();
    return 0;
  } catch (e) {
    if (!(e instanceof OutOfMemory)) throw e;
    emitContainer(engine, c, "oom");
    return (status = 137);
  } finally {
    emitContainer(engine, c, "exec_die", { execID: run, exitCode: String(status) });
    main.guests.delete(session);
    session.close();
  }
};

// ---- port / commit ----------------------------------------------------------

export const port: DockerCommandFunction = (args, engine) => {
  const o = readOptions("port", args);
  requireArgs("port", o.positional, 1, USAGE.port.usage);
  const c = requireContainer(engine, o.positional[0]);
  const address = (p: string) => `${c.bindings?.[p]?.ip ?? "0.0.0.0"}:${p.split(":")[0]}`;
  const [, want] = o.positional;
  const list = c.status === "running" ? c.ports : [];
  if (want === undefined) return list.map((p) => `${insidePort(c, p)} -> ${address(p)}`).join("\n");
  const full = want.includes("/") ? want : `${want}/tcp`;
  const found = list.filter((p) => insidePort(c, p) === full);
  if (found.length === 0) fail(`Error: No public port '${full}' published for ${o.positional[0]}`);
  return found.map(address).join("\n");
};

export const commit: DockerCommandFunction = (args, engine) => {
  const o = readOptions("commit", args);
  requireArgs("commit", o.positional, 1, USAGE.commit.usage);
  const c = requireContainer(engine, o.positional[0]);
  const image = detailsOf(engine, c.imageId, c.image);
  const r = o.positional[1] ? parseRef(o.positional[1]) : { repository: "<none>", tag: "<none>" };
  const id = `sha256:${stableId(c.id + now())}`;
  const config = { ...image.config, env: [...image.config.env, ...(c.env ?? [])], workdir: c.workdir ?? image.config.workdir, user: c.user ?? image.config.user };
  if (c.argv) Object.assign(config, { cmd: c.argv.slice(image.config.entrypoint.length) });
  config.labels = { ...config.labels, ...c.labels };
  changeConfig(config, o.all("-c", "--change"));
  const own = sizesOf(engine, c).own;
  const history = [...historyOf(engine, image, c.imageId), { command: (c.argv ?? []).join(" "), size: own, created: now(), comment: o.get("-m", "--message") }];
  engine.contents = { ...engine.contents, [id]: { base: image.base, tag: image.tag, os: image.os, platform: image.platform, changes: layerOf(image, filesOf(engine, c)), config, history, author: o.get("-a", "--author"), comment: o.get("-m", "--message") } };
  engine.setImages([
    ...engine.images.filter((i) => !(i.repository === r.repository && i.tag === r.tag && r.repository !== "<none>")),
    { id, ...r, size: formatSize(history.reduce((n, h) => n + h.size, 0)), created: now() },
  ]);
  emitContainer(engine, c, "commit", { comment: o.get("-m", "--message") ?? "", imageID: id, imageRef: o.positional[1] ?? "" });
  return id;
};

// ---- Looking inside, and small changes ----------------------------------------

export const top: DockerCommandFunction = (args, engine) => {
  const o = readOptions("top", args, true);
  requireArgs("top", o.positional, 1, "docker top CONTAINER [ps OPTIONS]");
  const c = requireContainer(engine, o.positional[0]);
  const process = engine.processes.get(c.id) ?? fail(`Error response from daemon: container ${c.id} is not running`);
  // The host sees the same processes with other numbers.
  const first = hostPid(c) - 1;
  const time = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
  return table(["UID", "PID", "PPID", "C", "STIME", "TTY", "TIME", "CMD"], process.session.machine.list().map((p) => [p.user, String(first + p.pid), String(p.ppid === 0 ? first - 20 : first + p.ppid), "0", time(p.started), c.tty ? p.tty : "?", "00:00:00", p.command]), 20);
};

export const diff: DockerCommandFunction = (args, engine) => {
  const o = readOptions("diff", args);
  requireArgs("diff", o.positional, 1, "docker diff CONTAINER", true);
  const c = requireContainer(engine, o.positional[0]);
  filesOf(engine, c);
  const changes = changesOf(engine, c) ?? {};
  const before = imageFiles(detailsOf(engine, c.imageId, c.image));
  const marks = new Map(Object.entries(changes).map(([path, item]) => [path, item === null ? "D" : before.exists(path) ? "C" : "A"]));
  // The directories they are in changed too.
  for (const path of [...marks.keys()]) for (let dir = path.slice(0, path.lastIndexOf("/")); dir; dir = dir.slice(0, dir.lastIndexOf("/"))) if (!marks.has(dir)) marks.set(dir, "C");
  return [...marks].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, mark]) => `${mark} ${path}`).join("\n");
};

export const rename: DockerCommandFunction = (args, engine) => {
  const o = readOptions("rename", args);
  requireArgs("rename", o.positional, 2, "docker rename CONTAINER NEW_NAME", true);
  const c = requireContainer(engine, o.positional[0]);
  const name = o.positional[1];
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(name)) fail(`Error response from daemon: Invalid container name (${name}), only [a-zA-Z0-9][a-zA-Z0-9_.-] are allowed`);
  const clash = engine.containers.find((x) => x.name === name);
  if (clash) fail(`Error response from daemon: Error when allocating new name: Conflict. The container name "/${name}" is already in use by container "${clash.id}". You have to remove (or rename) that container to be able to reuse that name.`);
  engine.update(c.id, { name });
  emitContainer(engine, { ...c, name }, "rename", { oldName: `/${c.name}` });
  return "";
};

/** `docker wait`: until they end, and then their exit status. */
export const wait: DockerCommandFunction = function* (args, engine, { io }) {
  const o = readOptions("wait", args);
  requireArgs("wait", o.positional, 1, "docker wait CONTAINER [CONTAINER...]");
  for (const c of o.positional.map((ref) => requireContainer(engine, ref))) {
    const process = engine.processes.get(c.id);
    while (process && process.code === undefined) yield { wait: 200 };
    io.write([out(String(process?.code ?? c.exitCode ?? 0))]);
  }
  return 0;
};

/** `docker cp`: between the host and a container, running or not. */
export const cp: DockerCommandFunction = (args, engine, client) => {
  const { session, io } = client;
  const o = readOptions("cp", args);
  requireArgs("cp", o.positional, 2, "docker cp [OPTIONS] CONTAINER:SRC_PATH DEST_PATH|-", true);
  const side = (spec: string) => {
    const m = spec.match(/^([^/.:][^:]*):(.*)$/);
    if (!m) return { fs: session.vfs, path: session.resolvePath(spec), inside: false, given: spec };
    const c = requireContainer(engine, m[1]);
    return { fs: filesOf(engine, c), path: `/${m[2]}`.replace(/\/+/g, "/").replace(/(.)\/$/, "$1"), inside: true, given: m[2], container: c };
  };
  const [from, to] = o.positional.map(side);
  if (from.given === "-" && to.inside) {
    if (!to.fs.isDir(to.path)) fail(to.fs.exists(to.path) ? "Error response from daemon: extraction point is not a directory" : `Error response from daemon: Could not find the file ${to.path} in container ${to.container!.name}`);
    if (!io.in) fail("the archive has to come from a pipe or a file");
    const archive = io.in!.rest();
    const entries = unpackTar(gunzip(archive) ?? archive) ?? fail("Error response from daemon: archive/tar: invalid tar header");
    for (const [path, item] of itemsIn(entries)) if (item.type !== "directory" || !to.fs.isDir(to.path + path)) to.fs.put(`${to.path === "/" ? "" : to.path}${path}`, item);
    return "";
  }
  if (from.inside === to.inside) fail(from.inside ? "copying between containers is not supported" : "must specify at least one container source");
  // DIR/. means what is in it.
  const contents = from.given.endsWith("/.");
  const named = contents ? from.path.replace(/\/\.$/, "") || "/" : from.path;
  // A link is copied as a link, unless they ask for what it leads to.
  const source = (contents || o.has("-L", "--follow-link") ? from.fs.resolve(named) : null) ?? named;
  const item = from.fs.getItem(source);
  if (!item) return fail(from.inside ? `Error response from daemon: Could not find the file ${from.path} in container ${from.container!.name}` : `lstat ${from.path}: no such file or directory`);
  if (to.given === "-") {
    refuseScreen(undefined, client, "Use a pipe or redirect");
    // The names in the archive start at what was asked for, or inside it for DIR/.
    const start = contents ? source.replace(/\/$/, "") : source.slice(0, source.lastIndexOf("/"));
    const files = contents ? from.fs : { list: (dir: string) => (dir === (start || "/") ? [item] : from.fs.list(dir)) };
    return { raw: packTar(entriesOf(files, start).map((e) => ({ ...e, path: e.path.slice(start.length) }))) };
  }
  let target = to.path;
  if (to.fs.isDir(target)) {
    if (!contents) target = `${target === "/" ? "" : target}/${item.name}`;
  } else if (!to.fs.isDir(target.slice(0, target.lastIndexOf("/")) || "/")) fail(to.inside ? `Error response from daemon: Could not find the file ${target.slice(0, target.lastIndexOf("/"))} in container ${to.container!.name}` : `invalid output path: directory "${target.slice(0, target.lastIndexOf("/"))}" does not exist`);
  if (!to.inside && !session.can(target.slice(0, target.lastIndexOf("/")) || "/", "w")) fail(`open ${target}: permission denied`);
  if (contents && to.fs.isDir(target)) for (const child of from.fs.list(source)) transfer(from.fs, `${source}/${child.name}`, to.fs, `${target}/${child.name}`);
  else transfer(from.fs, source, to.fs, target);
  // On the host the copy is yours; inside, it is root's.
  if (!to.inside) session.takeOver(target);
  return { note: undefined };
};
