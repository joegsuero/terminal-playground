/** A container as `docker inspect` and `docker stats` see it. */
import type { DockerEngine } from "@/lib/DockerEngine";
import type { DockerContainer } from "@/types/types";
import { out } from "@/commands/linux/util";
import { rawText } from "@/lib/process";
import { detailsOf, parseMount, volumePath } from "./files";
import { healthJson, healthOf } from "./health";
import { macOf } from "./objects";
import { sizesOf, stateOf } from "./ps";
import { argvOf } from "./runtime";
import { CPUS, TOTAL_MEMORY } from "./runOptions";
import { memoryOf } from "./serve";
import { formatRows } from "./template";
import { attachments, containerIp, DockerCommandFunction, formatBinary, insidePort, noise, rangeOf, readOptions, requireContainer, shortId, stableId } from "./util";

const NEVER = "0001-01-01T00:00:00Z";
const byPort = <T>(entries: [string, T][]): Record<string, T> => Object.fromEntries(entries);

export const containerJson = (engine: DockerEngine, c: DockerContainer, size = false) => {
  const { config, platform } = detailsOf(engine, c.imageId, c.image);
  const [path, ...cmdArgs] = argvOf(engine, c);
  const entrypoint = config.entrypoint;
  const nets = attachments(c);
  const on = c.status === "running";
  const onBridge = nets.some((n) => n.name === "bridge");
  const health = healthOf(engine, c);
  const bindings = (ip: string) => byPort(c.ports.map((p) => [insidePort(c, p), [{ HostIp: c.bindings?.[p]?.ip ?? ip, HostPort: p.split(":")[0] }]]));
  const sizes = size ? sizesOf(engine, c) : undefined;
  const host = c.host ?? {};
  return {
    Id: c.id,
    Created: c.created,
    Path: path,
    Args: cmdArgs,
    State: {
      Status: stateOf(c),
      Running: on,
      Paused: !!c.paused,
      Restarting: !!c.restarting,
      OOMKilled: !!c.oomKilled,
      Dead: false,
      Pid: on ? hostPid(c) : 0,
      ExitCode: c.status === "stopped" ? c.exitCode ?? 0 : 0,
      Error: "",
      StartedAt: c.startedAt ?? NEVER,
      FinishedAt: c.finishedAt ?? NEVER,
      ...(c.health && { Health: { Status: c.health.status, FailingStreak: c.health.failing, Log: c.health.log.map((l) => ({ Start: l.start, End: l.end, ExitCode: l.code, Output: l.output })) } }),
    },
    Image: c.imageId ?? "",
    ResolvConfPath: `/var/lib/docker/containers/${c.id}/resolv.conf`,
    HostnamePath: `/var/lib/docker/containers/${c.id}/hostname`,
    HostsPath: `/var/lib/docker/containers/${c.id}/hosts`,
    LogPath: `/var/lib/docker/containers/${c.id}/${c.id}-json.log`,
    Name: `/${c.name}`,
    RestartCount: c.restarts ?? 0,
    Driver: "overlay2",
    Platform: "linux",
    ...(sizes && { SizeRw: sizes.own, SizeRootFs: sizes.all }),
    HostConfig: {
      Binds: c.mounts?.length ? c.mounts : null,
      ContainerIDFile: "",
      LogConfig: { Type: "json-file", Config: {} },
      NetworkMode: nets[0].name === "bridge" ? "bridge" : nets[0].name,
      PortBindings: bindings(""),
      RestartPolicy: { Name: (c.restart ?? "no").split(":")[0], MaximumRetryCount: Number(c.restart?.split(":")[1] ?? 0) },
      AutoRemove: !!c.autoRemove,
      CapAdd: null,
      CapDrop: null,
      Dns: [],
      DnsSearch: [],
      ExtraHosts: null,
      GroupAdd: null,
      IpcMode: "private",
      Links: c.links?.length ? c.links.map((l) => `/${l.split(":")[0]}:/${c.name}/${l.split(":")[1] ?? l.split(":")[0]}`) : null,
      Privileged: false,
      PublishAllPorts: false,
      ReadonlyRootfs: false,
      SecurityOpt: null,
      ...(c.tmpfs && { Tmpfs: Object.fromEntries(c.tmpfs.map((t) => [t, ""])) }),
      ShmSize: 67_108_864,
      CpuShares: 0,
      Memory: 0,
      NanoCpus: 0,
      CpusetCpus: "",
      Devices: [],
      MemoryReservation: 0,
      MemorySwap: 0,
      PidsLimit: null,
      Ulimits: [],
      ...host,
    },
    Mounts: [
      ...(c.mounts ?? []).map(parseMount).map(({ source, target, readOnly, isVolume }) =>
        isVolume
          ? { Type: "volume", Name: source, Source: volumePath(source), Destination: target, Driver: "local", Mode: readOnly ? "ro" : "z", RW: !readOnly, Propagation: "" }
          : { Type: "bind", Source: source, Destination: target, Mode: readOnly ? "ro" : "", RW: !readOnly, Propagation: "rprivate" }
      ),
    ],
    Config: {
      Hostname: c.hostname ?? shortId(c.id),
      Domainname: "",
      User: c.user ?? config.user,
      AttachStdin: false,
      AttachStdout: false,
      AttachStderr: false,
      ...(c.exposed?.length && { ExposedPorts: byPort(c.exposed.map((p) => [p, {}])) }),
      Tty: !!c.tty,
      OpenStdin: !!c.stdin,
      StdinOnce: false,
      Env: [...(c.env ?? []), ...config.env.filter((e) => !c.env?.some((x) => x.split("=")[0] === e.split("=")[0]))],
      Cmd: argvOf(engine, c).slice(entrypoint.length),
      ...(health && { Healthcheck: healthJson({ ...config.healthcheck, ...Object.fromEntries(Object.entries(c.healthcheck ?? {}).filter(([, v]) => v !== undefined)) }) }),
      Image: c.image,
      Volumes: config.volumes.length > 0 ? Object.fromEntries(config.volumes.map((v) => [v, {}])) : null,
      WorkingDir: c.workdir ?? config.workdir,
      Entrypoint: entrypoint.length > 0 ? entrypoint : null,
      OnBuild: null,
      Labels: { ...config.labels, ...c.labels },
      ...((c.stopSignal ?? config.stopSignal) && { StopSignal: c.stopSignal ?? config.stopSignal }),
      ...(c.stopTimeout !== undefined && { StopTimeout: c.stopTimeout }),
    },
    NetworkSettings: {
      Bridge: "",
      SandboxID: on ? stableId(`${c.id}/sandbox`) : "",
      Ports: on ? { ...byPort((c.exposed ?? []).map((p): [string, null] => [p, null])), ...bindings("0.0.0.0") } : {},
      Gateway: onBridge && on ? rangeOf(engine, "bridge")!.gateway : "",
      IPAddress: onBridge ? containerIp(c, "bridge") : "",
      IPPrefixLen: onBridge && on ? 16 : 0,
      MacAddress: onBridge ? macOf(containerIp(c, "bridge")) : "",
      Networks: Object.fromEntries(
        nets.map(({ name, aliases, ip: asked, fixed }) => {
          const ip = containerIp(c, name);
          const range = rangeOf(engine, name);
          return [
            name,
            {
              IPAMConfig: fixed ? { IPv4Address: asked } : null,
              Links: null,
              Aliases: name === "bridge" ? null : [...(aliases ?? []), c.name, shortId(c.id)],
              MacAddress: macOf(ip),
              DriverOpts: null,
              NetworkID: engine.networks.find((n) => n.name === name)?.id ?? "",
              EndpointID: ip ? stableId(`${c.id}/${name}`) : "",
              Gateway: ip && range ? range.gateway : "",
              IPAddress: ip,
              IPPrefixLen: ip && range ? range.bits : 0,
              DNSNames: name === "bridge" ? null : [...new Set([c.name, ...(aliases ?? []), shortId(c.id)])],
            },
          ];
        })
      ),
    },
    ...(platform && { ImageManifestDescriptor: { platform: { architecture: platform.split("/")[1], os: "linux" } } }),
  };
};

/** The number the host gives to the first process of a container. */
export const hostPid = (c: DockerContainer) => 4000 + Math.floor(noise(c.id) * 2000) + 1;

const STATS_HEADERS = { ID: "CONTAINER ID", Container: "CONTAINER", Name: "NAME", CPUPerc: "CPU %", MemUsage: "MEM USAGE / LIMIT", MemPerc: "MEM %", NetIO: "NET I/O", BlockIO: "BLOCK I/O", PIDs: "PIDS" };

/** Use of a container at a moment. Memory is that of its programs; the rest moves a little by itself. */
const statsOf = (engine: DockerEngine, c: DockerContainer, at: number, full: boolean) => {
  const process = engine.processes.get(c.id);
  const on = !!process;
  const n = (k: string, moving = false) => noise(c.id + k + (moving ? at : ""));
  const limit = (c.host?.Memory as number | undefined) || TOTAL_MEMORY;
  const memory = on ? Math.min(memoryOf(process.session) + n("mem", true) * 300_000, limit) : 0;
  const busy = on ? process.session.machine.list().reduce((sum, p) => sum + (p.busy ?? 0), 0) : 0;
  const cpus = c.host?.NanoCpus ? (c.host.NanoCpus as number) / 1e9 : CPUS;
  const cpu = c.paused ? 0 : Math.min(cpus * 100, busy * 100 + n("cpu") * 0.2 + n("cpu", true) * 0.2 - (busy ? 0.4 : 0));
  const up = (Date.now() - Date.parse(c.startedAt ?? "")) / 1000 || 0;
  return {
    ID: full ? c.id : shortId(c.id),
    Container: full ? c.id : shortId(c.id),
    Name: c.name,
    CPUPerc: on ? `${Math.max(0, cpu).toFixed(2)}%` : "0.00%",
    MemUsage: on ? `${formatBinary(memory)} / ${formatBinary(limit)}` : "0B / 0B",
    MemPerc: on ? `${((memory / limit) * 100).toFixed(2)}%` : "0.00%",
    NetIO: on ? `${(1 + n("rx") + up * 0.02).toFixed(2)}kB / ${Math.floor(n("tx") * 400)}B` : "0B / 0B",
    BlockIO: on ? `${(n("blk") * 10).toFixed(1)}MB / 0B` : "0B / 0B",
    PIDs: on ? String(process.session.machine.list().length) : "0",
  };
};

export const stats: DockerCommandFunction = function* (args, engine, { io }) {
  const o = readOptions("stats", args);
  const wanted = o.positional.map((ref) => requireContainer(engine, ref).id);
  const format = o.get("--format");
  const show = () => {
    const list = engine.containers.filter((c) => (wanted.length > 0 ? wanted.includes(c.id) : o.has("-a", "--all") || c.status === "running"));
    return formatRows(format === undefined || format === "table" ? "table {{.ID}}\t{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.NetIO}}\t{{.BlockIO}}\t{{.PIDs}}" : format, list.map((c) => statsOf(engine, c, Math.floor(Date.now() / 1000), o.has("--no-trunc"))), STATS_HEADERS);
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
