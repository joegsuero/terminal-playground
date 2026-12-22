/** `docker volume …` and `docker network …`. */
import type { DockerEngine, DockerNetwork, DockerVolume } from "@/lib/DockerEngine";
import { createVolumeFiles, removeVolumeFiles, volumePath } from "./files";
import { applyFormat, formatRows } from "./template";
import {
  assignAddresses,
  DockerCommandFunction,
  formatSize,
  keep,
  pruneCommand,
  attachments,
  containerIp,
  freeSubnet,
  isOn,
  fail,
  findContainer,
  group,
  newId,
  parseOptions,
  requireArgs,
  shortId,
  subnetOf,
} from "./util";

const now = () => new Date().toISOString();

// ---- Volumes --------------------------------------------------------------------

const volumeUsers = (engine: DockerEngine, name: string) =>
  engine.containers.filter((c) => (c.mounts ?? []).some((m) => m.split(":")[0] === name));

export const volumeSize = (engine: DockerEngine, name: string): number => {
  const add = (dir: string): number => engine.host.list(dir).reduce((n, i) => n + (i.type === "directory" ? add(`${dir}/${i.name}`) : i.size), 0);
  return add(volumePath(name));
};

export const volumeJson = (v: DockerVolume) => ({
  CreatedAt: v.createdAt,
  Driver: v.driver,
  Labels: null,
  Mountpoint: volumePath(v.name),
  Name: v.name,
  Options: null,
  Scope: "local",
});

const volumeCmds: Record<string, DockerCommandFunction> = {
  create: (args, engine) => {
    const o = parseOptions("volume create", args, { value: ["-d", "--driver", "--name", "-o", "--opt", "--label"] });
    const name = o.positional[0] ?? o.get("--name") ?? newId();
    if (!engine.volumes.some((v) => v.name === name)) {
      engine.volumes = [...engine.volumes, { name, driver: o.get("-d", "--driver") ?? "local", createdAt: now() }];
      createVolumeFiles(engine, name);
    }
    return name;
  },
  ls: (args, engine) => {
    const o = parseOptions("volume ls", args, { bool: ["-q", "--quiet"], value: ["-f", "--filter", "--format"] });
    const list = keep(engine.volumes, o.all("-f", "--filter"), {
      dangling: (v, want) => (volumeUsers(engine, v.name).length === 0) === (want === "true"),
      name: (v, want) => v.name.includes(want),
      driver: (v, want) => v.driver === want,
    });
    if (o.has("-q", "--quiet")) return list.map((v) => v.name).join("\n");
    const rows = list.map((v) => ({ Driver: v.driver, Name: v.name, Mountpoint: volumePath(v.name), Scope: "local", Size: formatSize(volumeSize(engine, v.name)) }));
    return formatRows(o.get("--format") ?? "table {{.Driver}}\t{{.Name}}", rows, { Driver: "DRIVER", Name: "VOLUME NAME", Mountpoint: "MOUNTPOINT", Scope: "SCOPE", Size: "SIZE" });
  },
  inspect: (args, engine) => {
    const o = parseOptions("volume inspect", args, { value: ["-f", "--format"] });
    requireArgs("volume inspect", o.positional, 1, "docker volume inspect [OPTIONS] VOLUME [VOLUME...]");
    const found = o.positional.map((n) => engine.volumes.find((v) => v.name === n));
    const missing = o.positional.filter((_, i) => !found[i]);
    const format = o.get("-f", "--format");
    const list = found.filter(Boolean).map((v) => volumeJson(v!));
    return {
      out: format ? list.map((v) => applyFormat(format, v)).join("\n") : JSON.stringify(list, null, 4),
      err: missing.map((n) => `Error response from daemon: get ${n}: no such volume`).join("\n") || undefined,
    };
  },
  rm: (args, engine) => {
    const o = parseOptions("volume rm", args, { bool: ["-f", "--force"] });
    requireArgs("volume rm", o.positional, 1, "docker volume rm [OPTIONS] VOLUME [VOLUME...]");
    const out: string[] = [];
    const err: string[] = [];
    for (const name of o.positional) {
      if (!engine.volumes.some((v) => v.name === name)) {
        if (!o.has("-f", "--force")) err.push(`Error response from daemon: get ${name}: no such volume`);
        continue;
      }
      const users = volumeUsers(engine, name);
      if (users.length) {
        err.push(`Error response from daemon: remove ${name}: volume is in use - [${users.map((c) => c.id).join(", ")}]`);
        continue;
      }
      engine.volumes = engine.volumes.filter((v) => v.name !== name);
      removeVolumeFiles(engine, name);
      out.push(name);
    }
    return { out: out.join("\n") || undefined, err: err.join("\n") || undefined };
  },
  prune: pruneCommand(
    "volume prune",
    ["-a", "--all"],
    (o) => `WARNING! This will remove ${o.has("-a", "--all") ? "all" : "anonymous"} local volumes not used by at least one container.`,
    (engine, o) => {
      // Without -a only the ones Docker named itself go.
      const gone = engine.volumes.filter((v) => !volumeUsers(engine, v.name).length && (o.has("-a", "--all") || /^[0-9a-f]{64}$/.test(v.name)));
      const freed = gone.reduce((n, v) => n + volumeSize(engine, v.name), 0);
      engine.volumes = engine.volumes.filter((v) => !gone.includes(v));
      gone.forEach((v) => removeVolumeFiles(engine, v.name));
      return `${gone.length ? `Deleted Volumes:\n${gone.map((v) => v.name).join("\n")}\n\n` : ""}Total reclaimed space: ${formatSize(freed)}`;
    }
  ),
};

// ---- Networks -------------------------------------------------------------------

const findNetwork = (engine: DockerEngine, ref: string) =>
  engine.networks.find((n) => n.name === ref || (ref.length >= 3 && n.id.startsWith(ref)));

const networkUsers = (engine: DockerEngine, n: DockerNetwork) =>
  engine.containers.filter((c) => isOn(c, n.name));

/** Docker makes the hardware address from the IP. */
export const macOf = (ip: string) => (ip ? `02:42:${ip.split(".").map((n) => Number(n).toString(16).padStart(2, "0")).join(":")}` : "");

export const networkJson = (engine: DockerEngine, n: DockerNetwork) => {
  const subnet = subnetOf(engine, n.name);
  return {
    Name: n.name,
    Id: n.id,
    Created: n.createdAt,
    Scope: "local",
    Driver: n.driver,
    EnableIPv6: false,
    IPAM: { Driver: "default", Options: null, Config: subnet ? [{ Subnet: `${subnet}.0.0/16`, Gateway: `${subnet}.0.1` }] : [] },
    Internal: !!n.internal,
    Attachable: false,
    Containers: Object.fromEntries(
      networkUsers(engine, n)
        .filter((c) => c.status === "running")
        .map((c) => {
          const ip = containerIp(c, n.name);
          return [c.id, { Name: c.name, EndpointID: newId(), MacAddress: macOf(ip), IPv4Address: ip ? `${ip}/16` : "", IPv6Address: "" }];
        })
    ),
    Options: {},
    Labels: {},
  };
};

const networkCmds: Record<string, DockerCommandFunction> = {
  create: (args, engine) => {
    const o = parseOptions("network create", args, {
      bool: ["--internal", "--attachable", "--ipv6"],
      value: ["-d", "--driver", "--subnet", "--gateway", "--ip-range", "-o", "--opt", "--label"],
    });
    requireArgs("network create", o.positional, 1, "docker network create [OPTIONS] NETWORK", true);
    const name = o.positional[0];
    if (engine.networks.some((n) => n.name === name)) fail(`Error response from daemon: network with name ${name} already exists`);
    const driver = o.get("-d", "--driver") ?? "bridge";
    if (!["bridge", "overlay", "macvlan", "ipvlan"].includes(driver)) fail(`Error response from daemon: plugin "${driver}" not found`);
    const id = newId();
    const subnet = o.get("--subnet")?.match(/^(\d+\.\d+)\.\d+\.\d+\/\d+$/)?.[1];
    if (o.get("--subnet") && !subnet) fail(`Error response from daemon: invalid network config:\ninvalid subnet ${o.get("--subnet")}: invalid CIDR block notation`);
    if (subnet && engine.networks.some((n) => subnetOf(engine, n.name) === subnet)) fail("Error response from daemon: Pool overlaps with other one on this address space");
    engine.networks = [...engine.networks, { id, name, driver, createdAt: now(), subnet: driver === "bridge" ? subnet ?? freeSubnet(engine) : undefined, internal: o.has("--internal") || undefined }];
    return id;
  },
  ls: (args, engine) => {
    const o = parseOptions("network ls", args, { bool: ["-q", "--quiet", "--no-trunc"], value: ["-f", "--filter", "--format"] });
    const list = keep(engine.networks, o.all("-f", "--filter"), {
      name: (n, want) => n.name.includes(want),
      driver: (n, want) => n.driver === want,
      type: (n, want) => (n.builtin ? "builtin" : "custom") === want,
    });
    if (o.has("-q", "--quiet")) return list.map((n) => shortId(n.id)).join("\n");
    const rows = list.map((n) => ({ ID: o.has("--no-trunc") ? n.id : shortId(n.id), Name: n.name, Driver: n.driver, Scope: "local" }));
    return formatRows(o.get("--format") ?? "table {{.ID}}\t{{.Name}}\t{{.Driver}}\t{{.Scope}}", rows, { ID: "NETWORK ID", Name: "NAME", Driver: "DRIVER", Scope: "SCOPE" });
  },
  inspect: (args, engine) => {
    const o = parseOptions("network inspect", args, { bool: ["-v", "--verbose"], value: ["-f", "--format"] });
    requireArgs("network inspect", o.positional, 1, "docker network inspect [OPTIONS] NETWORK [NETWORK...]");
    const found = o.positional.map((r) => findNetwork(engine, r));
    const missing = o.positional.filter((_, i) => !found[i]);
    const format = o.get("-f", "--format");
    const list = found.filter(Boolean).map((n) => networkJson(engine, n!));
    return {
      out: format ? list.map((n) => applyFormat(format, n)).join("\n") : JSON.stringify(list, null, 4),
      err: missing.map((r) => `Error response from daemon: network ${r} not found`).join("\n") || undefined,
    };
  },
  rm: (args, engine) => {
    const o = parseOptions("network rm", args, { bool: ["-f", "--force"] });
    requireArgs("network rm", o.positional, 1, "docker network rm NETWORK [NETWORK...]");
    const out: string[] = [];
    const err: string[] = [];
    for (const ref of o.positional) {
      const n = findNetwork(engine, ref);
      if (!n) {
        err.push(`Error response from daemon: network ${ref} not found`);
      } else if (n.builtin) {
        err.push(`Error response from daemon: ${n.name} is a pre-defined network and cannot be removed`);
      } else if (networkUsers(engine, n).some((c) => c.status === "running")) {
        err.push(`Error response from daemon: error while removing network: network ${n.name} id ${n.id} has active endpoints`);
      } else {
        engine.networks = engine.networks.filter((x) => x !== n);
        out.push(ref);
      }
    }
    return { out: out.join("\n") || undefined, err: err.join("\n") || undefined };
  },
  connect: (args, engine) => {
    const o = parseOptions("network connect", args, { value: ["--alias", "--ip", "--link"] });
    requireArgs("network connect", o.positional, 2, "docker network connect [OPTIONS] NETWORK CONTAINER", true);
    const n = findNetwork(engine, o.positional[0]) ?? fail(`Error response from daemon: network ${o.positional[0]} not found`);
    const c = findContainer(engine, o.positional[1]) ?? fail(`Error response from daemon: No such container: ${o.positional[1]}`);
    if (isOn(c, n.name)) fail(`Error response from daemon: endpoint with name ${c.name} already exists in network ${n.name}`);
    if (isOn(c, "host") || n.name === "host") fail("Error response from daemon: cannot connect container to host network - container must be created in host network");
    const others = attachments(c).filter((a) => a.name !== "none");
    engine.update(c.id, { networks: [...others, { name: n.name, ip: o.get("--ip"), aliases: o.all("--alias") }] });
    const now = engine.containers.find((x) => x.id === c.id)!;
    if (c.status === "running") engine.update(c.id, { networks: assignAddresses(engine, now) });
    return "";
  },
  disconnect: (args, engine) => {
    const o = parseOptions("network disconnect", args, { bool: ["-f", "--force"] });
    requireArgs("network disconnect", o.positional, 2, "docker network disconnect [OPTIONS] NETWORK CONTAINER", true);
    const n = findNetwork(engine, o.positional[0]) ?? fail(`Error response from daemon: network ${o.positional[0]} not found`);
    const c = findContainer(engine, o.positional[1]) ?? fail(`Error response from daemon: No such container: ${o.positional[1]}`);
    if (!isOn(c, n.name)) fail(`Error response from daemon: container ${c.id} is not connected to network ${n.name}`);
    const left = attachments(c).filter((a) => a.name !== n.name);
    engine.update(c.id, { networks: left.length > 0 ? left : [{ name: "none" }] });
    return "";
  },
  prune: pruneCommand(
    "network prune",
    [],
    () => "WARNING! This will remove all custom networks not used by at least one container.",
    (engine) => {
      const gone = engine.networks.filter((n) => !n.builtin && !networkUsers(engine, n).length);
      engine.networks = engine.networks.filter((n) => !gone.includes(n));
      return gone.length ? `Deleted Networks:\n${gone.map((n) => n.name).join("\n")}` : "";
    }
  ),
};

export const volume = group("volume", volumeCmds, { list: "ls", remove: "rm" });
export const network = group("network", networkCmds, { list: "ls", remove: "rm" });
export { findNetwork };
