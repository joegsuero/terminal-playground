/**
 * Container commands: run, create, ps, start, stop, restart, kill, rm, logs,
 * exec, inspect, stats, commit, port and container prune.
 */
import type { DockerEngine } from "@/lib/DockerEngine";
import type { DockerContainer, DockerImage } from "@/types/types";
import { HELLO } from "./catalog";
import { runInContainer, splitWords } from "./containerShell";
import { ensureImage } from "./images";
import {
  DockerCommandFunction,
  DockerOutput,
  ago,
  confirm,
  containerIp,
  fail,
  findContainer,
  humanSince,
  infoForImage,
  newId,
  noise,
  parseOptions,
  portString,
  parseRef,
  randomName,
  requireArgs,
  requireContainer,
  shortId,
  stableId,
  subnetOf,
  table,
} from "./util";

const SHELLS = ["bash", "sh", "/bin/bash", "/bin/sh", "ash", "/bin/ash", "zsh"];
const now = () => new Date().toISOString();

const quoteWord = (w: string) => (/[\s"'$]/.test(w) ? `'${w}'` : w);

// ---- State changes ------------------------------------------------------------

/** "8080:80", "127.0.0.1:8080:80/tcp", "80" -> "HOST:CONTAINER". */
const normalizePort = (spec: string, engine: DockerEngine): string => {
  const parts = spec.replace(/\/(tcp|udp)$/, "").split(":");
  const container = parts[parts.length - 1];
  const host = parts.length >= 2 ? parts[parts.length - 2] : String(32768 + Math.floor(noise(spec + engine.containers.length) * 1000));
  if (!/^\d+$/.test(container) || !/^\d+$/.test(host)) fail(`docker: invalid port spec: "${spec}".\nSee 'docker run --help'.`);
  return `${host}:${container}`;
};

/** Start a container; returns the daemon's error when a host port is taken. */
const startContainer = (engine: DockerEngine, c: DockerContainer): string | null => {
  for (const p of c.ports) {
    const host = p.split(":")[0];
    const taken = engine.containers.find((o) => o.id !== c.id && o.status === "running" && o.ports.some((q) => q.split(":")[0] === host));
    if (taken) {
      return `Error response from daemon: driver failed programming external connectivity on endpoint ${c.name} (${shortId(c.id)}): Bind for 0.0.0.0:${host} failed: port is already allocated`;
    }
  }
  update(engine, c.id, { status: "running", startedAt: now(), exitCode: undefined });
  return null;
};

const update = (engine: DockerEngine, id: string, patch: Partial<DockerContainer>) => {
  engine.setContainers(engine.containers.map((c) => (c.id === id ? { ...c, ...patch } : c)));
};

/** Stop (or let exit) a container; `--rm` containers disappear. */
export const stopContainer = (engine: DockerEngine, id: string, exitCode = 0) => {
  const c = engine.containers.find((o) => o.id === id);
  if (!c) return;
  if (c.autoRemove) {
    engine.setContainers(engine.containers.filter((o) => o.id !== id));
  } else {
    update(engine, id, { status: "stopped", exitCode, finishedAt: now() });
  }
};

/** What `docker run`/`docker start` leaves the container doing. */
const behaviour = (engine: DockerEngine, c: DockerContainer, command: string[]) => {
  const info = infoForImage(engine, c.image, c.imageId);
  const cmd = command.length ? command : info.cmd.split(" ");
  const isShell = SHELLS.includes(cmd[0]);
  if (command.length && !isShell) return "oneshot" as const;
  if (isShell || info.kind === "shell") return "shell" as const;
  return info.kind === "task" ? ("task" as const) : ("service" as const);
};

/** The command the learner gave `docker run`, or [] when it uses the image default. */
const userCommand = (engine: DockerEngine, c: DockerContainer) => {
  const fallback = infoForImage(engine, c.image, c.imageId).cmd;
  return c.command && c.command !== fallback ? splitWords(c.command) : [];
};

const missingShell = (engine: DockerEngine, c: DockerContainer, cmd: string) =>
  infoForImage(engine, c.image, c.imageId).os === "alpine" && /bash$/.test(cmd);

// ---- run / create -----------------------------------------------------------

const RUN_SPEC = {
  bool: ["-d", "--detach", "-i", "--interactive", "-t", "--tty", "--rm", "-P", "--publish-all", "--privileged", "--init"],
  value: [
    "--name", "-p", "--publish", "-e", "--env", "-v", "--volume", "--network", "--net", "--link",
    "-w", "--workdir", "--restart", "-h", "--hostname", "--entrypoint", "-m", "--memory", "--cpus",
    "-u", "--user", "--env-file", "--platform", "-l", "--label", "--mount",
  ],
  stopAtPositional: true,
};

const createFrom = (cmd: "run" | "create", args: string[], engine: DockerEngine) => {
  const o = parseOptions(cmd, args, RUN_SPEC);
  requireArgs(cmd, o.positional, 1, `docker ${cmd} [OPTIONS] IMAGE [COMMAND] [ARG...]`);
  const [ref, ...command] = o.positional;

  const name = o.get("--name");
  if (name) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) fail(`docker: Error response from daemon: Invalid container name (${name}), only [a-zA-Z0-9][a-zA-Z0-9_.-] are allowed.`);
    const clash = engine.containers.find((c) => c.name === name);
    if (clash) {
      fail(`docker: Error response from daemon: Conflict. The container name "/${name}" is already in use by container "${clash.id}". You have to remove (or rename) that container to be able to reuse that name.\nSee 'docker ${cmd} --help'.`);
    }
  }
  const network = o.get("--network", "--net") ?? "bridge";
  if (!engine.networks.some((n) => n.name === network)) fail(`docker: Error response from daemon: network ${network} not found.`);
  const links = o.all("--link");
  for (const l of links) {
    const target = findContainer(engine, l.split(":")[0]);
    if (!target) fail(`docker: Error response from daemon: could not get container for ${l.split(":")[0]}: No such container: ${l.split(":")[0]}.`);
    if (target!.status !== "running") fail(`docker: Error response from daemon: Cannot link to a non running container: /${target!.name} AS /${name ?? "container"}/${l.split(":")[1] ?? target!.name}.`);
  }
  const mounts = o.all("-v", "--volume").map((v) => {
    const [src, dst] = v.split(":");
    if (!dst || !dst.startsWith("/")) fail(`docker: Error response from daemon: invalid volume specification: '${v}'.`);
    const named = !src.startsWith("/") && !src.startsWith(".") && !src.startsWith("~");
    if (named && !engine.volumes.some((x) => x.name === src)) {
      engine.volumes = [...engine.volumes, { name: src, driver: "local", createdAt: now() }];
    }
    return `${src}:${dst}`;
  });

  const pulled = ensureImage(engine, ref);
  if (!pulled.image) return { out: pulled.out.join("\n"), err: pulled.err };
  const image: DockerImage = pulled.image;
  const info = infoForImage(engine, ref, image.id);
  const ports = [
    ...o.all("-p", "--publish").map((p) => normalizePort(p, engine)),
    ...(o.has("-P", "--publish-all") && info.port ? [normalizePort(String(info.port), engine)] : []),
  ];

  const c: DockerContainer = {
    id: newId(),
    name: name ?? randomName(engine),
    image: ref,
    imageId: image.id,
    status: "created",
    ports,
    created: now(),
    command: command.length ? command.map(quoteWord).join(" ") : info.cmd,
    env: o.all("-e", "--env"),
    mounts,
    network,
    links,
    autoRemove: o.has("--rm") || undefined,
  };
  engine.setContainers([...engine.containers, c]);
  return { c, command, o, pulled: pulled.out };
};

export const create: DockerCommandFunction = (args, engine) => {
  const made = createFrom("create", args, engine);
  if (!("c" in made)) return made;
  return [...made.pulled, made.c.id].join("\n");
};

export const run: DockerCommandFunction = (args, engine): DockerOutput => {
  const made = createFrom("run", args, engine);
  if (!("c" in made)) return made;
  const { c, command, o, pulled } = made;
  const head = pulled.length ? pulled.join("\n") + "\n" : "";
  const detached = o.has("-d", "--detach");
  const interactive = o.has("-i", "--interactive");
  const kind = behaviour(engine, c, command);

  if (kind === "shell" && interactive && !detached && missingShell(engine, c, command[0] ?? "")) {
    engine.setContainers(engine.containers.filter((x) => x.id !== c.id || !c.autoRemove));
    return {
      out: head.trimEnd() || undefined,
      err: `docker: Error response from daemon: failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: exec: "${command[0]}": executable file not found in $PATH: unknown.`,
      note: "(alpine and busybox images have no bash: use sh instead)",
    };
  }

  const portError = startContainer(engine, c);
  if (portError) {
    return { out: (head + c.id).trim(), err: `docker: ${portError}.` };
  }

  if (detached) {
    if (kind !== "service") stopContainer(engine, c.id);
    return { out: head + c.id };
  }

  switch (kind) {
    case "shell":
      if (interactive) return { out: head.trimEnd() || undefined, attach: { containerId: c.id, stopOnExit: true } };
      // No terminal attached: the shell reads nothing and exits at once.
      stopContainer(engine, c.id);
      return { out: head.trimEnd() || undefined };
    case "task":
      stopContainer(engine, c.id);
      return { out: head + HELLO };
    case "oneshot": {
      const reply = runInContainer(engine, c, command.map(quoteWord).join(" "), "/");
      stopContainer(engine, c.id, reply.err ? 127 : 0);
      return { out: (head + (reply.out ?? "")).trimEnd() || undefined, err: reply.err, note: reply.note };
    }
    default: {
      const info = infoForImage(engine, c.image, c.imageId);
      return {
        out: head + info.logs(c).join("\n"),
        note: "(simulated: a real foreground container keeps this terminal busy until Ctrl+C. Here it keeps running in the background — use -d to do that on purpose)",
      };
    }
  }
};

// ---- ps -----------------------------------------------------------------------

const statusText = (c: DockerContainer) => {
  if (c.status === "running") return `Up ${humanSince(c.startedAt) ?? "2 hours"}`;
  if (c.status === "created") return "Created";
  return `Exited (${c.exitCode ?? 0}) ${c.finishedAt ? ago(c.finishedAt) : "About an hour ago"}`;
};

const createdText = (c: DockerContainer) => (humanSince(c.created) ? ago(c.created) : c.created);

const commandText = (c: DockerContainer, full: boolean) => {
  const cmd = c.command ?? "/docker-entrypoint.sh";
  return `"${!full && cmd.length > 20 ? cmd.slice(0, 19) + "…" : cmd}"`;
};

export const ps: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("ps", args, {
    bool: ["-a", "--all", "-q", "--quiet", "-l", "--latest", "-s", "--size", "--no-trunc"],
    value: ["-n", "--last", "-f", "--filter", "--format"],
  });
  if (o.get("--format")) fail("unknown flag: --format\nSee 'docker ps --help'.");
  let list = o.has("-a", "--all", "-l", "--latest") || o.get("-n", "--last") ? engine.containers : engine.containers.filter((c) => c.status === "running");
  list = [...list].reverse();
  const filter = o.get("-f", "--filter");
  if (filter) {
    const [key, value] = filter.split("=");
    if (key === "status") list = engine.containers.filter((c) => (value === "exited" ? c.status === "stopped" : c.status === value)).reverse();
    else if (key === "name") list = list.filter((c) => c.name.includes(value));
    else if (key === "ancestor") list = list.filter((c) => c.image === value || c.image.split(":")[0] === value);
  }
  if (o.has("-l", "--latest")) list = list.slice(0, 1);
  const n = Number(o.get("-n", "--last"));
  if (n > 0) list = list.slice(0, n);

  const full = o.has("--no-trunc");
  if (o.has("-q", "--quiet")) return list.map((c) => (full ? c.id : shortId(c.id))).join("\n");
  return table(
    ["CONTAINER ID", "IMAGE", "COMMAND", "CREATED", "STATUS", "PORTS", "NAMES"],
    list.map((c) => [
      full ? c.id : shortId(c.id),
      c.image,
      commandText(c, full),
      createdText(c),
      statusText(c),
      c.status === "running" ? c.ports.map(portString).join(", ") : "",
      c.name,
    ])
  );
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

export const start: DockerCommandFunction = (args, engine) =>
  eachContainer("start", "docker start [OPTIONS] CONTAINER [CONTAINER...]", args, engine, { bool: ["-a", "--attach", "-i", "--interactive"] }, (c) => {
    if (c.status === "running") return null;
    const problem = startContainer(engine, c);
    if (problem) return problem;
    // A container whose command finishes exits again right away.
    if (behaviour(engine, c, userCommand(engine, c)) !== "service") {
      stopContainer(engine, c.id);
    }
    return null;
  });

export const stop: DockerCommandFunction = (args, engine) =>
  eachContainer("stop", "docker stop [OPTIONS] CONTAINER [CONTAINER...]", args, engine, { value: ["-t", "--time", "-s", "--signal"] }, (c) => {
    if (c.status === "running") stopContainer(engine, c.id, 0);
    return null;
  });

export const kill: DockerCommandFunction = (args, engine) =>
  eachContainer("kill", "docker kill [OPTIONS] CONTAINER [CONTAINER...]", args, engine, { value: ["-s", "--signal"] }, (c) => {
    if (c.status !== "running") return `Error response from daemon: cannot kill container: ${c.name}: container ${c.id} is not running`;
    stopContainer(engine, c.id, 137);
    return null;
  });

export const restart: DockerCommandFunction = (args, engine) =>
  eachContainer("restart", "docker restart [OPTIONS] CONTAINER [CONTAINER...]", args, engine, { value: ["-t", "--time", "-s", "--signal"] }, (c) => {
    if (c.status === "running") update(engine, c.id, { status: "stopped" });
    return startContainer(engine, engine.containers.find((o) => o.id === c.id)!);
  });

export const rm: DockerCommandFunction = (args, engine) =>
  eachContainer("rm", "docker rm [OPTIONS] CONTAINER [CONTAINER...]", args, engine, { bool: ["-f", "--force", "-v", "--volumes", "-l", "--link"] }, (c, o) => {
    if (c.status === "running" && !o.has("-f", "--force")) {
      return `Error response from daemon: cannot remove container "/${c.name}": container is running: stop the container before removing or force remove`;
    }
    engine.setContainers(engine.containers.filter((x) => x.id !== c.id));
    return null;
  });

export const containerPrune: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("container prune", args, { bool: ["-f", "--force"] });
  const { prefix, note } = confirm(o.has("-f", "--force"), "WARNING! This will remove all stopped containers.");
  const gone = engine.containers.filter((c) => c.status !== "running");
  engine.setContainers(engine.containers.filter((c) => c.status === "running"));
  const body = gone.length ? `Deleted Containers:\n${gone.map((c) => c.id).join("\n")}\n\n` : "";
  return { out: `${prefix}${body}Total reclaimed space: ${gone.length ? `${gone.length * 1093}B` : "0B"}`, note };
};

// ---- logs / exec ----------------------------------------------------------------

export const logs: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("logs", args, { bool: ["-f", "--follow", "-t", "--timestamps", "--details"], value: ["-n", "--tail", "--since", "--until"] });
  requireArgs("logs", o.positional, 1, "docker logs [OPTIONS] CONTAINER", true);
  const c = requireContainer(engine, o.positional[0]);
  const info = infoForImage(engine, c.image, c.imageId);
  const kind = behaviour(engine, c, userCommand(engine, c));
  let lines = c.status === "created" ? [] : kind === "task" ? HELLO.split("\n") : kind === "service" ? info.logs(c) : [];
  const tail = o.get("-n", "--tail");
  if (tail && tail !== "all" && Number(tail) >= 0) lines = lines.slice(Math.max(0, lines.length - Number(tail)));
  if (o.has("-t", "--timestamps")) {
    const t0 = Date.parse(c.startedAt ?? c.created) || Date.now();
    lines = lines.map((l, i) => `${new Date(t0 + i * 37).toISOString().replace("Z", "000000Z")} ${l}`);
  }
  const follow = o.has("-f", "--follow");
  return {
    out: lines.join("\n") || undefined,
    note: follow ? "(simulated: -f would keep printing new lines until Ctrl+C)" : undefined,
  };
};

export const exec: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("exec", args, {
    bool: ["-i", "--interactive", "-t", "--tty", "-d", "--detach", "--privileged"],
    value: ["-e", "--env", "-u", "--user", "-w", "--workdir", "--env-file"],
    stopAtPositional: true,
  });
  requireArgs("exec", o.positional, 2, "docker exec [OPTIONS] CONTAINER COMMAND [ARG...]");
  const [ref, ...command] = o.positional;
  const c = requireContainer(engine, ref);
  if (c.status !== "running") fail(`Error response from daemon: container ${c.id} is not running`);
  if (missingShell(engine, c, command[0])) {
    return {
      err: `OCI runtime exec failed: exec failed: unable to start container process: exec: "${command[0]}": executable file not found in $PATH: unknown`,
      note: "(alpine and busybox images have no bash: use sh instead)",
    };
  }
  if (SHELLS.includes(command[0])) {
    if (o.has("-i", "--interactive")) return { attach: { containerId: c.id, stopOnExit: false } };
    return {};
  }
  const reply = runInContainer(engine, c, command.map(quoteWord).join(" "), o.get("-w", "--workdir") ?? "/");
  return { out: reply.out, err: reply.err, note: reply.note };
};

// ---- inspect / stats / port / commit -----------------------------------------

export const containerJson = (engine: DockerEngine, c: DockerContainer) => {
  const info = infoForImage(engine, c.image, c.imageId);
  const [path, ...cmdArgs] = (c.command ?? info.cmd).split(" ");
  const ip = containerIp(engine, c);
  const net = c.network ?? "bridge";
  const subnet = subnetOf(engine, net);
  const ports = Object.fromEntries(
    c.ports.map((p) => [`${p.split(":")[1]}/tcp`, c.status === "running" ? [{ HostIp: "0.0.0.0", HostPort: p.split(":")[0] }] : null])
  );
  return {
    Id: c.id,
    Created: c.created,
    Path: path,
    Args: cmdArgs,
    State: {
      Status: c.status === "stopped" ? "exited" : c.status,
      Running: c.status === "running",
      Paused: false,
      Restarting: false,
      ExitCode: c.status === "stopped" ? c.exitCode ?? 0 : 0,
      StartedAt: c.startedAt ?? "0001-01-01T00:00:00Z",
      FinishedAt: c.finishedAt ?? "0001-01-01T00:00:00Z",
    },
    Image: c.imageId ?? "",
    Name: `/${c.name}`,
    HostConfig: {
      Binds: c.mounts?.length ? c.mounts : null,
      NetworkMode: net === "bridge" ? "default" : net,
      PortBindings: Object.fromEntries(c.ports.map((p) => [`${p.split(":")[1]}/tcp`, [{ HostIp: "", HostPort: p.split(":")[0] }]])),
      AutoRemove: !!c.autoRemove,
      Links: c.links?.length ? c.links.map((l) => `/${l.split(":")[0]}:/${c.name}/${l.split(":")[1] ?? l.split(":")[0]}`) : null,
    },
    Mounts: (c.mounts ?? []).map((m) => {
      const [src, dst] = m.split(":");
      const named = !src.startsWith("/") && !src.startsWith(".");
      return named
        ? { Type: "volume", Name: src, Source: `/var/lib/docker/volumes/${src}/_data`, Destination: dst, Driver: "local", RW: true }
        : { Type: "bind", Source: src, Destination: dst, RW: true };
    }),
    Config: {
      Hostname: shortId(c.id),
      Env: [...(c.env ?? []), "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"],
      Cmd: (c.command ?? info.cmd).split(" "),
      Image: c.image,
    },
    NetworkSettings: {
      Ports: ports,
      IPAddress: net === "bridge" ? ip : "",
      Gateway: net === "bridge" && ip ? `${subnet}.0.1` : "",
      Networks: {
        [net]: {
          NetworkID: engine.networks.find((n) => n.name === net)?.id ?? "",
          Gateway: ip && subnet ? `${subnet}.0.1` : "",
          IPAddress: ip,
          MacAddress: ip ? `02:42:ac:${ip.split(".").slice(1).map((n) => Number(n).toString(16).padStart(2, "0")).join(":")}` : "",
          Aliases: net === "bridge" ? null : [c.name, shortId(c.id)],
        },
      },
    },
  };
};

export const stats: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("stats", args, { bool: ["-a", "--all", "--no-stream", "--no-trunc"], value: ["--format"] });
  if (o.get("--format")) fail("unknown flag: --format\nSee 'docker stats --help'.");
  let list = o.has("-a", "--all") ? engine.containers : engine.containers.filter((c) => c.status === "running");
  if (o.positional.length) list = o.positional.map((ref) => requireContainer(engine, ref));
  const rows = list.map((c) => {
    const on = c.status === "running";
    const n = (k: string) => noise(c.id + k);
    const mem = on ? 4 + n("mem") * 60 : 0;
    return [
      shortId(c.id),
      c.name,
      on ? `${(n("cpu") * 3).toFixed(2)}%` : "0.00%",
      on ? `${mem.toFixed(2)}MiB / 7.63GiB` : "0B / 0B",
      on ? `${((mem / 7813) * 100).toFixed(2)}%` : "0.00%",
      on ? `${(1 + n("rx") * 20).toFixed(1)}kB / ${(n("tx") * 5).toFixed(0)}B` : "0B / 0B",
      on ? `${(n("blk") * 10).toFixed(1)}MB / 0B` : "0B / 0B",
      on ? String(1 + Math.floor(n("pids") * 8)) : "0",
    ];
  });
  return {
    out: table(["CONTAINER ID", "NAME", "CPU %", "MEM USAGE / LIMIT", "MEM %", "NET I/O", "BLOCK I/O", "PIDS"], rows),
    note: o.has("--no-stream") ? undefined : "(simulated: docker stats keeps refreshing this table until Ctrl+C — --no-stream prints it once)",
  };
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
  const source = engine.images.find((i) => i.id === c.imageId);
  const target = o.positional[1];
  const r = target ? parseRef(target) : { repository: "<none>", tag: "<none>" };
  const id = `sha256:${stableId(c.id + now())}`;
  const base = source?.base ?? source?.repository ?? c.image.split(":")[0];
  engine.setImages([
    ...engine.images.filter((i) => !(i.repository === r.repository && i.tag === r.tag && r.repository !== "<none>")),
    { id, ...r, base, size: source?.size ?? "128MB", created: now() },
  ]);
  return id;
};

