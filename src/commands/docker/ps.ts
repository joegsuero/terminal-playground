/** `docker ps`, and how a container is described in every list. */
import type { DockerEngine } from "@/lib/DockerEngine";
import type { DockerContainer } from "@/types/types";
import { changesOf, detailsOf } from "./files";
import { formatRows } from "./template";
import { ago, attachments, DockerCommandFunction, fail, findContainer, formatSize, hasLabel, humanSince, isOn, keep, parseSize, portsText, readOptions, requireArgs, shortId } from "./util";

const now = () => new Date().toISOString();

export const statusText = (c: DockerContainer) => {
  if (c.restarting) return `Restarting (${c.exitCode ?? 0}) ${ago(c.finishedAt ?? now())}`;
  if (c.status === "running") {
    const extra = c.paused ? " (Paused)" : c.health ? ` (${c.health.status === "starting" ? "health: starting" : c.health.status})` : "";
    return `Up ${humanSince(c.startedAt) ?? "2 hours"}${extra}`;
  }
  if (c.status === "created") return "Created";
  return `Exited (${c.exitCode ?? 0}) ${c.finishedAt ? ago(c.finishedAt) : "About an hour ago"}`;
};
export const stateOf = (c: DockerContainer) => (c.restarting ? "restarting" : c.paused ? "paused" : c.status === "stopped" ? "exited" : c.status);
export const isUp = (c: DockerContainer) => c.status === "running" || !!c.restarting;

export const createdText = (c: DockerContainer) => (humanSince(c.created) ? ago(c.created) : c.created);

export const commandText = (c: DockerContainer, full: boolean) => {
  const cmd = c.command ?? "/docker-entrypoint.sh";
  return `"${!full && cmd.length > 20 ? cmd.slice(0, 19) + "…" : cmd}"`;
};

/** What a container wrote over its image, and what both weigh. */
export const sizesOf = (engine: DockerEngine, c: DockerContainer): { own: number; all: number } => {
  const own = Object.values(changesOf(engine, c) ?? {}).reduce((n, item) => n + (item?.type === "file" ? item.size : 0), 0);
  const image = engine.images.find((i) => i.id === c.imageId)?.size ?? detailsOf(engine, c.imageId, c.image).spec.size;
  return { own, all: own + parseSize(image) };
};

const PS_HEADERS = { ID: "CONTAINER ID", Image: "IMAGE", Command: "COMMAND", CreatedAt: "CREATED AT", RunningFor: "CREATED", Ports: "PORTS", State: "STATE", Status: "STATUS", Size: "SIZE", Names: "NAMES", Labels: "LABELS", Mounts: "MOUNTS", Networks: "NETWORKS", LocalVolumes: "LOCAL VOLUMES" };
const STATES = ["created", "restarting", "running", "removing", "paused", "exited", "dead"];

/** "80", "80/udp", "8000-8010/tcp": whether one of these ports is in it. */
const portIn = (ports: string[], wanted: string) => {
  const [range, proto = "tcp"] = wanted.split("/");
  const [from, to = from] = range.split("-").map(Number);
  return ports.some((p) => p.endsWith(`/${proto}`) && parseInt(p, 10) >= from && parseInt(p, 10) <= to);
};

export const ps: DockerCommandFunction = (args, engine) => {
  const o = readOptions("ps", args);
  if (o.positional.length > 0) requireArgs("ps", o.positional, 0, "docker ps [OPTIONS]", true);
  const filters = o.all("-f", "--filter");
  const last = o.get("-n", "--last");
  if (last !== undefined && !/^-?\d+$/.test(last)) fail(`invalid argument "${last}" for "-n, --last" flag: strconv.ParseInt: parsing "${last}": invalid syntax\nSee 'docker ps --help'.`);
  for (const f of filters) if (/^status=/.test(f) && !STATES.includes(f.slice(7))) fail(`Error response from daemon: invalid filter '${f}'`);
  // Asking for a state looks at all of them.
  const all = o.has("-a", "--all", "-l", "--latest") || Number(last) > 0 || filters.some((f) => /^(status|exited)=/.test(f));
  const made = (ref: string) => Date.parse((findContainer(engine, ref) ?? fail(`Error response from daemon: No such container: ${ref}`)).created);
  let list = keep([...engine.containers].reverse().filter((c) => all || isUp(c)), filters, {
    status: (c, v) => stateOf(c) === v,
    name: (c, v) => new RegExp(v.replace(/^(\^?)\//, "$1")).test(c.name),
    id: (c, v) => c.id.startsWith(v),
    ancestor: (c, v) => c.image === v || c.image.split(":")[0] === v || shortId(c.imageId ?? "") === shortId(v) || engine.images.some((i) => i.id === c.imageId && (`${i.repository}:${i.tag}` === v || (i.repository === v && i.tag === "latest"))),
    exited: (c, v) => stateOf(c) === "exited" && c.exitCode === Number(v),
    health: (c, v) => (c.health?.status ?? "none") === v,
    network: (c, v) => isOn(c, v) || engine.networks.some((n) => n.id.startsWith(v) && isOn(c, n.name)),
    volume: (c, v) => (c.mounts ?? []).some((m) => m.split(":").includes(v)),
    label: (c, v) => hasLabel(c.labels, v),
    publish: (c, v) => c.status === "running" && portIn(c.ports.map((p) => `${p.split(":")[0]}/${c.bindings?.[p]?.udp ? "udp" : "tcp"}`), v),
    expose: (c, v) => portIn([...(c.exposed ?? []), ...c.ports.map((p) => `${p.split(":")[1]}/tcp`)], v),
    before: (c, v) => Date.parse(c.created) < made(v),
    since: (c, v) => Date.parse(c.created) > made(v),
  });
  if (o.has("-l", "--latest")) list = list.slice(0, 1);
  if (Number(last) > 0) list = list.slice(0, Number(last));

  const full = o.has("--no-trunc");
  const quiet = o.has("-q", "--quiet");
  const format = o.get("--format");
  if (quiet && !format) return list.map((c) => (full ? c.id : shortId(c.id))).join("\n");
  const size = o.has("-s", "--size") || /\.Size\b/.test(format ?? "");
  const rows = list.map((c) => {
    const sizes = size ? sizesOf(engine, c) : { own: 0, all: 0 };
    return {
      ID: full ? c.id : shortId(c.id),
      Image: c.image,
      Command: commandText(c, full),
      CreatedAt: `${c.created.slice(0, 19).replace("T", " ")} +0000 UTC`,
      RunningFor: createdText(c),
      Ports: portsText(c),
      State: stateOf(c),
      Status: statusText(c),
      Size: size ? `${formatSize(sizes.own)} (virtual ${formatSize(sizes.all)})` : "0B",
      Names: c.name,
      Labels: Object.entries(c.labels ?? {}).map(([k, v]) => `${k}=${v}`).join(","),
      Mounts: (c.mounts ?? []).map((m) => m.split(":")[0]).map((m) => (!full && m.length > 15 ? `${m.slice(0, 14)}…` : m)).join(","),
      Networks: attachments(c).map((a) => a.name).join(","),
      LocalVolumes: String((c.mounts ?? []).filter((m) => !m.startsWith("/")).length),
    };
  });
  const usual = `table {{.ID}}\t{{.Image}}\t{{.Command}}\t{{.RunningFor}}\t{{.Status}}\t{{.Ports}}\t{{.Names}}${size ? "\t{{.Size}}" : ""}`;
  return formatRows(format === undefined || format === "table" ? usual : format, rows, PS_HEADERS);
};
