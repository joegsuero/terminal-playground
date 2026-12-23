/** `docker --help`, `version`, `info`, `system …` and the generic `inspect`. */
import type { DockerEngine } from "@/lib/DockerEngine";
import type { DockerContainer, DockerImage } from "@/types/types";
import { cacheRecords, cacheTable, pruneCache } from "./builder";
import { commandText, containerJson, createdText, isUp, statusText } from "./containers";
import { events } from "./events";
import { imageJson, pruneImages } from "./images";
import { findNetwork, networkJson, pruneNetworks, pruneVolumes, volumeJson, volumeSize, volumeUsers } from "./objects";
import { sizesOf } from "./ps";
import { HUB } from "./registry";
import { forget } from "./runtime";
import { CPUS, TOTAL_MEMORY } from "./runOptions";
import { applyFormat, formatRows } from "./template";
import { describe, GROUPS, usageFor } from "./usage";
import {
  ago,
  DockerCommandFunction,
  fail,
  findContainer,
  findImage,
  formatBinary,
  formatSize,
  group,
  parseRef,
  parseSize,
  pruneCommand,
  readOptions,
  refString,
  requireArgs,
  shortId,
  table,
} from "./util";

const VERSION = "27.3.1";
export const VERSION_LINE = `Docker version ${VERSION}, build ce12230`;

const COMMON = ["run", "exec", "ps", "build", "pull", "push", "images", "login", "logout", "search", "version", "info"];
const COMMANDS = "attach commit cp create diff events export history import inspect kill load logs pause port rename restart rm rmi save start stats stop tag top unpause update wait".split(" ");
const row = (name: string, about: string) => `  ${name.padEnd(11)} ${about}`;

export const HELP = `Usage:  docker [OPTIONS] COMMAND

A self-sufficient runtime for containers (simulated in your browser)

Common Commands:
${COMMON.map((c) => row(c, c === "build" ? "Build an image from a Dockerfile" : describe(c))).join("\n")}

Management Commands:
${[...Object.keys(GROUPS), "compose"].sort().map((g) => row(g + (g === "compose" || g === "buildx" ? "*" : ""), g === "compose" ? "Docker Compose" : g === "buildx" ? "Docker Buildx" : GROUPS[g].split("\n")[0])).join("\n")}

Commands:
${COMMANDS.map((c) => row(c, describe(c))).join("\n")}

Global Options:
      --config string      Location of client config files (default "/home/user/.docker")
  -c, --context string     Name of the context to use to connect to the daemon
  -D, --debug              Enable debug mode
  -H, --host list          Daemon socket to connect to
  -l, --log-level string   Set the logging level ("debug", "info", "warn", "error", "fatal") (default "info")
  -v, --version            Print version information and quit

Run 'docker COMMAND --help' for more information on a command.

For more help on how to use Docker, head to https://docs.docker.com/go/guides/`;

// ---- version and info -------------------------------------------------------------

const BUILT = "Fri Sep 20 11:40:59 2024";
const COMPONENTS: [name: string, version: string, commit: string][] = [
  ["containerd", "1.7.22", "7f7fdf5fed64eb6a7caf99b3e12efcf9d60e311c"],
  ["runc", "1.1.14", "v1.1.14-0-g2c9f560"],
  ["docker-init", "0.19.0", "de40ad0"],
];

export const version: DockerCommandFunction = (args) => {
  const format = readOptions("version", args).get("-f", "--format");
  if (format) {
    const common = { Version: VERSION, ApiVersion: "1.47", GoVersion: "go1.22.7", Os: "linux", Arch: "amd64" };
    const client = { Platform: { Name: "Docker Engine - Community" }, ...common, DefaultAPIVersion: "1.47", GitCommit: "ce12230", BuildTime: BUILT, Context: "default" };
    const server = {
      Platform: { Name: "Docker Engine - Community" },
      Components: [{ Name: "Engine", Version: VERSION }, ...COMPONENTS.map(([Name, Version, GitCommit]) => ({ Name, Version, Details: { GitCommit } }))],
      ...common, MinAPIVersion: "1.24", GitCommit: "41ca978", KernelVersion: "6.5.0-playground", BuildTime: "2024-09-20T11:40:59.000000000+00:00",
    };
    return applyFormat(format, { Client: client, Server: server }, true);
  }
  return `Client: Docker Engine - Community
 Version:           ${VERSION}
 API version:       1.47
 Go version:        go1.22.7
 Git commit:        ce12230
 Built:             ${BUILT}
 OS/Arch:           linux/amd64
 Context:           default

Server: Docker Engine - Community
 Engine:
  Version:          ${VERSION}
  API version:      1.47 (minimum version 1.24)
  Go version:       go1.22.7
  Git commit:       41ca978
  Built:            ${BUILT}
  OS/Arch:          linux/amd64
  Experimental:     false
${COMPONENTS.map(([name, v, commit]) => ` ${name}:\n  Version:          ${v}\n  GitCommit:        ${commit}`).join("\n")}`;
};

export const info: DockerCommandFunction = (args, engine) => {
  const format = readOptions("info", args).get("-f", "--format");
  const running = engine.containers.filter((c) => c.status === "running" && !c.paused).length;
  const paused = engine.containers.filter((c) => c.paused).length;
  const facts = {
    Containers: engine.containers.length,
    ContainersRunning: running,
    ContainersPaused: paused,
    ContainersStopped: engine.containers.length - running - paused,
    Images: new Set(engine.images.map((i) => i.id)).size,
    Driver: "overlay2",
    LoggingDriver: "json-file",
    CgroupDriver: "systemd",
    CgroupVersion: "2",
    KernelVersion: "6.5.0-playground",
    OperatingSystem: "Terminal Playground (simulated in your browser)",
    OSType: "linux",
    Architecture: "x86_64",
    IndexServerAddress: HUB,
    NCPU: CPUS,
    MemTotal: TOTAL_MEMORY,
    DockerRootDir: "/var/lib/docker",
    Name: "docker-playground",
    ServerVersion: VERSION,
    DefaultRuntime: "runc",
    Swarm: { LocalNodeState: "inactive" },
  };
  if (format) return applyFormat(format, facts, true);
  const user = engine.logins[HUB];
  return `Client: Docker Engine - Community
 Version:    ${VERSION}
 Context:    default
 Debug Mode: false
 Plugins:
  buildx: Docker Buildx (Docker Inc.)
    Version:  v0.17.1
    Path:     /usr/libexec/docker/cli-plugins/docker-buildx
  compose: Docker Compose (Docker Inc.)
    Version:  v2.29.7
    Path:     /usr/libexec/docker/cli-plugins/docker-compose

Server:
 Containers: ${facts.Containers}
  Running: ${running}
  Paused: ${paused}
  Stopped: ${facts.ContainersStopped}
 Images: ${facts.Images}
 Server Version: ${VERSION}
 Storage Driver: overlay2
  Backing Filesystem: extfs
  Supports d_type: true
  Using metacopy: false
  Native Overlay Diff: true
  userxattr: false
 Logging Driver: json-file
 Cgroup Driver: systemd
 Cgroup Version: 2
 Plugins:
  Volume: local
  Network: bridge host ipvlan macvlan null overlay
  Log: json-file local none
 Swarm: inactive
 Runtimes: io.containerd.runc.v2 runc
 Default Runtime: runc
 Init Binary: docker-init
 containerd version: ${COMPONENTS[0][2]}
 runc version: ${COMPONENTS[1][2]}
 init version: ${COMPONENTS[2][2]}
 Kernel Version: ${facts.KernelVersion}
 Operating System: ${facts.OperatingSystem}
 OSType: linux
 Architecture: x86_64
 CPUs: ${CPUS}
 Total Memory: ${formatBinary(TOTAL_MEMORY)}
 Name: ${facts.Name}
 Docker Root Dir: ${facts.DockerRootDir}
 Debug Mode: false${user ? `\n Username: ${user}` : ""}
 Experimental: false
 Insecure Registries:
  127.0.0.0/8
 Live Restore Enabled: false`;
};

// ---- inspect --------------------------------------------------------------------

/** What each kind of thing looks like, or undefined when there is none with that name. */
const LOOK: Record<string, (engine: DockerEngine, ref: string, size: boolean) => unknown> = {
  container: (engine, ref, size) => {
    const c = findContainer(engine, ref);
    return c && containerJson(engine, c, size);
  },
  image: (engine, ref) => {
    const i = findImage(engine, ref);
    return i && imageJson(engine, i);
  },
  network: (engine, ref) => {
    const n = findNetwork(engine, ref);
    return n && networkJson(engine, n);
  },
  volume: (engine, ref) => {
    const v = engine.volumes.find((x) => x.name === ref);
    return v && volumeJson(v);
  },
};

const inspectWith = (cmd: string, args: string[], engine: DockerEngine, type: string | undefined, missing: (ref: string) => string) => {
  const o = readOptions(cmd, args);
  requireArgs(cmd, o.positional, 1, USAGES[cmd]);
  const kind = type ?? (o.get("--type") || undefined);
  if (kind !== undefined && !Object.hasOwn(LOOK, kind)) fail(["service", "task", "node", "plugin", "secret"].includes(kind) ? `Error: No such ${kind}: ${o.positional[0]}` : `"${kind}" is not a valid value for --type`);
  const looks = kind === undefined ? Object.values(LOOK) : [LOOK[kind]];
  const found: unknown[] = [];
  const err: string[] = [];
  for (const ref of o.positional) {
    let x: unknown;
    for (const look of looks) x ??= look(engine, ref, o.has("-s", "--size"));
    if (x) found.push(x);
    else err.push(type ? missing(ref) : `Error: No such ${kind ?? "object"}: ${ref}`);
  }
  const format = o.get("-f", "--format");
  const out = format ? found.map((x) => applyFormat(format, x, true)).join("\n") : JSON.stringify(found, null, 4);
  return { out: found.length || !format ? out : undefined, err: err.join("\n") || undefined };
};

const USAGES: Record<string, string> = {
  inspect: "docker inspect [OPTIONS] NAME|ID [NAME|ID...]",
  "container inspect": "docker container inspect [OPTIONS] CONTAINER [CONTAINER...]",
  "image inspect": "docker image inspect [OPTIONS] IMAGE [IMAGE...]",
};

export const inspect: DockerCommandFunction = (args, engine) => inspectWith("inspect", args, engine, undefined, () => "");
export const inspectContainer: DockerCommandFunction = (args, engine) => inspectWith("container inspect", args, engine, "container", (ref) => `Error response from daemon: No such container: ${ref}`);
export const inspectImage: DockerCommandFunction = (args, engine) => inspectWith("image inspect", args, engine, "image", (ref) => `Error response from daemon: No such image: ${/^(sha256:)?[0-9a-f]{12,64}$/.test(ref) ? ref : refString(parseRef(ref))}`);

// ---- system ---------------------------------------------------------------------

const sum = <T>(list: T[], size: (x: T) => number) => list.reduce((n, x) => n + size(x), 0);

const df: DockerCommandFunction = (args, engine) => {
  const o = readOptions("system df", args);
  const format = o.get("--format");
  if (o.has("-v", "--verbose")) {
    if (format) fail("", "(--format together with -v is not simulated here)");
    return everything(engine);
  }
  const images = [...new Map(engine.images.map((i) => [i.id, i])).values()];
  const used = (i: DockerImage) => engine.containers.some((c) => c.imageId === i.id);
  const own = (c: DockerContainer) => sizesOf(engine, c).own;
  const cache = cacheRecords(engine);
  const line = <T>(type: string, list: T[], active: (x: T) => boolean, size: (x: T) => number, percent = true) => {
    const [all, free] = [sum(list, size), sum(list.filter((x) => !active(x)), size)];
    return { Type: type, TotalCount: String(list.length), Active: String(list.filter(active).length), Size: formatSize(all), Reclaimable: `${formatSize(free)}${percent && all > 0 ? ` (${Math.floor((free / all) * 100)}%)` : ""}` };
  };
  const rows = [
    line("Images", images, used, (i) => parseSize(i.size)),
    line("Containers", engine.containers, isUp, own),
    line("Local Volumes", engine.volumes, (v) => volumeUsers(engine, v.name).length > 0, (v) => volumeSize(engine, v.name)),
    line("Build Cache", cache, () => false, (r) => r.step.size, false),
  ];
  return formatRows(format === undefined || format === "table" ? "table {{.Type}}\t{{.TotalCount}}\t{{.Active}}\t{{.Size}}\t{{.Reclaimable}}" : format, rows, { Type: "TYPE", TotalCount: "TOTAL", Active: "ACTIVE", Size: "SIZE", Reclaimable: "RECLAIMABLE" }, "*formatter.diskUsageContext");
};

/** `docker system df -v`: one by one. */
const everything = (engine: DockerEngine): string => {
  const users = (id: string) => engine.containers.filter((c) => c.imageId === id).length;
  const nameless = (c: DockerContainer) => String((c.mounts ?? []).filter((m) => !m.startsWith("/")).length);
  return [
    "Images space usage:",
    table(["REPOSITORY", "TAG", "IMAGE ID", "CREATED", "SIZE", "SHARED SIZE", "UNIQUE SIZE", "CONTAINERS"], engine.images.map((i) => [i.repository, i.tag, shortId(i.id), ago(i.created), i.size, "0B", i.size, String(users(i.id))])),
    "Containers space usage:",
    table(["CONTAINER ID", "IMAGE", "COMMAND", "LOCAL VOLUMES", "SIZE", "CREATED", "STATUS", "NAMES"], engine.containers.map((c) => [shortId(c.id), c.image, commandText(c, false), nameless(c), formatSize(sizesOf(engine, c).own), createdText(c), statusText(c), c.name])),
    "Local Volumes space usage:",
    table(["VOLUME NAME", "LINKS", "SIZE"], engine.volumes.map((v) => [v.name, String(volumeUsers(engine, v.name).length), formatSize(volumeSize(engine, v.name))])),
    `Build cache usage: ${formatSize(sum(cacheRecords(engine), (r) => r.step.size))}`,
    cacheTable(engine),
  ].join("\n\n");
};

const systemPrune = pruneCommand(
  "system prune",
  (o) => {
    if (o.has("--volumes") && o.all("--filter").some((f) => f.startsWith("until="))) fail('ERROR: The "until" filter is not supported with "--volumes"');
    return [
      "WARNING! This will remove:",
      "  - all stopped containers",
      "  - all networks not used by at least one container",
      ...(o.has("--volumes") ? ["  - all anonymous volumes not used by at least one container"] : []),
      o.has("-a", "--all") ? "  - all images without at least one container associated to them" : "  - all dangling images",
      o.has("-a", "--all") ? "  - all build cache" : "  - unused build cache",
      "",
    ].join("\n");
  },
  (engine, o, wanted) => {
    const containers = engine.containers.filter((c) => !isUp(c) && wanted(c));
    const weight = sum(containers, (c) => sizesOf(engine, c).own);
    containers.forEach((c) => forget(engine, c.id));
    const networks = pruneNetworks(engine, wanted);
    const volumes = o.has("--volumes") ? pruneVolumes(engine, false, wanted) : { names: [], freed: 0 };
    const images = pruneImages(engine, o.has("-a", "--all"), wanted);
    const cache = pruneCache(engine, wanted);
    const sections = [
      containers.length > 0 && `Deleted Containers:\n${containers.map((c) => c.id).join("\n")}`,
      networks.length > 0 && `Deleted Networks:\n${networks.join("\n")}`,
      volumes.names.length > 0 && `Deleted Volumes:\n${volumes.names.join("\n")}`,
      images.text,
      cache.records.length > 0 && `Deleted build cache objects:\n${cache.records.map((r) => r.id).join("\n")}`,
    ].filter(Boolean);
    return `${sections.map((s) => `${s}\n\n`).join("")}Total reclaimed space: ${formatSize(weight + volumes.freed + images.freed + cache.freed)}`;
  }
);

export const system = group("system", { df, events, info, prune: systemPrune });

export const help: DockerCommandFunction = (args) => {
  if (args.length === 0) return HELP;
  return usageFor(args.join(" ")) ?? fail(`docker: '${args.join(" ")}' is not a docker command.\nSee 'docker --help'`);
};
