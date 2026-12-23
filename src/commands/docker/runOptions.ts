/** The options of `docker run` and `docker create`: what they mean for a container, and what is wrong with them. */
import type { DockerEngine, DockerNetwork } from "@/lib/DockerEngine";
import type { ShellSession } from "@/lib/ShellSession";
import type { DockerContainer, HealthOptions, NetworkAttachment } from "@/types/types";
import type { ImageConfig } from "./catalog";
import { badVolumeName, createVolume, isVolumeName } from "./files";
import { signalName } from "./runtime";
import { fail, findContainer, newId, noise, parseBytes, parseDuration, ParsedOptions, rangeOf } from "./util";

/** The computer Docker runs on. */
export const CPUS = 4;
export const TOTAL_MEMORY = 8_192_000_000;

/** An option the client itself does not understand. */
const badValue = (cmd: string, value: string, flag: string, why: string): never => fail(`invalid argument "${value}" for "${flag}" flag: ${why}\nSee 'docker ${cmd} --help'.`, undefined, 125);
/** One it understands, but that cannot be. */
const refuse = (cmd: string, why: string): never => fail(`docker: ${why}.\nSee 'docker ${cmd} --help'.`);
const daemon = (why: string): never => fail(`docker: Error response from daemon: ${why}.\nSee 'docker run --help'.`);

// ---- Ports ----------------------------------------------------------------------

const range = (text: string): number[] | null => {
  const m = text.match(/^(\d+)(?:-(\d+))?$/);
  if (!m) return null;
  const [from, to] = [Number(m[1]), Number(m[2] ?? m[1])];
  return to < from || to > 65535 ? null : Array.from({ length: to - from + 1 }, (_, i) => from + i);
};

/** "80", "80/udp", "3000-3005" -> "80/tcp"... */
export const exposedPorts = (cmd: string, specs: string[]): string[] =>
  specs.flatMap((spec) => {
    const [ports, proto = "tcp"] = spec.split("/");
    return (range(ports) ?? refuse(cmd, `invalid range format for --expose: ${spec}, error: invalid port`)).map((p) => `${p}/${proto}`);
  });

type Published = Pick<DockerContainer, "ports" | "bindings" | "exposed">;

/** -p, -P, --expose and what the image declares. */
export const readPorts = (cmd: string, o: ParsedOptions, image: ImageConfig, engine: DockerEngine): Published => {
  const ports: string[] = [];
  const bindings: NonNullable<DockerContainer["bindings"]> = {};
  const taken = new Set(engine.containers.flatMap((c) => c.ports.map((p) => p.split(":")[0])));
  const free = (seed: string) => {
    let port = 32768 + Math.floor(noise(seed + engine.containers.length) * 1000);
    while (taken.has(String(port))) port++;
    taken.add(String(port));
    return port;
  };
  const publish = (host: number, inside: number, proto: string, ip?: string) => {
    const key = `${host}:${inside}`;
    ports.push(key);
    if (ip || proto === "udp") bindings[key] = { ...(ip && { ip }), ...(proto === "udp" && { udp: true }) };
  };
  for (const spec of o.all("-p", "--publish")) {
    const m = spec.match(/^(?:(\[[^\]]*\]|[^:]*):)?(?:([^:]*):)?([^:/]*)(?:\/(.*))?$/) ?? refuse(cmd, `invalid containerPort: ${spec}`);
    const [ip, host] = m[2] === undefined ? [undefined, m[1]] : [m[1] || undefined, m[2]];
    const proto = m[4]?.toLowerCase() ?? "tcp";
    if (m[3] === "") refuse(cmd, `no port specified: ${spec}<empty>`);
    if (ip && !/^(\d{1,3}(\.\d{1,3}){3}|\[[\da-f:]+\])$/i.test(ip)) refuse(cmd, `invalid IP address: ${ip}`);
    if (!["tcp", "udp", "sctp"].includes(proto)) refuse(cmd, `invalid proto: ${proto}`);
    const inside = range(m[3]) ?? refuse(cmd, `invalid containerPort: ${m[3]}`);
    if (!host) inside.forEach((p) => publish(free(spec + p), p, proto, ip));
    else {
      const outside = range(host) ?? refuse(cmd, `invalid hostPort: ${host}`);
      if (inside.length === 1 && outside.length > 1) publish(outside.find((p) => !taken.has(String(p))) ?? outside[0], inside[0], proto, ip);
      else if (outside.length !== inside.length) refuse(cmd, `invalid ranges specified for container and host Ports: ${m[3]} and ${host}`);
      else inside.forEach((p, i) => publish(outside[i], p, proto, ip));
    }
  }
  const declared = [...new Set([...image.ports.map((p) => `${p}/tcp`), ...(image.udp ?? []).map((p) => `${p}/udp`), ...exposedPorts(cmd, o.all("--expose"))])];
  const inside = new Set(ports.map((p) => `${p.split(":")[1]}/${bindings[p]?.udp ? "udp" : "tcp"}`));
  if (o.has("-P", "--publish-all")) for (const d of declared) if (!inside.has(d)) publish(free(d), parseInt(d, 10), d.split("/")[1]);
  return { ports, bindings: Object.keys(bindings).length > 0 ? bindings : undefined, exposed: declared.length > 0 ? declared : undefined };
};

// ---- Mounts ------------------------------------------------------------------------

const MOUNT_KEYS = new Set(["type", "source", "src", "target", "destination", "dst", "readonly", "ro", "bind-propagation", "bind-nonrecursive", "bind-recursive", "consistency", "volume-nocopy", "volume-label", "volume-driver", "volume-opt", "volume-subpath", "tmpfs-size", "tmpfs-mode"]);

/** -v, --mount, --volumes-from and --tmpfs. Volumes that do not exist are created. */
export const readMounts = (cmd: string, o: ParsedOptions, image: string[], engine: DockerEngine, session: ShellSession): Pick<DockerContainer, "mounts" | "tmpfs"> => {
  const all: { source: string; target: string; readOnly: boolean }[] = [];
  const tmpfs: string[] = [];
  const absolute = (target: string, type: string) => target.startsWith("/") || daemon(`invalid mount config for type "${type}": invalid mount path: '${target}' mount path must be absolute`);
  for (const from of o.all("--volumes-from")) {
    const [ref, mode] = from.split(":");
    const other = findContainer(engine, ref) ?? daemon(`No such container: ${ref}`);
    for (const m of other.mounts ?? []) {
      const [source, target, own] = m.split(":");
      all.push({ source, target, readOnly: own === "ro" || mode === "ro" });
    }
  }
  for (const v of o.all("-v", "--volume")) {
    const parts = v.split(":");
    // -v /data alone: a volume with no name.
    const [source, target, mode] = parts.length === 1 ? [newId(), parts[0]] : parts;
    if (!target?.startsWith("/")) refuse(cmd, `Error response from daemon: invalid volume specification: '${v}': invalid mount config for type "volume": invalid mount path: '${target ?? ""}' mount path must be absolute`);
    if (mode !== undefined && !/^(ro|rw|z|Z|r?(shared|slave|private)|(no)?copy|cached|delegated|consistent)(,(ro|rw|z|Z|r?(shared|slave|private)|(no)?copy|cached|delegated|consistent))*$/.test(mode)) refuse(cmd, `Error response from daemon: invalid mode: ${mode}`);
    all.push({ source, target, readOnly: (mode ?? "").split(",").includes("ro") });
  }
  for (const m of o.all("--mount")) {
    const bad = (why: string) => badValue(cmd, m, "--mount", why);
    const given: Record<string, string> = {};
    for (const field of m.split(",")) {
      const [key, value] = field.split(/=(.*)/s);
      if (!MOUNT_KEYS.has(key.toLowerCase())) bad(value === undefined ? `invalid field '${field}' must be a key=value pair` : `unexpected key '${key}' in '${field}'`);
      if (value === undefined && !["readonly", "ro", "volume-nocopy", "bind-nonrecursive"].includes(key)) bad(`invalid field '${field}' must be a key=value pair`);
      given[key.toLowerCase()] = value ?? "true";
    }
    const type = given.type ?? "volume";
    const target = given.target ?? given.destination ?? given.dst ?? bad("target is required");
    const source = given.source ?? given.src;
    if (!["bind", "volume", "tmpfs", "npipe", "cluster", "image"].includes(type)) daemon(`mount type unknown: "${type}"`);
    absolute(target, type);
    if (type === "tmpfs") {
      if (source !== undefined) daemon('invalid mount config for type "tmpfs": field Source must not be specified');
      tmpfs.push(target);
      continue;
    }
    if (type === "bind") {
      if (!source) daemon('invalid mount config for type "bind": field Source must not be empty');
      if (!source.startsWith("/") && !source.startsWith("~")) daemon(`invalid mount config for type "bind": invalid mount path: '${source}' mount path must be absolute`);
      if (!session.vfs.exists(session.resolvePath(source))) refuse(cmd, `Error response from daemon: invalid mount config for type "bind": bind source path does not exist: ${source}`);
    }
    const flag = given.readonly ?? given.ro;
    all.push({ source: source ?? newId(), target, readOnly: flag !== undefined && !/^(0|false)$/i.test(flag) });
  }
  for (const t of o.all("--tmpfs")) {
    const [at] = t.split(":");
    absolute(at, "tmpfs");
    tmpfs.push(at);
  }
  const clean = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);
  const used = new Set<string>();
  for (const target of [...all.map((m) => clean(m.target)), ...tmpfs.map(clean)]) {
    if (used.has(target)) daemon(`Duplicate mount point: ${target}`);
    used.add(target);
  }
  // What the image asks for, where nobody put anything else.
  for (const target of image) if (!used.has(clean(target))) all.push({ source: newId(), target, readOnly: false });

  const mounts = all.map(({ source, target, readOnly }) => {
    let from = source;
    if (/^[/.~]/.test(source)) from = session.resolvePath(source);
    else {
      if (!isVolumeName(source)) daemon(badVolumeName(source));
      createVolume(engine, source);
    }
    return `${from}:${clean(target)}${readOnly ? ":ro" : ""}`;
  });
  return { mounts, tmpfs: tmpfs.length > 0 ? tmpfs.map(clean) : undefined };
};

// ---- Environment and labels ----------------------------------------------------------

const readList = (cmd: string, file: string, session: ShellSession): string[] => {
  const text = session.readForRedirect(file);
  if ("error" in text) return refuse(cmd, `open ${file}: ${text.error.toLowerCase()}`);
  return text.content.split("\n").map((l) => l.trimStart()).filter((l) => l && !l.startsWith("#"));
};

/** -e NAME=value, -e NAME (the shell's own value) and --env-file. */
export const readEnv = (list: string[], files: string[], session: ShellSession, cmd = "run"): string[] => {
  const given = (e: string) => (e.includes("=") ? [e] : session.envVars[e] !== undefined ? [`${e}=${session.envVars[e]}`] : []);
  const fromFiles = files.flatMap((f) =>
    readList(cmd, f, session).flatMap((l) => {
      const [name] = l.split("=");
      if (/\s/.test(name)) refuse(cmd, `poorly formatted environment: variable '${name}' contains whitespaces`);
      return given(l);
    })
  );
  return [...fromFiles, ...list.flatMap(given)];
};

/** "a=1", "b" -> {a: "1", b: ""}. */
export const readLabels = (list: string[]): Record<string, string> => Object.fromEntries(list.map((l) => [l.split("=")[0], l.split(/=(.*)/s)[1] ?? ""]));
export const labelsFrom = (cmd: string, o: ParsedOptions, session: ShellSession) => readLabels([...o.all("--label-file").flatMap((f) => readList(cmd, f, session)), ...o.all("-l", "--label")]);

// ---- Networks ------------------------------------------------------------------------

/** Whether a container can have that alias and that address on a network. */
export const checkEndpoint = (engine: DockerEngine, network: DockerNetwork, a: NetworkAttachment, complain: (why: string) => never): void => {
  if (network.builtin && a.aliases?.length) complain("network-scoped alias is supported only for containers in user defined networks");
  if (a.ip === undefined) return;
  if (network.builtin) complain("user specified IP address is supported on user defined networks only");
  if (!network.cidr) complain("user specified IP address is supported only when connecting to networks with user configured subnets");
  if (!rangeOf(engine, network.name)?.contains(a.ip)) complain(`invalid config for network ${network.name}: invalid endpoint settings:\nno configured subnet contains IP address ${a.ip}`);
  a.fixed = true;
};

export const readNetworks = (cmd: string, o: ParsedOptions, engine: DockerEngine): NetworkAttachment[] => {
  const given = o.all("--network", "--net");
  const aliases = o.all("--network-alias", "--net-alias");
  const ip = o.get("--ip");
  const list = (given.length > 0 ? given : ["bridge"]).map((spec, i): NetworkAttachment => {
    const own: NetworkAttachment = { name: spec === "default" ? "bridge" : spec, aliases: i === 0 ? aliases : [], ip: i === 0 ? ip : undefined };
    if (!spec.includes("=")) return own;
    // The long form: name=net,alias=web,ip=10.0.0.5
    for (const field of spec.split(",")) {
      const [key, value = ""] = field.split(/=(.*)/s);
      if (key === "name") own.name = value;
      else if (key === "alias") own.aliases = [...own.aliases!, value];
      else if (key === "ip") own.ip = value;
      else badValue(cmd, spec, "--network", `invalid field ${key}`);
    }
    return own;
  });
  for (const n of list) {
    if (/^container:/.test(n.name)) fail("", "(sharing the network of another container, --network container:NAME, is not simulated here: put both on a network of your own and use their names)");
    const network = engine.networks.find((x) => x.name === n.name || (n.name.length >= 12 && x.id.startsWith(n.name))) ?? fail(`docker: Error response from daemon: network ${n.name} not found.`);
    n.name = network.name;
    if (list.length > 1 && ["host", "none"].includes(n.name)) daemon(`conflicting options: cannot attach both user-defined and non-user-defined network-modes`);
    checkEndpoint(engine, network, n, daemon);
  }
  return list;
};

// ---- Health ---------------------------------------------------------------------------

const secondsOf = (cmd: string, o: ParsedOptions, flag: string): number | undefined => {
  const text = o.get(flag);
  if (text === undefined) return undefined;
  const ms = parseDuration(text) ?? badValue(cmd, text, flag, /^\d+(\.\d+)?$/.test(text) ? `time: missing unit in duration "${text}"` : `time: invalid duration "${text}"`);
  return ms / 1000;
};

export const readHealth = (cmd: string, o: ParsedOptions): HealthOptions | undefined => {
  const command = o.get("--health-cmd");
  const retries = o.get("--health-retries");
  const health: HealthOptions = {
    test: command === undefined || command === "" ? undefined : ["CMD-SHELL", command],
    interval: secondsOf(cmd, o, "--health-interval") || undefined,
    timeout: secondsOf(cmd, o, "--health-timeout") || undefined,
    startPeriod: secondsOf(cmd, o, "--health-start-period") || undefined,
    startInterval: secondsOf(cmd, o, "--health-start-interval") || undefined,
    retries: retries === undefined ? undefined : wholeNumber(cmd, retries, "--health-retries") || undefined,
  };
  const some = Object.values(health).some((v) => v !== undefined);
  if (o.has("--no-healthcheck")) return some ? refuse(cmd, "--no-healthcheck conflicts with --health-* options") : { test: ["NONE"] };
  return some ? health : undefined;
};

const wholeNumber = (cmd: string, text: string, flag: string): number => (/^-?\d+$/.test(text) ? Number(text) : badValue(cmd, text, flag, `strconv.ParseInt: parsing "${text}": invalid syntax`));

// ---- Limits and the rest of HostConfig ---------------------------------------------------

const CAPABILITIES = new Set(
  "ALL AUDIT_CONTROL AUDIT_READ AUDIT_WRITE BLOCK_SUSPEND BPF CHECKPOINT_RESTORE CHOWN DAC_OVERRIDE DAC_READ_SEARCH FOWNER FSETID IPC_LOCK IPC_OWNER KILL LEASE LINUX_IMMUTABLE MAC_ADMIN MAC_OVERRIDE MKNOD NET_ADMIN NET_BIND_SERVICE NET_BROADCAST NET_RAW PERFMON SETFCAP SETGID SETPCAP SETUID SYSLOG SYS_ADMIN SYS_BOOT SYS_CHROOT SYS_MODULE SYS_NICE SYS_PACCT SYS_PTRACE SYS_RAWIO SYS_RESOURCE SYS_TIME SYS_TTY_CONFIG WAKE_ALARM".split(" ")
);
const LOG_DRIVERS: Record<string, string[] | null> = {
  "json-file": ["max-size", "max-file", "compress", "labels", "labels-regex", "env", "env-regex", "tag"],
  local: ["max-size", "max-file", "compress"],
  none: [],
  journald: null, syslog: null, gelf: null, fluentd: null, awslogs: null, splunk: null, gcplogs: null, etwlogs: null,
};

const bytes = (cmd: string, o: ParsedOptions, flag: string, ...names: string[]): number | undefined => {
  const text = o.get(...names);
  if (text === undefined) return undefined;
  if (text === "-1") return -1;
  return parseBytes(text) ?? badValue(cmd, text, flag, `invalid size: '${text}'`);
};

/** Memory and CPU: the same for `run` and `update`. `before` is what the container already had. */
export const readLimits = (cmd: string, o: ParsedOptions, before: Record<string, unknown> = {}, complain: (why: string) => never = daemon): Record<string, unknown> => {
  const limits: Record<string, unknown> = {};
  const memory = bytes(cmd, o, "-m, --memory", "-m", "--memory");
  const swap = bytes(cmd, o, "--memory-swap", "--memory-swap");
  const reserved = bytes(cmd, o, "--memory-reservation", "--memory-reservation");
  if (memory !== undefined && memory !== 0) {
    if (memory < 6 * 1024 ** 2) complain("Minimum memory limit allowed is 6MB");
    if (swap !== undefined && swap > 0 && swap < memory) complain("Minimum memoryswap limit should be larger than memory limit, see usage");
    const old = before.MemorySwap as number | undefined;
    if (swap === undefined && old && old > 0 && memory > old) complain("Memory limit should be smaller than already set memoryswap limit, update the memoryswap at the same time");
    limits.Memory = memory;
  }
  if (swap !== undefined && swap > 0 && !(memory ?? before.Memory)) complain("You should always set the Memory limit when using Memoryswap limit, see usage");
  if (swap !== undefined) limits.MemorySwap = swap;
  else if (memory && before.MemorySwap === undefined) limits.MemorySwap = memory * 2;
  if (reserved !== undefined) {
    if (memory && reserved > memory) complain("Minimum memory limit can not be less than memory reservation limit, see usage");
    limits.MemoryReservation = reserved;
  }
  const cpus = o.get("--cpus");
  if (cpus !== undefined) {
    if (!/^\d*\.?\d+$/.test(cpus)) badValue(cmd, cpus, "--cpus", `failed to parse ${cpus} as a rational number`);
    const n = Number(cpus);
    if (n > CPUS || (n > 0 && n < 0.01)) complain(`range of CPUs is from 0.01 to ${CPUS}.00, as there are only ${CPUS} CPUs available`);
    limits.NanoCpus = Math.round(n * 1e9);
  }
  const shares = o.get("-c", "--cpu-shares");
  if (shares !== undefined) limits.CpuShares = wholeNumber(cmd, shares, "-c, --cpu-shares");
  const set = o.get("--cpuset-cpus");
  if (set !== undefined) {
    const wanted = set.split(",").flatMap((s) => range(s) ?? complain(`Invalid value ${set} for cpuset cpus`));
    if (wanted.some((n) => n >= CPUS)) complain(`Requested CPUs are not available - requested ${set}, available: 0-${CPUS - 1}`);
    limits.CpusetCpus = set;
  }
  const pids = o.get("--pids-limit");
  if (pids !== undefined) limits.PidsLimit = wholeNumber(cmd, pids, "--pids-limit");
  return limits;
};

const capabilities = (list: string[], field: string): string[] | undefined => {
  if (list.length === 0) return undefined;
  return list.map((c) => {
    const name = c.toUpperCase().replace(/^CAP_/, "");
    return CAPABILITIES.has(name) ? (name === "ALL" ? name : `CAP_${name}`) : daemon(`invalid ${field}: unknown capability: "CAP_${name}"`);
  });
};

export const readHost = (cmd: string, o: ParsedOptions): Record<string, unknown> | undefined => {
  const host: Record<string, unknown> = readLimits(cmd, o);
  const set = (key: string, value: unknown) => {
    if (value !== undefined && value !== false && !(Array.isArray(value) && value.length === 0)) host[key] = value;
  };
  set("Privileged", o.has("--privileged"));
  set("ReadonlyRootfs", o.has("--read-only"));
  set("Init", o.has("--init"));
  set("CapAdd", capabilities(o.all("--cap-add"), "CapAdd"));
  set("CapDrop", capabilities(o.all("--cap-drop"), "CapDrop"));
  set("GroupAdd", o.all("--group-add"));
  set("SecurityOpt", o.all("--security-opt"));
  set("IpcMode", o.get("--ipc"));
  set("ShmSize", bytes(cmd, o, "--shm-size", "--shm-size"));
  set("Dns", o.all("--dns").map((d) => (/^[\d.]+$|^[\da-f:]+$/i.test(d) ? d : badValue(cmd, d, "--dns", `${d} is not an ip address`))));
  set("DnsSearch", o.all("--dns-search"));
  set("ExtraHosts", o.all("--add-host").map((h) => {
    const m = h.match(/^([^:=]+)[:=](.+)$/) ?? badValue(cmd, h, "--add-host", `bad format for add-host: "${h}"`);
    if (m[2] !== "host-gateway" && !/^[\d.]+$|^\[?[\da-f:]+\]?$/i.test(m[2])) badValue(cmd, h, "--add-host", `invalid IP address in add-host: "${m[2]}"`);
    return `${m[1]}:${m[2]}`;
  }));
  set("Ulimits", o.all("--ulimit").map((u) => {
    const m = u.match(/^(\w+)=(-?\d+)(?::(-?\d+))?$/) ?? badValue(cmd, u, "--ulimit", `invalid ulimit argument: ${u}`);
    const [soft, hard] = [Number(m[2]), Number(m[3] ?? m[2])];
    if (hard !== -1 && soft > hard) badValue(cmd, u, "--ulimit", `ulimit soft limit must be less than or equal to hard limit: ${soft} > ${hard}`);
    return { Name: m[1], Hard: hard, Soft: soft };
  }));
  set("Devices", o.all("--device").map((d) => {
    const [from, to = from, mode = "rwm"] = d.split(":");
    return { PathOnHost: from, PathInContainer: to, CgroupPermissions: mode };
  }));
  if (o.all("--sysctl").length > 0) host.Sysctls = readLabels(o.all("--sysctl"));
  const gpus = o.get("--gpus");
  if (gpus !== undefined) host.DeviceRequests = [{ Driver: "", Count: gpus === "all" ? -1 : Number(gpus) || 0, DeviceIDs: null, Capabilities: [["gpu"]], Options: {} }];

  const driver = o.get("--log-driver");
  const config = readLabels(o.all("--log-opt"));
  if (driver !== undefined || Object.keys(config).length > 0) {
    const name = driver ?? "json-file";
    const known = Object.hasOwn(LOG_DRIVERS, name) ? LOG_DRIVERS[name] : daemon(`error looking up logging plugin ${name}: plugin "${name}" not found`);
    if (known === null) fail("", `(the logging driver ${name} sends the logs to another system: there is none here. json-file, local and none work)`);
    for (const key of Object.keys(config)) if (!known!.includes(key)) daemon(`unknown log opt '${key}' for ${name} log driver`);
    const size = config["max-size"];
    if (size !== undefined && parseBytes(size) === null) daemon(`invalid size: '${size}'`);
    if (config["max-file"] !== undefined && size === undefined && name === "json-file" && Number(config["max-file"]) > 1) daemon("max-file cannot be used without max-size");
    host.LogConfig = { Type: name, Config: config };
  }
  return Object.keys(host).length > 0 ? host : undefined;
};

/** --stop-signal, or the -s of stop and kill. */
export const readSignal = (text: string | undefined, prefix = "docker: "): string | undefined =>
  text === undefined ? undefined : signalName(text) ? text : fail(`${prefix}Error response from daemon: invalid signal: ${text}${prefix && "."}`);
