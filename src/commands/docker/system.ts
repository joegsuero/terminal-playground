/** `docker --help`, `version`, `info`, `system …` and the generic `inspect`. */
import type { DockerEngine } from "@/lib/DockerEngine";
import { containerJson } from "./containers";
import { removeVolumeFiles } from "./files";
import { imageJson } from "./images";
import { findNetwork, networkJson, volumeJson, volumeSize } from "./objects";
import { applyFormat } from "./template";
import { forget } from "./runtime";
import {
  DockerCommandFunction,
  fail,
  findContainer,
  findImage,
  formatSize,
  group,
  isOn,
  parseOptions,
  parseSize,
  pruneCommand,
  refString,
  requireArgs,
  table,
} from "./util";

export const VERSION_LINE = "Docker version 24.0.7, build afdd53b";

export const HELP = `Usage:  docker [OPTIONS] COMMAND

A self-sufficient runtime for containers (simulated in your browser)

Common Commands:
  run         Create and run a new container from an image
  exec        Execute a command in a running container
  ps          List containers
  build       Build an image from a Dockerfile
  pull        Download an image from a registry
  images      List images
  info        Display system-wide information
  version     Show the Docker version information

Management Commands:
  compose     Run the containers of a compose.yaml together
  container   Manage containers
  image       Manage images
  network     Manage networks
  system      Manage Docker
  volume      Manage volumes

Commands:
  attach      Attach local standard input, output, and error streams to a running container
  commit      Create a new image from a container's changes
  cp          Copy files between a container and the host
  create      Create a new container
  diff        List the files a container changed
  history     Show the history of an image
  inspect     Return low-level information on Docker objects
  kill        Kill one or more running containers
  load        Load an image from a tar archive
  logs        Fetch the logs of a container
  port        List port mappings for the container
  push        Upload an image to a registry
  rename      Rename a container
  restart     Restart one or more containers
  rm          Remove one or more containers
  rmi         Remove one or more images
  save        Save one or more images to a tar archive
  start       Start one or more stopped containers
  stats       Display a live stream of container resource usage
  stop        Stop one or more running containers
  tag         Create a tag TARGET_IMAGE that refers to SOURCE_IMAGE
  top         Display the running processes of a container
  wait        Block until containers stop, then print their exit codes

Global Options:
  -v, --version   Print version information and quit

Run 'docker COMMAND --help' for more information on a command.`;

/** One-line usage and summary for `docker COMMAND --help`. */
export const USAGE: Record<string, [string, string]> = {
  run: ["docker run [OPTIONS] IMAGE [COMMAND] [ARG...]", "Create and run a new container from an image\n\nOptions:\n  -d, --detach         Run container in background and print container ID\n  -e, --env list       Set environment variables\n  -i, --interactive    Keep STDIN open even if not attached\n      --link list      Add link to another container\n      --name string    Assign a name to the container\n      --network string Connect a container to a network\n  -p, --publish list   Publish a container's port(s) to the host\n      --restart string Restart policy: always, unless-stopped, on-failure[:max]\n      --rm             Automatically remove the container when it exits\n  -t, --tty            Allocate a pseudo-TTY\n  -v, --volume list    Bind mount a volume"],
  attach: ["docker attach [OPTIONS] CONTAINER", "Attach local standard input, output, and error streams to a running container"],
  create: ["docker create [OPTIONS] IMAGE [COMMAND] [ARG...]", "Create a new container"],
  cp: ["docker cp [OPTIONS] CONTAINER:SRC_PATH DEST_PATH\n\tdocker cp [OPTIONS] SRC_PATH CONTAINER:DEST_PATH", "Copy files/folders between a container and the local filesystem"],
  diff: ["docker diff CONTAINER", "Inspect changes to files or directories on a container's filesystem\n\n  A  added\n  C  changed\n  D  deleted"],
  rename: ["docker rename CONTAINER NEW_NAME", "Rename a container"],
  top: ["docker top CONTAINER [ps OPTIONS]", "Display the running processes of a container"],
  wait: ["docker wait CONTAINER [CONTAINER...]", "Block until one or more containers stop, then print their exit codes"],
  push: ["docker push [OPTIONS] NAME[:TAG]", "Upload an image to a registry"],
  ps: ["docker ps [OPTIONS]", "List containers\n\nOptions:\n  -a, --all       Show all containers (default shows just running)\n  -f, --filter    Filter output (status=, name=, ancestor=, network=, volume=, label=, exited=)\n      --format    Format output using a Go template, or json\n  -l, --latest    Show the latest created container\n  -n, --last int  Show n last created containers\n  -q, --quiet     Only display container IDs"],
  start: ["docker start [OPTIONS] CONTAINER [CONTAINER...]", "Start one or more stopped containers"],
  stop: ["docker stop [OPTIONS] CONTAINER [CONTAINER...]", "Stop one or more running containers"],
  restart: ["docker restart [OPTIONS] CONTAINER [CONTAINER...]", "Restart one or more containers"],
  kill: ["docker kill [OPTIONS] CONTAINER [CONTAINER...]", "Kill one or more running containers"],
  rm: ["docker rm [OPTIONS] CONTAINER [CONTAINER...]", "Remove one or more containers\n\nOptions:\n  -f, --force   Force the removal of a running container"],
  logs: ["docker logs [OPTIONS] CONTAINER", "Fetch the logs of a container\n\nOptions:\n  -f, --follow       Follow log output\n  -n, --tail string  Number of lines to show from the end of the logs\n  -t, --timestamps   Show timestamps"],
  exec: ["docker exec [OPTIONS] CONTAINER COMMAND [ARG...]", "Execute a command in a running container\n\nOptions:\n  -i, --interactive  Keep STDIN open even if not attached\n  -t, --tty          Allocate a pseudo-TTY"],
  inspect: ["docker inspect [OPTIONS] NAME|ID [NAME|ID...]", "Return low-level information on Docker objects\n\nOptions:\n  -f, --format string  Format output using a Go template, e.g. '{{.State.Status}}'\n      --type string    Only inspect objects of the given type"],
  stats: ["docker stats [OPTIONS] [CONTAINER...]", "Display a live stream of container(s) resource usage statistics\n\nOptions:\n  -a, --all         Show all containers (default shows just running)\n      --no-stream   Disable streaming stats and only pull the first result"],
  port: ["docker port CONTAINER [PRIVATE_PORT[/PROTO]]", "List port mappings or a specific mapping for the container"],
  commit: ["docker commit [OPTIONS] CONTAINER [REPOSITORY[:TAG]]", "Create a new image from a container's changes"],
  pull: ["docker pull [OPTIONS] NAME[:TAG|@DIGEST]", "Download an image from a registry"],
  images: ["docker images [OPTIONS] [REPOSITORY[:TAG]]", "List images\n\nOptions:\n  -a, --all     Show all images\n      --format  Format output using a Go template, or json\n  -q, --quiet   Only show image IDs"],
  rmi: ["docker rmi [OPTIONS] IMAGE [IMAGE...]", "Remove one or more images\n\nOptions:\n  -f, --force   Force removal of the image"],
  tag: ["docker tag SOURCE_IMAGE[:TAG] TARGET_IMAGE[:TAG]", "Create a tag TARGET_IMAGE that refers to SOURCE_IMAGE"],
  build: ["docker buildx build [OPTIONS] PATH | URL | -", "Start a build\n\nOptions:\n  -f, --file string   Name of the Dockerfile\n      --no-cache      Do not use cache when building the image\n      --build-arg list   Set build-time variables\n      --target string    Set the target build stage to build\n  -t, --tag list      Name and optionally a tag (format: \"name:tag\")"],
  history: ["docker history [OPTIONS] IMAGE", "Show the history of an image\n\nOptions:\n      --no-trunc   Don't truncate output"],
  save: ["docker save [OPTIONS] IMAGE [IMAGE...]", "Save one or more images to a tar archive (streamed to STDOUT by default)\n\nOptions:\n  -o, --output string   Write to a file, instead of STDOUT"],
  load: ["docker load [OPTIONS]", "Load an image from a tar archive or STDIN\n\nOptions:\n  -i, --input string   Read from tar archive file, instead of STDIN"],
  info: ["docker info [OPTIONS]", "Display system-wide information"],
  version: ["docker version [OPTIONS]", "Show the Docker version information"],
};

export const usageFor = (cmd: string): string | null => {
  const u = USAGE[cmd];
  return u ? `Usage:  ${u[0]}\n\n${u[1]}` : null;
};

export const version: DockerCommandFunction = () => `Client: Docker Engine - Community
 Version:           24.0.7
 API version:       1.43
 Go version:        go1.20.10
 Git commit:        afdd53b
 Built:             Thu Oct 26 09:08:01 2023
 OS/Arch:           linux/amd64
 Context:           default

Server: Docker Engine - Community
 Engine:
  Version:          24.0.7
  API version:      1.43 (minimum version 1.12)
  Go version:       go1.20.10
  Git commit:       311b9ff
  Built:            Thu Oct 26 09:08:01 2023
  OS/Arch:          linux/amd64
 containerd:
  Version:          1.6.25
 runc:
  Version:          1.1.10`;

export const info: DockerCommandFunction = (args, engine) => {
  parseOptions("info", args, { value: ["-f", "--format"] });
  const running = engine.containers.filter((c) => c.status === "running").length;
  return `Client: Docker Engine - Community
 Version:    24.0.7
 Context:    default
 Debug Mode: false

Server:
 Containers: ${engine.containers.length}
  Running: ${running}
  Paused: 0
  Stopped: ${engine.containers.length - running}
 Images: ${engine.images.length}
 Server Version: 24.0.7
 Storage Driver: overlay2
 Logging Driver: json-file
 Cgroup Driver: systemd
 Volume: local
 Network: bridge host ipvlan macvlan null overlay
 Kernel Version: 6.5.0-playground
 Operating System: Terminal Playground (simulated in your browser)
 OSType: linux
 Architecture: x86_64
 CPUs: 4
 Total Memory: 7.63GiB
 Name: docker-playground
 Docker Root Dir: /var/lib/docker
 Registry: https://index.docker.io/v1/`;
};

// ---- inspect --------------------------------------------------------------------

export const inspect: DockerCommandFunction = (args, engine) => {
  const o = parseOptions("inspect", args, { bool: ["-s", "--size"], value: ["-f", "--format", "--type"] });
  requireArgs("inspect", o.positional, 1, "docker inspect [OPTIONS] NAME|ID [NAME|ID...]");
  const type = o.get("--type");
  const found: unknown[] = [];
  const err: string[] = [];
  for (const ref of o.positional) {
    const obj = findObject(engine, ref, type);
    if (obj) found.push(obj);
    else err.push(type ? `Error: No such ${type}: ${ref}` : `Error: No such object: ${ref}`);
  }
  const format = o.get("-f", "--format");
  const out = format ? found.map((x) => applyFormat(format, x)).join("\n") : JSON.stringify(found, null, 4);
  return { out: found.length || !format ? out : undefined, err: err.join("\n") || undefined };
};

const findObject = (engine: DockerEngine, ref: string, type?: string): unknown => {
  if (!type || type === "container") {
    const c = findContainer(engine, ref);
    if (c) return containerJson(engine, c);
  }
  if (!type || type === "image") {
    const i = findImage(engine, ref);
    if (i) return imageJson(engine, i);
  }
  if (!type || type === "volume") {
    const v = engine.volumes.find((x) => x.name === ref);
    if (v) return volumeJson(v);
  }
  if (!type || type === "network") {
    const n = findNetwork(engine, ref);
    if (n) return networkJson(engine, n);
  }
  return null;
};

// ---- system ---------------------------------------------------------------------

const df: DockerCommandFunction = (_args, engine) => {
  const used = new Set(engine.containers.map((c) => c.imageId));
  const unique = [...new Map(engine.images.map((i) => [i.id, i])).values()];
  const total = unique.reduce((s, i) => s + parseSize(i.size), 0);
  const unusedImages = unique.filter((i) => !used.has(i.id)).reduce((s, i) => s + parseSize(i.size), 0);
  const pct = (part: number, all: number) => (all ? ` (${Math.round((part / all) * 100)}%)` : "");
  const stopped = engine.containers.filter((c) => c.status !== "running").length;
  const cache = [...engine.buildCache.values()].reduce((s, l) => s + l.size, 0);
  const volSize = (list: typeof engine.volumes) => list.reduce((s, v) => s + volumeSize(engine, v.name), 0);
  const cSize = engine.containers.length * 1093;
  const volUsed = new Set(engine.containers.flatMap((c) => (c.mounts ?? []).map((m) => m.split(":")[0])));
  return table(
    ["TYPE", "TOTAL", "ACTIVE", "SIZE", "RECLAIMABLE"],
    [
      ["Images", String(unique.length), String(unique.filter((i) => used.has(i.id)).length), formatSize(total), `${formatSize(unusedImages)}${pct(unusedImages, total)}`],
      ["Containers", String(engine.containers.length), String(engine.containers.length - stopped), formatSize(cSize), `${formatSize(stopped * 1093)}${pct(stopped, engine.containers.length)}`],
      ["Local Volumes", String(engine.volumes.length), String(engine.volumes.filter((v) => volUsed.has(v.name)).length), formatSize(volSize(engine.volumes)), formatSize(volSize(engine.volumes.filter((v) => !volUsed.has(v.name))))],
      ["Build Cache", String(engine.buildCache.size), "0", formatSize(cache), formatSize(cache)],
    ]
  );
};

const prune = pruneCommand(
  "system prune",
  ["-a", "--all", "--volumes"],
  (o) =>
    [
      "WARNING! This will remove:",
      "  - all stopped containers",
      "  - all networks not used by at least one container",
      ...(o.has("--volumes") ? ["  - all anonymous volumes not used by at least one container"] : []),
      o.has("-a", "--all") ? "  - all images without at least one container associated to them" : "  - all dangling images",
      "  - unused build cache",
      "",
    ].join("\n"),
  (engine, o) => {
    const containers = engine.containers.filter((c) => c.status !== "running" && !c.restarting);
    containers.forEach((c) => forget(engine, c.id));
    const networks = engine.networks.filter((n) => !n.builtin && !engine.containers.some((c) => isOn(c, n.name)));
    engine.networks = engine.networks.filter((n) => !networks.includes(n));
    const usedImages = new Set(engine.containers.map((c) => c.imageId));
    const images = engine.images.filter((i) => !usedImages.has(i.id) && (o.has("-a", "--all") || i.repository === "<none>"));
    engine.setImages(engine.images.filter((i) => !images.includes(i)));
    const cache = [...engine.buildCache.values()].reduce((s, l) => s + l.size, 0);
    engine.buildCache.clear();
    const usedVolumes = new Set(engine.containers.flatMap((c) => (c.mounts ?? []).map((m) => m.split(":")[0])));
    const vols = o.has("--volumes") ? engine.volumes.filter((v) => !usedVolumes.has(v.name) && /^[0-9a-f]{64}$/.test(v.name)) : [];
    engine.volumes = engine.volumes.filter((v) => !vols.includes(v));
    vols.forEach((v) => removeVolumeFiles(engine, v.name));

    const sections = [
      containers.length && `Deleted Containers:\n${containers.map((c) => c.id).join("\n")}`,
      networks.length && `Deleted Networks:\n${networks.map((n) => n.name).join("\n")}`,
      vols.length && `Deleted Volumes:\n${vols.map((v) => v.name).join("\n")}`,
      images.length && `Deleted Images:\n${images.map((i) => (i.repository === "<none>" ? `deleted: ${i.id}` : `untagged: ${refString(i)}\ndeleted: ${i.id}`)).join("\n")}`,
    ].filter(Boolean);
    const reclaimed = images.reduce((s, i) => s + parseSize(i.size), 0) + containers.length * 1093 + cache;
    return `${sections.map((s) => `${s}\n\n`).join("")}Total reclaimed space: ${formatSize(reclaimed)}`;
  }
);

export const system = group("system", { df, info, prune });

export const help: DockerCommandFunction = (args) => {
  const cmd = args[0];
  if (!cmd) return HELP;
  return usageFor(cmd) ?? fail(`docker: '${cmd}' is not a docker command.\nSee 'docker --help'`);
};
