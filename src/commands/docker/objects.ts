/** `docker volume …` and `docker network …`. */
import type { DockerEngine, DockerNetwork, DockerVolume } from "@/lib/DockerEngine";
import type { DockerContainer } from "@/types/types";
import { emit } from "./events";
import { badVolumeName, createVolume, isVolumeName, removeVolumeFiles, volumePath } from "./files";
import { checkEndpoint, readLabels } from "./runOptions";
import { applyFormat, formatRows } from "./template";
import {
  assignAddresses,
  attachments,
  containerIp,
  DockerCommandFunction,
  fail,
  findContainer,
  formatSize,
  freeSubnet,
  group,
  hasLabel,
  isOn,
  keep,
  newId,
  parseRange,
  Prunable,
  pruneCommand,
  rangeOf,
  readOptions,
  requireArgs,
  shortId,
  stableId,
  takenOn,
} from "./util";

const now = () => new Date().toISOString();
const daemon = (text: string): never => fail(`Error response from daemon: ${text}`);
const labelsText = (labels: Record<string, string> = {}) => Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(",");

/** `inspect` for things found by name: what there is of them, and an error for each one missing. */
const inspectAll = <T>(cmd: string, args: string[], find: (ref: string) => T | undefined, json: (x: T) => unknown, missing: (ref: string) => string) => {
  const o = readOptions(cmd, args);
  requireArgs(cmd, o.positional, 1, `docker ${cmd} [OPTIONS] ${cmd.split(" ")[0].toUpperCase()} [${cmd.split(" ")[0].toUpperCase()}...]`);
  const format = o.get("-f", "--format");
  const found = o.positional.map((ref) => ({ ref, x: find(ref) }));
  const list = found.flatMap(({ x }) => (x === undefined ? [] : [json(x)]));
  return {
    out: format ? list.map((x) => applyFormat(format, x, true)).join("\n") : JSON.stringify(list, null, 4),
    err: found.filter(({ x }) => x === undefined).map(({ ref }) => `Error response from daemon: ${missing(ref)}`).join("\n") || undefined,
  };
};

// ---- Volumes --------------------------------------------------------------------

export const volumeUsers = (engine: DockerEngine, name: string) => engine.containers.filter((c) => (c.mounts ?? []).some((m) => m.split(":")[0] === name));
/** Docker gave it its name, for `docker run -v /data`. */
const isAnonymous = (name: string) => /^[0-9a-f]{64}$/.test(name);

export const volumeSize = (engine: DockerEngine, name: string): number => {
  const add = (dir: string): number => engine.host.list(dir).reduce((n, i) => n + (i.type === "directory" ? add(`${dir}/${i.name}`) : i.size), 0);
  return add(volumePath(name));
};

const volumeLabels = (v: DockerVolume) => v.labels ?? (isAnonymous(v.name) ? { "com.docker.volume.anonymous": "" } : undefined);

export const volumeJson = (v: DockerVolume) => ({
  CreatedAt: v.createdAt,
  Driver: v.driver,
  Labels: volumeLabels(v) ?? null,
  Mountpoint: volumePath(v.name),
  Name: v.name,
  Options: v.options ?? null,
  Scope: "local",
});

const removeVolume = (engine: DockerEngine, name: string) => {
  engine.volumes = engine.volumes.filter((v) => v.name !== name);
  removeVolumeFiles(engine, name);
  emit(engine, "volume", "destroy", name, { driver: "local" });
};

/** Remove the volumes nobody uses: the ones without a name, or all of them. */
export const pruneVolumes = (engine: DockerEngine, all: boolean, wanted: (x: Prunable) => boolean): { names: string[]; freed: number } => {
  const gone = engine.volumes.filter((v) => volumeUsers(engine, v.name).length === 0 && (all || isAnonymous(v.name)) && wanted({ created: v.createdAt, labels: volumeLabels(v) }));
  const freed = gone.reduce((n, v) => n + volumeSize(engine, v.name), 0);
  gone.forEach((v) => removeVolume(engine, v.name));
  return { names: gone.map((v) => v.name), freed };
};

const volumeCmds: Record<string, DockerCommandFunction> = {
  create: (args, engine) => {
    const o = readOptions("volume create", args);
    if (o.positional.length > 1) fail(`"docker volume create" requires at most 1 argument.\nSee 'docker volume create --help'.\n\nUsage:  docker volume create [OPTIONS] [VOLUME]\n\nCreate a volume`);
    if (o.positional[0] && o.get("--name")) fail("conflicting options: either specify --name or provide positional arg, not both");
    const name = o.positional[0] ?? o.get("--name") ?? newId();
    const driver = o.get("-d", "--driver") ?? "local";
    if (driver !== "local") daemon(`create ${name}: error looking up volume plugin ${driver}: plugin "${driver}" not found`);
    if (!isVolumeName(name)) daemon(badVolumeName(name));
    const options = readLabels(o.all("-o", "--opt"));
    for (const key of Object.keys(options)) if (!["type", "o", "device", "size"].includes(key)) daemon(`create ${name}: invalid option: "${key}"`);
    const labels = o.all("--label");
    createVolume(engine, name, { ...(labels.length > 0 && { labels: readLabels(labels) }), ...(Object.keys(options).length > 0 && { options }) });
    return name;
  },
  ls: (args, engine) => {
    const o = readOptions("volume ls", args);
    const list = keep(engine.volumes, o.all("-f", "--filter"), {
      dangling: (v, want) => (/^(true|false|1|0)$/.test(want) ? (volumeUsers(engine, v.name).length === 0) === /^(true|1)$/.test(want) : daemon(`invalid filter 'dangling=${want}'`)),
      name: (v, want) => v.name.includes(want),
      driver: (v, want) => v.driver === want,
      label: (v, want) => hasLabel(volumeLabels(v), want),
    }).sort((a, b) => (a.name < b.name ? -1 : 1));
    const format = o.get("--format");
    if (o.has("-q", "--quiet") && !format) return list.map((v) => v.name).join("\n");
    const rows = list.map((v) => ({ Driver: v.driver, Name: v.name, Mountpoint: volumePath(v.name), Scope: "local", Size: "N/A", Labels: labelsText(volumeLabels(v)), Links: "N/A", Availability: "N/A", Group: "N/A", Status: "N/A" }));
    return formatRows(format === undefined || format === "table" ? "table {{.Driver}}\t{{.Name}}" : format, rows, { Driver: "DRIVER", Name: "VOLUME NAME", Mountpoint: "MOUNTPOINT", Scope: "SCOPE", Size: "SIZE", Labels: "LABELS", Links: "LINKS", Availability: "AVAILABILITY", Group: "GROUP", Status: "STATUS" }, "*formatter.volumeContext");
  },
  inspect: (args, engine) => inspectAll("volume inspect", args, (name) => engine.volumes.find((v) => v.name === name), volumeJson, (name) => `get ${name}: no such volume`),
  rm: (args, engine) => {
    const o = readOptions("volume rm", args);
    requireArgs("volume rm", o.positional, 1, "docker volume rm [OPTIONS] VOLUME [VOLUME...]");
    const out: string[] = [];
    const err: string[] = [];
    for (const name of o.positional) {
      const users = volumeUsers(engine, name);
      if (users.length > 0) err.push(`Error response from daemon: remove ${name}: volume is in use - [${users.map((c) => c.id).join(", ")}]`);
      else if (engine.volumes.some((v) => v.name === name)) {
        removeVolume(engine, name);
        out.push(name);
      } else if (o.has("-f", "--force")) out.push(name);
      else err.push(`Error response from daemon: get ${name}: no such volume`);
    }
    return { out: out.join("\n") || undefined, err: err.join("\n") || undefined };
  },
  prune: pruneCommand(
    "volume prune",
    (o) => `WARNING! This will remove ${o.has("-a", "--all") ? "all" : "anonymous"} local volumes not used by at least one container.`,
    (engine, o, wanted) => {
      const { names, freed } = pruneVolumes(engine, o.has("-a", "--all"), wanted);
      return `${names.length ? `Deleted Volumes:\n${names.join("\n")}\n\n` : ""}Total reclaimed space: ${formatSize(freed)}`;
    }
  ),
};

// ---- Networks -------------------------------------------------------------------

export const findNetwork = (engine: DockerEngine, ref: string) => engine.networks.find((n) => n.name === ref) ?? engine.networks.find((n) => ref.length >= 3 && n.id.startsWith(ref));
const requireNetwork = (engine: DockerEngine, ref: string) => findNetwork(engine, ref) ?? daemon(`network ${ref} not found`);

const networkUsers = (engine: DockerEngine, n: DockerNetwork) => engine.containers.filter((c) => isOn(c, n.name));

/** Docker makes the hardware address from the IP. */
export const macOf = (ip: string) => (ip ? `02:42:${ip.split(".").map((n) => Number(n).toString(16).padStart(2, "0")).join(":")}` : "");

const BRIDGE_OPTIONS = {
  "com.docker.network.bridge.default_bridge": "true", "com.docker.network.bridge.enable_icc": "true", "com.docker.network.bridge.enable_ip_masquerade": "true",
  "com.docker.network.bridge.host_binding_ipv4": "0.0.0.0", "com.docker.network.bridge.name": "docker0", "com.docker.network.driver.mtu": "1500",
};

export const networkJson = (engine: DockerEngine, n: DockerNetwork) => {
  const range = rangeOf(engine, n.name);
  return {
    Name: n.name,
    Id: n.id,
    Created: n.createdAt,
    Scope: "local",
    Driver: n.driver,
    EnableIPv6: false,
    IPAM: { Driver: "default", Options: n.builtin ? null : {}, Config: range ? [{ Subnet: range.cidr, ...(n.ipRange && { IPRange: n.ipRange }), Gateway: range.gateway }] : n.builtin ? null : [] },
    Internal: !!n.internal,
    Attachable: !!n.attachable,
    Ingress: false,
    ConfigFrom: { Network: "" },
    ConfigOnly: false,
    Containers: Object.fromEntries(
      networkUsers(engine, n)
        .filter((c) => c.status === "running")
        .map((c) => {
          const ip = containerIp(c, n.name);
          return [c.id, { Name: c.name, EndpointID: stableId(`${c.id}/${n.name}`), MacAddress: macOf(ip), IPv4Address: ip && range ? `${ip}/${range.bits}` : "", IPv6Address: "" }];
        })
    ),
    Options: n.name === "bridge" ? BRIDGE_OPTIONS : n.options ?? {},
    Labels: n.labels ?? {},
  };
};

const emitNetwork = (engine: DockerEngine, n: DockerNetwork, action: string, c?: DockerContainer) =>
  emit(engine, "network", action, n.id, { name: n.name, type: n.driver, ...(c && { container: c.id }) });

const removeNetwork = (engine: DockerEngine, n: DockerNetwork) => {
  engine.networks = engine.networks.filter((x) => x.id !== n.id);
  emitNetwork(engine, n, "destroy");
};

/** Remove the networks no container is on. */
export const pruneNetworks = (engine: DockerEngine, wanted: (x: Prunable) => boolean): string[] => {
  const gone = engine.networks.filter((n) => !n.builtin && networkUsers(engine, n).length === 0 && wanted({ created: n.createdAt, labels: n.labels }));
  gone.forEach((n) => removeNetwork(engine, n));
  return gone.map((n) => n.name);
};

/** What --subnet, --gateway and --ip-range say, once they make sense together. */
const readRange = (engine: DockerEngine, subnet: string | undefined, gateway: string | undefined, ipRange: string | undefined): Pick<DockerNetwork, "subnet" | "cidr" | "gateway" | "ipRange"> => {
  const config = (why: string) => daemon(`invalid network config:\n${why}`);
  if (subnet === undefined) {
    if (ipRange) fail(`no matching subnet for range ${ipRange}`);
    if (gateway) fail(`no matching subnet for gateway ${gateway}`);
    return { subnet: freeSubnet(engine) };
  }
  const range = parseRange(subnet) ?? config(`invalid subnet ${subnet}: invalid CIDR block notation`);
  if (range.cidr !== subnet) config(`invalid subnet ${subnet}: it should be ${range.cidr}`);
  if (gateway && !range.contains(gateway)) fail(`no matching subnet for gateway ${gateway}`);
  const part = ipRange === undefined ? undefined : parseRange(ipRange) ?? config(`invalid ip-range ${ipRange}: invalid CIDR block notation`);
  if (part && !range.contains(part.at(0))) fail(`no matching subnet for range ${ipRange}`);
  const clash = engine.networks.map((n) => rangeOf(engine, n.name)).some((other) => other && (other.contains(range.at(0)) || range.contains(other.at(0))));
  if (clash) daemon("invalid pool request: Pool overlaps with other one on this address space");
  return { subnet: subnet.split(".").slice(0, 2).join("."), cidr: subnet, gateway, ipRange };
};

const networkCmds: Record<string, DockerCommandFunction> = {
  create: (args, engine) => {
    const o = readOptions("network create", args);
    requireArgs("network create", o.positional, 1, "docker network create [OPTIONS] NETWORK", true);
    const name = o.positional[0];
    const driver = o.get("-d", "--driver") ?? "bridge";
    if (["host", "null"].includes(driver)) daemon(`only one instance of "${driver}" network is allowed`);
    if (driver === "overlay") daemon("This node is not a swarm manager. Use \"docker swarm init\" or \"docker swarm join\" to connect this node to swarm and try again.");
    if (!["bridge", "macvlan", "ipvlan"].includes(driver)) daemon(`could not find plugin ${driver} in v1 plugin registry: plugin not found`);
    if (engine.networks.some((n) => n.name === name)) daemon(`network with name ${name} already exists`);
    const range = driver === "bridge" ? readRange(engine, o.get("--subnet"), o.get("--gateway"), o.get("--ip-range")) : {};
    const [labels, options] = [readLabels(o.all("--label")), readLabels(o.all("-o", "--opt"))];
    const network: DockerNetwork = {
      id: newId(), name, driver, createdAt: now(), ...range, internal: o.has("--internal") || undefined, attachable: o.has("--attachable") || undefined,
      ...(Object.keys(labels).length > 0 && { labels }), ...(Object.keys(options).length > 0 && { options }),
    };
    engine.networks = [...engine.networks, network];
    emitNetwork(engine, network, "create");
    return network.id;
  },
  ls: (args, engine) => {
    const o = readOptions("network ls", args);
    const list = keep(engine.networks, o.all("-f", "--filter"), {
      name: (n, want) => n.name.includes(want),
      id: (n, want) => n.id.startsWith(want),
      driver: (n, want) => n.driver === want,
      scope: (_, want) => want === "local",
      label: (n, want) => hasLabel(n.labels, want),
      dangling: (n, want) => (!n.builtin && networkUsers(engine, n).length === 0) === (want === "true"),
      type: (n, want) => (["builtin", "custom"].includes(want) ? (n.builtin ? "builtin" : "custom") === want : daemon(`invalid filter: 'type'='${want}'`)),
    }).sort((a, b) => (a.name < b.name ? -1 : 1));
    const full = o.has("--no-trunc");
    const format = o.get("--format");
    if (o.has("-q", "--quiet") && !format) return list.map((n) => (full ? n.id : shortId(n.id))).join("\n");
    const rows = list.map((n) => ({ ID: full ? n.id : shortId(n.id), Name: n.name, Driver: n.driver, Scope: "local", IPv6: "false", Internal: String(!!n.internal), Labels: labelsText(n.labels), CreatedAt: `${n.createdAt.slice(0, 19).replace("T", " ")} +0000 UTC` }));
    return formatRows(format === undefined || format === "table" ? "table {{.ID}}\t{{.Name}}\t{{.Driver}}\t{{.Scope}}" : format, rows, { ID: "NETWORK ID", Name: "NAME", Driver: "DRIVER", Scope: "SCOPE", IPv6: "IPV6", Internal: "INTERNAL", Labels: "LABELS", CreatedAt: "CREATED AT" }, "*network.networkContext");
  },
  inspect: (args, engine) => inspectAll("network inspect", args, (ref) => findNetwork(engine, ref), (n) => networkJson(engine, n), (ref) => `network ${ref} not found`),
  rm: (args, engine) => {
    const o = readOptions("network rm", args);
    requireArgs("network rm", o.positional, 1, "docker network rm NETWORK [NETWORK...]");
    const out: string[] = [];
    const err: string[] = [];
    for (const ref of o.positional) {
      const n = findNetwork(engine, ref);
      if (!n) {
        if (!o.has("-f", "--force")) err.push(`Error response from daemon: network ${ref} not found`);
      } else if (n.builtin) {
        err.push(`Error response from daemon: ${n.name} is a pre-defined network and cannot be removed`);
      } else if (networkUsers(engine, n).some((c) => c.status === "running")) {
        err.push(`Error response from daemon: error while removing network: network ${n.name} id ${n.id} has active endpoints`);
      } else {
        removeNetwork(engine, n);
        out.push(ref);
      }
    }
    return { out: out.join("\n") || undefined, err: err.join("\n") || undefined };
  },
  connect: (args, engine) => {
    const o = readOptions("network connect", args);
    requireArgs("network connect", o.positional, 2, "docker network connect [OPTIONS] NETWORK CONTAINER", true);
    const n = requireNetwork(engine, o.positional[0]);
    const c = findContainer(engine, o.positional[1]) ?? daemon(`No such container: ${o.positional[1]}`);
    if (isOn(c, "host") || n.name === "host") daemon("container cannot be disconnected from host network or connected to host network");
    if (isOn(c, n.name)) daemon(`endpoint with name ${c.name} already exists in network ${n.name}`);
    const attachment = { name: n.name, ip: o.get("--ip"), aliases: o.all("--alias") };
    checkEndpoint(engine, n, attachment, daemon);
    if (c.status === "running" && attachment.ip && takenOn(engine, n.name, c).has(attachment.ip)) daemon("Address already in use");
    engine.update(c.id, { networks: [...attachments(c).filter((a) => a.name !== "none"), attachment] });
    if (c.status === "running") {
      engine.update(c.id, { networks: assignAddresses(engine, engine.containers.find((x) => x.id === c.id)!) });
      emitNetwork(engine, n, "connect", c);
    }
    return "";
  },
  disconnect: (args, engine) => {
    const o = readOptions("network disconnect", args);
    requireArgs("network disconnect", o.positional, 2, "docker network disconnect [OPTIONS] NETWORK CONTAINER", true);
    const n = requireNetwork(engine, o.positional[0]);
    const c = findContainer(engine, o.positional[1]) ?? daemon(`No such container: ${o.positional[1]}`);
    if (!isOn(c, n.name)) daemon(`container ${c.id} is not connected to network ${n.name}`);
    if (n.name === "host") daemon("container cannot be disconnected from host network or connected to host network");
    const left = attachments(c).filter((a) => a.name !== n.name);
    engine.update(c.id, { networks: left.length > 0 ? left : [{ name: "none" }] });
    if (c.status === "running") emitNetwork(engine, n, "disconnect", c);
    return "";
  },
  prune: pruneCommand(
    "network prune",
    () => "WARNING! This will remove all custom networks not used by at least one container.",
    (engine, _, wanted) => {
      const names = pruneNetworks(engine, wanted);
      return names.length ? `Deleted Networks:\n${names.join("\n")}\n\n` : "";
    }
  ),
};

export const volume = group("volume", volumeCmds, { list: "ls", remove: "rm" });
export const network = group("network", networkCmds, { list: "ls", remove: "rm" });
