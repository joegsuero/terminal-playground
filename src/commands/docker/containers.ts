/**
 * Container commands: run, create, attach, ps, start, stop, restart, kill, rm,
 * logs, exec, inspect, stats, commit, port and container prune.
 */
import type { PaneSize } from "@/lib/repl";
import type { DockerEngine } from "@/lib/DockerEngine";
import type { DockerContainer, DockerImage, LogEntry } from "@/types/types";
import { Interpreter } from "@/lib/interpreter";
import { Input, nowhere, rawText } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { err, info, note, out } from "@/commands/linux/util";
import { transfer } from "@/lib/mounts";
import { changesOf, createVolumeFiles, detailsOf, filesOf, imageFiles, layerOf, parseMount, volumePath } from "./files";
import { ensureImage } from "./images";
import { macOf } from "./objects";
import { formatRows } from "./template";
import { argvOf, cancelRestart, cannotStart, ContainerProcess, createProcess, forget, openSession, opensShell } from "./runtime";
import {
  Client,
  DockerCommandFunction,
  DockerOutput,
  ago,
  assignAddresses,
  attachments,
  containerIp,
  fail,
  findContainer,
  isOn,
  keep,
  humanSince,
  newId,
  noise,
  parseOptions,
  portString,
  parseRef,
  pruneCommand,
  randomName,
  requireArgs,
  requireContainer,
  shortId,
  stableId,
  subnetOf,
  table,
} from "./util";

const now = () => new Date().toISOString();

const quoteWord = (w: string) => (/[\s"'$;&|<>()*?]/.test(w) || w === "" ? `'${w}'` : w);

// ---- Starting and stopping ------------------------------------------------------

/** "8080:80", "127.0.0.1:8080:80/tcp", "80" -> "HOST:CONTAINER". */
const normalizePort = (spec: string, engine: DockerEngine): string => {
  const parts = spec.replace(/\/(tcp|udp)$/, "").split(":");
  const container = parts[parts.length - 1];
  const host = parts.length >= 2 ? parts[parts.length - 2] : String(32768 + Math.floor(noise(spec + engine.containers.length) * 1000));
  if (!/^\d+$/.test(container) || !/^\d+$/.test(host)) fail(`docker: invalid port spec: "${spec}".\nSee 'docker run --help'.`);
  return `${host}:${container}`;
};

interface Failure {
  problem: string;
  code: number;
  note?: string;
}

/**
 * Create the main process of a container and mark it as running. The caller
 * takes the first step, so that whoever is watching sees it from the start.
 */
export const startContainer = (engine: DockerEngine, c: DockerContainer, options: { stdin?: Input | null; size?: PaneSize } = {}): ContainerProcess | Failure => {
  for (const p of c.ports) {
    const host = p.split(":")[0];
    const taken = engine.containers.find((o) => o.id !== c.id && o.status === "running" && o.ports.some((q) => q.split(":")[0] === host));
    if (taken) {
      return {
        problem: `Error response from daemon: driver failed programming external connectivity on endpoint ${c.name} (${shortId(c.id)}): Bind for 0.0.0.0:${host} failed: port is already allocated`,
        code: 125,
      };
    }
  }
  engine.update(c.id, { networks: assignAddresses(engine, c) });
  const process = createProcess(engine, engine.containers.find((o) => o.id === c.id)!, options);
  if ("reason" in process) {
    return {
      problem: `Error response from daemon: failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: ${process.reason}: unknown`,
      code: process.code,
      note: noShellNote(process.reason),
    };
  }
  engine.update(c.id, { status: "running", startedAt: now(), exitCode: undefined });
  return process;
};

const noShellNote = (reason: string) => (/exec: "(\/bin\/)?bash"/.test(reason) ? "(alpine and busybox images have no bash: use sh instead)" : undefined);

/** Stop a container. Returns whether its program ended by itself when asked to. */
export const stopContainer = (engine: DockerEngine, id: string, signal = "TERM"): boolean => {
  cancelRestart(engine, id);
  const process = engine.processes.get(id);
  if (process) return process.stop(signal);
  // It was waiting for its next try, or an older save had it running.
  if (engine.containers.find((c) => c.id === id)?.status === "running") engine.update(id, { status: "stopped", exitCode: 137, finishedAt: now() });
  return true;
};

// ---- run / create -----------------------------------------------------------

const RUN_SPEC = {
  bool: ["-d", "--detach", "-i", "--interactive", "-t", "--tty", "--rm", "-P", "--publish-all", "--privileged", "--init", "--read-only"],
  value: [
    "--name", "-p", "--publish", "-e", "--env", "-v", "--volume", "--network", "--net", "--link",
    "-w", "--workdir", "--restart", "-h", "--hostname", "--entrypoint", "-m", "--memory", "--cpus",
    "-u", "--user", "--env-file", "--platform", "-l", "--label", "--mount", "--pull", "--network-alias", "--ip",
  ],
  stopAtPositional: true,
};

/** -v and --mount, as "SOURCE:TARGET[:ro]". Volumes that do not exist are created. */
const readMounts = (volumes: string[], mounts: string[], engine: DockerEngine, session: ShellSession): string[] => {
  const all = volumes.map((v) => {
    const parts = v.split(":");
    // -v /data alone: a volume with no name.
    const [source, target, mode] = parts.length === 1 ? [newId(), parts[0]] : parts;
    if (!target?.startsWith("/")) fail(`docker: Error response from daemon: invalid volume specification: '${v}': invalid mount config for type "volume": invalid mount path: '${target ?? ""}' mount path must be absolute.\nSee 'docker run --help'.`);
    if (mode !== undefined && !/^(ro|rw|z|Z)(,(ro|rw|z|Z))*$/.test(mode)) fail(`docker: Error response from daemon: invalid mode: ${mode}.\nSee 'docker run --help'.`);
    return { source, target, readOnly: (mode ?? "").includes("ro") };
  });
  for (const m of mounts) {
    const o = Object.fromEntries(m.split(",").map((kv) => kv.split("=")));
    const source = o.source ?? o.src ?? newId();
    const target = o.target ?? o.destination ?? o.dst;
    if (!target) fail(`docker: invalid argument "${m}" for "--mount" flag: target is required.\nSee 'docker run --help'.`);
    if (o.type === "bind" && !session.vfs.exists(source)) fail(`docker: Error response from daemon: invalid mount config for type "bind": bind source path does not exist: ${source}.\nSee 'docker run --help'.`);
    all.push({ source, target, readOnly: "readonly" in o || "ro" in o });
  }
  return all.map(({ source, target, readOnly }) => {
    let from = source;
    if (/^[/.~]/.test(source)) from = session.resolvePath(source);
    else {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(source)) fail(`docker: Error response from daemon: create ${source}: "${source}" includes invalid characters for a local volume name, only "[a-zA-Z0-9][a-zA-Z0-9_.-]" are allowed. If you intended to pass a host directory, use absolute path.\nSee 'docker run --help'.`);
      if (!engine.volumes.some((x) => x.name === source)) engine.volumes = [...engine.volumes, { name: source, driver: "local", createdAt: now() }];
      createVolumeFiles(engine, source);
    }
    return `${from}:${target.length > 1 ? target.replace(/\/+$/, "") : target}${readOnly ? ":ro" : ""}`;
  });
};

/** -e NAME=value, -e NAME (the shell's own value) and --env-file. */
const readEnv = (list: string[], files: string[], session: ShellSession): string[] => {
  const given = (e: string) => (e.includes("=") ? [e] : session.envVars[e] !== undefined ? [`${e}=${session.envVars[e]}`] : []);
  const fromFiles = files.flatMap((f) => {
    const text = session.readForRedirect(f);
    if ("error" in text) return fail(`docker: open ${f}: ${text.error.toLowerCase()}.\nSee 'docker run --help'.`);
    return text.content.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).flatMap(given);
  });
  return [...fromFiles, ...list.flatMap(given)];
};

const createFrom = (cmd: "run" | "create", args: string[], engine: DockerEngine, { session, io }: Client) => {
  const o = parseOptions(cmd, args, RUN_SPEC);
  requireArgs(cmd, o.positional, 1, `docker ${cmd} [OPTIONS] IMAGE [COMMAND] [ARG...]`);
  const [ref, ...command] = o.positional;
  const daemon = (text: string) => fail(`docker: Error response from daemon: ${text}`);

  const pulled = ensureImage(engine, ref);
  if (pulled.out.length > 0) io.write([info(pulled.out.join("\n"))]);
  const image: DockerImage = pulled.image ?? fail(pulled.err ?? "");
  const { config } = detailsOf(engine, image.id, ref);

  const name = o.get("--name");
  if (name) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) daemon(`Invalid container name (${name}), only [a-zA-Z0-9][a-zA-Z0-9_.-] are allowed.`);
    const clash = engine.containers.find((c) => c.name === name);
    if (clash) daemon(`Conflict. The container name "/${name}" is already in use by container "${clash.id}". You have to remove (or rename) that container to be able to reuse that name.\nSee 'docker ${cmd} --help'.`);
  }
  const network = o.get("--network", "--net") ?? "bridge";
  if (!engine.networks.some((n) => n.name === network)) daemon(`network ${network} not found.`);
  const links = o.all("--link");
  for (const l of links) {
    const [ref, alias] = l.split(":");
    const target = findContainer(engine, ref) ?? daemon(`could not get container for ${ref}: No such container: ${ref}.`);
    if (target.status !== "running") daemon(`Cannot link to a non running container: /${target.name} AS /${name ?? "container"}/${alias ?? target.name}.`);
  }

  const restart = o.get("--restart");
  if (restart && !/^(no|always|unless-stopped|on-failure(:\d+)?)$/.test(restart)) fail(`docker: invalid restart policy '${restart}'.\nSee 'docker run --help'.`);
  if (restart && restart !== "no" && o.has("--rm")) fail("docker: conflicting options: --restart and --rm.\nSee 'docker run --help'.");
  const entry = o.get("--entrypoint");
  // A command, or another entrypoint, replaces the image's own command.
  const argv = [...(entry === undefined ? config.entrypoint : entry === "" ? [] : [entry]), ...(command.length > 0 ? command : entry === undefined ? config.cmd : [])];
  if (argv.length === 0) daemon("No command specified.");
  const c: DockerContainer = {
    id: newId(),
    name: name ?? randomName(engine),
    image: ref,
    imageId: image.id,
    status: "created",
    ports: [
      ...o.all("-p", "--publish").map((p) => normalizePort(p, engine)),
      ...(o.has("-P", "--publish-all") ? config.ports.map((p) => normalizePort(String(p), engine)) : []),
    ],
    created: now(),
    command: argv.map(quoteWord).join(" "),
    argv,
    env: readEnv(o.all("-e", "--env"), o.all("--env-file"), session),
    mounts: readMounts([...config.volumes, ...o.all("-v", "--volume")], o.all("--mount"), engine, session),
    networks: [{ name: network, ip: o.get("--ip"), aliases: o.all("--network-alias") }],
    links,
    workdir: o.get("-w", "--workdir"),
    user: o.get("-u", "--user"),
    hostname: o.get("-h", "--hostname"),
    tty: o.has("-t", "--tty") || undefined,
    stdin: o.has("-i", "--interactive") || undefined,
    autoRemove: o.has("--rm") || undefined,
    restart,
    labels: Object.fromEntries(o.all("-l", "--label").map((l) => [l.split("=")[0], l.split(/=(.*)/s)[1] ?? ""])),
  };
  engine.setContainers([...engine.containers, c]);
  return { c, detached: o.has("-d", "--detach") };
};

export const create: DockerCommandFunction = (args, engine, client) => createFrom("create", args, engine, client).c.id;

export const run: DockerCommandFunction = function* (args, engine, client) {
  const { io, session } = client;
  const { c, detached } = createFrom("run", args, engine, client);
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
  return yield* process.watch(io, { keyboard: !!c.stdin && !io.in, signal: true });
};

/** Put this terminal in front of a container that is running. */
export const attach: DockerCommandFunction = function* (args, engine, { io }) {
  const o = parseOptions("attach", args, { bool: ["--no-stdin"], value: ["--detach-keys"] });
  requireArgs("attach", o.positional, 1, "docker attach [OPTIONS] CONTAINER", true);
  const c = requireContainer(engine, o.positional[0]);
  const process = engine.processes.get(c.id) ?? fail("You cannot attach to a stopped container, start it first");
  return yield* process.watch(io, { keyboard: !!c.stdin && !o.has("--no-stdin"), signal: true });
};

// ---- ps -----------------------------------------------------------------------

export const statusText = (c: DockerContainer) => {
  if (c.restarting) return `Restarting (${c.exitCode ?? 0}) ${ago(c.finishedAt ?? now())}`;
  if (c.status === "running") return `Up ${humanSince(c.startedAt) ?? "2 hours"}`;
  if (c.status === "created") return "Created";
  return `Exited (${c.exitCode ?? 0}) ${c.finishedAt ? ago(c.finishedAt) : "About an hour ago"}`;
};
export const stateOf = (c: DockerContainer) => (c.restarting ? "restarting" : c.status === "stopped" ? "exited" : c.status);
export const isUp = (c: DockerContainer) => c.status === "running" || !!c.restarting;

export const createdText = (c: DockerContainer) => (humanSince(c.created) ? ago(c.created) : c.created);

export const commandText = (c: DockerContainer, full: boolean) => {
  const cmd = c.command ?? "/docker-entrypoint.sh";
  return `"${!full && cmd.length > 20 ? cmd.slice(0, 19) + "…" : cmd}"`;
};

const PS_HEADERS = { ID: "CONTAINER ID", Image: "IMAGE", Command: "COMMAND", CreatedAt: "CREATED AT", RunningFor: "CREATED", Ports: "PORTS", State: "STATE", Status: "STATUS", Size: "SIZE", Names: "NAMES", Labels: "LABELS", Mounts: "MOUNTS", Networks: "NETWORKS" };

export const ps: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("ps", args, {
    bool: ["-a", "--all", "-q", "--quiet", "-l", "--latest", "-s", "--size", "--no-trunc"],
    value: ["-n", "--last", "-f", "--filter", "--format"],
  });
  const filters = o.all("-f", "--filter");
  // Asking for a state looks at all of them.
  const all = o.has("-a", "--all", "-l", "--latest") || o.get("-n", "--last") || filters.some((f) => /^(status|exited)=/.test(f));
  const labels = (c: DockerContainer) => Object.entries(c.labels ?? {}).map(([k, v]) => `${k}=${v}`);
  let list = keep([...engine.containers].reverse().filter((c) => all || isUp(c)), filters, {
    status: (c, v) => stateOf(c) === v,
    name: (c, v) => new RegExp(v.replace(/^\//, "")).test(c.name),
    id: (c, v) => c.id.startsWith(v),
    ancestor: (c, v) => c.image === v || c.image.split(":")[0] === v || shortId(c.imageId ?? "") === shortId(v),
    exited: (c, v) => stateOf(c) === "exited" && c.exitCode === Number(v),
    network: (c, v) => isOn(c, v),
    volume: (c, v) => (c.mounts ?? []).some((m) => m.split(":").includes(v)),
    label: (c, v) => labels(c).some((l) => l === v || l.startsWith(`${v}=`)),
  });
  if (o.has("-l", "--latest")) list = list.slice(0, 1);
  const n = Number(o.get("-n", "--last"));
  if (n > 0) list = list.slice(0, n);

  const full = o.has("--no-trunc");
  if (o.has("-q", "--quiet")) return list.map((c) => (full ? c.id : shortId(c.id))).join("\n");
  const rows = list.map((c) => ({
    ID: full ? c.id : shortId(c.id),
    Image: c.image,
    Command: commandText(c, full),
    CreatedAt: `${c.created.slice(0, 19).replace("T", " ")} +0000 UTC`,
    RunningFor: createdText(c),
    Ports: c.status === "running" ? c.ports.map(portString).join(", ") : "",
    State: stateOf(c),
    Status: statusText(c),
    Size: "1.09kB (virtual 187MB)",
    Names: c.name,
    Labels: labels(c).join(","),
    Mounts: (c.mounts ?? []).map((m) => m.split(":")[0]).join(","),
    Networks: attachments(c).map((a) => a.name).join(","),
  }));
  return formatRows(o.get("--format") ?? "table {{.ID}}\t{{.Image}}\t{{.Command}}\t{{.RunningFor}}\t{{.Status}}\t{{.Ports}}\t{{.Names}}", rows, PS_HEADERS);
};

// ---- start / stop / restart / kill / rm --------------------------------------

/** Run `fn` on each named container, printing its name or its error, like Docker. */
const eachContainer = (
  cmd: string,
  usage: string,
  args: string[],
  engine: DockerEngine,
  spec: { bool?: string[]; value?: string[] },
  fn: (c: DockerContainer, o: ReturnType<typeof parseOptions>) => string | null
): DockerOutput => {
  const o = parseOptions(cmd, args, spec);
  requireArgs(cmd, o.positional, 1, usage);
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
  const o = parseOptions("start", args, { bool: ["-a", "--attach", "-i", "--interactive"] });
  requireArgs("start", o.positional, 1, "docker start [OPTIONS] CONTAINER [CONTAINER...]");
  const watching = o.has("-a", "--attach", "-i", "--interactive");
  const failed: string[] = [];
  let status = 0;
  for (const ref of o.positional) {
    const c = findContainer(engine, ref);
    const running = c && engine.processes.get(c.id);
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

const DEAF = "(this program does not listen to the stop signal, so a real Docker waits 10 seconds here and then kills it: exit code 137)";

export const stop: DockerCommandFunction = (args, engine) => {
  let deaf = false;
  const reply = eachContainer("stop", "docker stop [OPTIONS] CONTAINER [CONTAINER...]", args, engine, { value: ["-t", "--time", "-s", "--signal"] }, (c) => {
    if (isUp(c) && !stopContainer(engine, c.id)) deaf = true;
    return null;
  });
  return { ...reply, note: deaf ? DEAF : undefined };
};

export const kill: DockerCommandFunction = (args, engine) =>
  eachContainer("kill", "docker kill [OPTIONS] CONTAINER [CONTAINER...]", args, engine, { value: ["-s", "--signal"] }, (c, o) => {
    if (c.status !== "running") return `Error response from daemon: cannot kill container: ${c.name}: container ${c.id} is not running`;
    stopContainer(engine, c.id, (o.get("-s", "--signal") ?? "KILL").toUpperCase().replace(/^SIG/, "").replace(/^9$/, "KILL"));
    return null;
  });

export const restart: DockerCommandFunction = (args, engine) =>
  eachContainer("restart", "docker restart [OPTIONS] CONTAINER [CONTAINER...]", args, engine, { value: ["-t", "--time", "-s", "--signal"] }, (c) => {
    // --rm must not take it away in between.
    engine.update(c.id, { autoRemove: undefined });
    if (c.status === "running") stopContainer(engine, c.id);
    engine.update(c.id, { autoRemove: c.autoRemove });
    const process = startContainer(engine, engine.containers.find((o) => o.id === c.id)!);
    if ("problem" in process) return process.problem;
    process.step();
    return null;
  });

export const rm: DockerCommandFunction = (args, engine) =>
  eachContainer("rm", "docker rm [OPTIONS] CONTAINER [CONTAINER...]", args, engine, { bool: ["-f", "--force", "-v", "--volumes", "-l", "--link"] }, (c, o) => {
    if (c.status === "running" && !o.has("-f", "--force")) {
      return `Error response from daemon: cannot remove container "/${c.name}": container is running: stop the container before removing or force remove`;
    }
    forget(engine, c.id);
    if (o.has("-v", "--volumes")) engine.removeAnonymousVolumes(c);
    return null;
  });

export const containerPrune = pruneCommand(
  "container prune",
  [],
  () => "WARNING! This will remove all stopped containers.",
  (engine) => {
    const gone = engine.containers.filter((c) => c.status !== "running" && !c.restarting);
    gone.forEach((c) => forget(engine, c.id));
    const body = gone.length ? `Deleted Containers:\n${gone.map((c) => c.id).join("\n")}\n\n` : "";
    return `${body}Total reclaimed space: ${gone.length ? `${gone.length * 1093}B` : "0B"}`;
  }
);

// ---- logs / exec ----------------------------------------------------------------

export const logs: DockerCommandFunction = function* (args, engine, { io }) {
  const o = parseOptions("logs", args, { bool: ["-f", "--follow", "-t", "--timestamps", "--details"], value: ["-n", "--tail", "--since", "--until"] });
  requireArgs("logs", o.positional, 1, "docker logs [OPTIONS] CONTAINER", true);
  const c = requireContainer(engine, o.positional[0]);
  const show = (list: LogEntry[]) => {
    for (const l of list) {
      const time = o.has("-t", "--timestamps") ? `${new Date(l.at).toISOString().replace("Z", "000000Z")} ` : "";
      const line = rawText(time + l.text, "output");
      if (l.err) io.err.write({ ...line, info: true });
      else io.out.write(line);
    }
  };
  // The list changes while we look at it: old lines leave it, and the last one can grow.
  const all = c.logs ?? [];
  const tail = o.get("-n", "--tail");
  const wanted = tail === undefined || tail === "all" ? all.length : Number(tail);
  if (!(wanted >= 0)) fail(`Error response from daemon: invalid tail: ${tail}`);
  show(all.slice(Math.max(0, all.length - wanted)));
  if (!o.has("-f", "--follow")) return 0;
  let last = all[all.length - 1];
  while (engine.processes.has(c.id)) {
    yield { wait: 200 };
    const now = engine.containers.find((x) => x.id === c.id)?.logs ?? all;
    const fresh = now.slice(last ? now.indexOf(last) + 1 : 0);
    show(fresh);
    last = now[now.length - 1] ?? last;
  }
  return 0;
};

export const exec: DockerCommandFunction = function* (args, engine, { io, session: client }) {
  const o = parseOptions("exec", args, {
    bool: ["-i", "--interactive", "-t", "--tty", "-d", "--detach", "--privileged"],
    value: ["-e", "--env", "-u", "--user", "-w", "--workdir", "--env-file"],
    stopAtPositional: true,
  });
  requireArgs("exec", o.positional, 2, "docker exec [OPTIONS] CONTAINER COMMAND [ARG...]");
  const [ref, ...argv] = o.positional;
  const c = requireContainer(engine, ref);
  const main = engine.processes.get(c.id) ?? fail(`Error response from daemon: container ${c.id} is not running`);
  const keyboard = o.has("-i", "--interactive");
  const tty = o.has("-t", "--tty");
  if (tty && io.in) fail("the input device is not a TTY");
  const cwd = o.get("-w", "--workdir");
  if (cwd && !main.session.isDirectory(cwd)) fail(`OCI runtime exec failed: exec failed: unable to start container process: chdir to cwd ("${cwd}") set in config.json failed: no such file or directory: unknown`);
  const session = openSession(engine, c, argv, main.session.machine, { user: o.get("-u", "--user"), env: readEnv(o.all("-e", "--env"), o.all("--env-file"), client), cwd, tty, size: client.size });
  main.guests.add(session);
  try {
    const problem = cannotStart(session, argv);
    if (problem) {
      const hint = noShellNote(problem.reason) ?? session.hintFor(argv[0]);
      io.write([err(`OCI runtime exec failed: exec failed: unable to start container process: ${problem.reason}: unknown`), ...(hint ? [note(hint)] : [])]);
      return problem.code;
    }
    if (opensShell(argv) && tty && keyboard && !o.has("-d", "--detach")) {
      yield { attach: session };
      return session.lastExit;
    }
    const detached = o.has("-d", "--detach");
    const shell = new Interpreter(session, detached ? nowhere : io.interpreter.screen);
    const inner = detached ? { in: new Input(""), out: nowhere, err: nowhere } : { in: keyboard ? io.in : new Input(""), out: io.out, err: io.err };
    const body = shell.isolated(() => shell.call(argv, inner, { functions: false }), inner);
    if (!detached) return yield* body;
    main.session.startJob(argv.join(" "), body);
    main.session.jobs.arm();
    return 0;
  } finally {
    main.guests.delete(session);
    session.close();
  }
};

// ---- inspect / stats / port / commit -----------------------------------------

export const containerJson = (engine: DockerEngine, c: DockerContainer) => {
  const { config } = detailsOf(engine, c.imageId, c.image);
  const argv = argvOf(engine, c);
  const [path, ...cmdArgs] = argv;
  const nets = attachments(c);
  const onBridge = nets.some((n) => n.name === "bridge");
  const ports = Object.fromEntries(
    c.ports.map((p) => [`${p.split(":")[1]}/tcp`, c.status === "running" ? [{ HostIp: "0.0.0.0", HostPort: p.split(":")[0] }] : null])
  );
  return {
    Id: c.id,
    Created: c.created,
    Path: path,
    Args: cmdArgs,
    State: {
      Status: stateOf(c),
      Running: c.status === "running",
      Paused: false,
      Restarting: !!c.restarting,
      ExitCode: c.status === "stopped" ? c.exitCode ?? 0 : 0,
      StartedAt: c.startedAt ?? "0001-01-01T00:00:00Z",
      FinishedAt: c.finishedAt ?? "0001-01-01T00:00:00Z",
    },
    Image: c.imageId ?? "",
    Name: `/${c.name}`,
    RestartCount: c.restarts ?? 0,
    HostConfig: {
      Binds: c.mounts?.length ? c.mounts : null,
      NetworkMode: nets[0].name === "bridge" ? "default" : nets[0].name,
      PortBindings: Object.fromEntries(c.ports.map((p) => [`${p.split(":")[1]}/tcp`, [{ HostIp: "", HostPort: p.split(":")[0] }]])),
      RestartPolicy: { Name: (c.restart ?? "no").split(":")[0], MaximumRetryCount: Number(c.restart?.split(":")[1] ?? 0) },
      AutoRemove: !!c.autoRemove,
      Links: c.links?.length ? c.links.map((l) => `/${l.split(":")[0]}:/${c.name}/${l.split(":")[1] ?? l.split(":")[0]}`) : null,
    },
    Mounts: (c.mounts ?? []).map(parseMount).map(({ source, target, readOnly, isVolume }) =>
      isVolume
        ? { Type: "volume", Name: source, Source: volumePath(source), Destination: target, Driver: "local", RW: !readOnly }
        : { Type: "bind", Source: source, Destination: target, RW: !readOnly }
    ),
    Config: {
      Hostname: c.hostname ?? shortId(c.id),
      User: c.user ?? config.user,
      Tty: !!c.tty,
      OpenStdin: !!c.stdin,
      Env: [...(c.env ?? []), ...config.env],
      Cmd: argv.slice(config.entrypoint.length),
      Image: c.image,
      Labels: c.labels ?? {},
      WorkingDir: c.workdir ?? config.workdir,
      Entrypoint: config.entrypoint.length > 0 ? config.entrypoint : null,
    },
    NetworkSettings: {
      Ports: ports,
      IPAddress: onBridge ? containerIp(c, "bridge") : "",
      Gateway: onBridge && c.status === "running" ? `${subnetOf(engine, "bridge")}.0.1` : "",
      Networks: Object.fromEntries(
        nets.map(({ name, aliases }) => {
          const ip = containerIp(c, name);
          return [
            name,
            {
              NetworkID: engine.networks.find((n) => n.name === name)?.id ?? "",
              Gateway: ip ? `${subnetOf(engine, name)}.0.1` : "",
              IPAddress: ip,
              MacAddress: macOf(ip),
              Aliases: name === "bridge" ? null : [...(aliases ?? []), c.name, shortId(c.id)],
            },
          ];
        })
      ),
    },
  };
};

const STATS_HEADERS = { ID: "CONTAINER ID", Container: "CONTAINER", Name: "NAME", CPUPerc: "CPU %", MemUsage: "MEM USAGE / LIMIT", MemPerc: "MEM %", NetIO: "NET I/O", BlockIO: "BLOCK I/O", PIDs: "PIDS" };

/** Use of a container at a moment: a base of its own that moves a little. */
const statsOf = (engine: DockerEngine, c: DockerContainer, at: number) => {
  const on = c.status === "running";
  const n = (k: string, moving = false) => noise(c.id + k + (moving ? at : ""));
  const mem = on ? 4 + n("mem") * 60 + n("mem", true) * 0.4 : 0;
  const up = (Date.now() - Date.parse(c.startedAt ?? "")) / 1000 || 0;
  return {
    ID: shortId(c.id),
    Container: shortId(c.id),
    Name: c.name,
    CPUPerc: on ? `${(n("cpu") * 0.4 + n("cpu", true) * 0.3).toFixed(2)}%` : "0.00%",
    MemUsage: on ? `${mem.toFixed(2)}MiB / 7.63GiB` : "0B / 0B",
    MemPerc: on ? `${((mem / 7813) * 100).toFixed(2)}%` : "0.00%",
    NetIO: on ? `${(1 + n("rx") + up * 0.02).toFixed(2)}kB / ${Math.floor(n("tx") * 400)}B` : "0B / 0B",
    BlockIO: on ? `${(n("blk") * 10).toFixed(1)}MB / 0B` : "0B / 0B",
    PIDs: on ? String(engine.processes.get(c.id)?.session.machine.list().length ?? 1) : "0",
  };
};

export const stats: DockerCommandFunction = function* (args, engine, { io }) {
  const o = parseOptions("stats", args, { bool: ["-a", "--all", "--no-stream", "--no-trunc"], value: ["--format"] });
  const wanted = o.positional.map((ref) => requireContainer(engine, ref).id);
  const show = () => {
    const list = engine.containers.filter((c) => (wanted.length > 0 ? wanted.includes(c.id) : o.has("-a", "--all") || c.status === "running"));
    return formatRows(o.get("--format") ?? "table {{.ID}}\t{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.NetIO}}\t{{.BlockIO}}\t{{.PIDs}}", list.map((c) => statsOf(engine, c, Math.floor(Date.now() / 1000))), STATS_HEADERS);
  };
  if (o.has("--no-stream") || !io.interpreter.isLive(io)) {
    io.write([out(show())]);
    return 0;
  }
  // The table stays in its place: each round clears the screen and draws it again.
  for (;;) {
    io.write([rawText(`\x1b[2J\x1b[H${show()}\n`)]);
    yield { wait: 1000 };
  }
};

export const port: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("port", args, {});
  requireArgs("port", o.positional, 1, "docker port CONTAINER [PRIVATE_PORT[/PROTO]]");
  const c = requireContainer(engine, o.positional[0]);
  if (c.status !== "running") return "";
  const want = o.positional[1]?.replace(/\/tcp$/, "");
  return c.ports
    .filter((p) => !want || p.split(":")[1] === want)
    .map((p) => (want ? `0.0.0.0:${p.split(":")[0]}` : `${p.split(":")[1]}/tcp -> 0.0.0.0:${p.split(":")[0]}`))
    .join("\n");
};

export const commit: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("commit", args, { bool: ["-p", "--pause"], value: ["-a", "--author", "-m", "--message", "-c", "--change"] });
  requireArgs("commit", o.positional, 1, "docker commit [OPTIONS] CONTAINER [REPOSITORY[:TAG]]");
  const c = requireContainer(engine, o.positional[0]);
  const image = detailsOf(engine, c.imageId, c.image);
  const r = o.positional[1] ? parseRef(o.positional[1]) : { repository: "<none>", tag: "<none>" };
  const id = `sha256:${stableId(c.id + now())}`;
  const config = { ...image.config, env: [...image.config.env, ...(c.env ?? [])], workdir: c.workdir ?? image.config.workdir, user: c.user ?? image.config.user };
  if (c.argv) Object.assign(config, { cmd: c.argv.slice(image.config.entrypoint.length) });
  engine.contents = { ...engine.contents, [id]: { base: image.base, tag: image.tag, changes: layerOf(image, filesOf(engine, c)), config } };
  engine.setImages([
    ...engine.images.filter((i) => !(i.repository === r.repository && i.tag === r.tag && r.repository !== "<none>")),
    { id, ...r, size: engine.images.find((i) => i.id === c.imageId)?.size ?? image.spec.size, created: now() },
  ]);
  return id;
};

// ---- Looking inside, and small changes ----------------------------------------

export const top: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("top", args, { stopAtPositional: true });
  requireArgs("top", o.positional, 1, "docker top CONTAINER [ps OPTIONS]");
  const c = requireContainer(engine, o.positional[0]);
  const process = engine.processes.get(c.id) ?? fail(`Error response from daemon: container ${c.id} is not running`);
  // The host sees the same processes with other numbers.
  const first = 4000 + Math.floor(noise(c.id) * 2000);
  const time = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
  return table(["UID", "PID", "PPID", "C", "STIME", "TTY", "TIME", "CMD"], process.session.machine.list().map((p) => [p.user, String(first + p.pid), String(p.ppid === 0 ? first - 20 : first + p.ppid), "0", time(p.started), c.tty ? p.tty : "?", "00:00:00", p.command]));
};

export const diff: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("diff", args, {});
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
  const o = parseOptions("rename", args, {});
  requireArgs("rename", o.positional, 2, "docker rename CONTAINER NEW_NAME", true);
  const c = requireContainer(engine, o.positional[0]);
  const name = o.positional[1];
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) fail(`Error response from daemon: Invalid container name (${name}), only [a-zA-Z0-9][a-zA-Z0-9_.-] are allowed`);
  const clash = engine.containers.find((x) => x.name === name);
  if (clash) fail(`Error response from daemon: Error when allocating new name: Conflict. The container name "/${name}" is already in use by container "${clash.id}". You have to remove (or rename) that container to be able to reuse that name.`);
  engine.update(c.id, { name });
  return "";
};

/** `docker wait`: until they end, and then their exit status. */
export const wait: DockerCommandFunction = function* (args, engine, { io }) {
  const o = parseOptions("wait", args, {});
  requireArgs("wait", o.positional, 1, "docker wait CONTAINER [CONTAINER...]");
  for (const c of o.positional.map((ref) => requireContainer(engine, ref))) {
    const process = engine.processes.get(c.id);
    while (process && process.code === undefined) yield { wait: 200 };
    io.write([out(String(process?.code ?? c.exitCode ?? 0))]);
  }
  return 0;
};

/** `docker cp`: between the host and a container, running or not. */
export const cp: DockerCommandFunction = (args, engine, { session }) => {
  const o = parseOptions("cp", args, { bool: ["-a", "--archive", "-L", "--follow-link", "-q", "--quiet"] });
  requireArgs("cp", o.positional, 2, "docker cp [OPTIONS] CONTAINER:SRC_PATH DEST_PATH|-", true);
  const side = (spec: string) => {
    const m = spec.match(/^([^/.:][^:]*):(.*)$/);
    if (!m) return { fs: session.vfs, path: session.resolvePath(spec), inside: false, given: spec };
    const c = requireContainer(engine, m[1]);
    return { fs: filesOf(engine, c), path: `/${m[2]}`.replace(/\/+/g, "/").replace(/(.)\/$/, "$1"), inside: true, given: m[2], container: c };
  };
  const [from, to] = o.positional.map(side);
  if (from.inside === to.inside) fail(from.inside ? "copying between containers is not supported" : "must specify at least one container source");
  // DIR/. means what is in it.
  const contents = from.given.endsWith("/.");
  const named = contents ? from.path.replace(/\/\.$/, "") || "/" : from.path;
  // A link is copied as a link, unless they ask for what it leads to.
  const source = (contents || o.has("-L", "--follow-link") ? from.fs.resolve(named) : null) ?? named;
  const item = from.fs.getItem(source);
  if (!item) return fail(from.inside ? `Error response from daemon: Could not find the file ${from.path} in container ${from.container!.name}` : `lstat ${from.path}: no such file or directory`);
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
