/** The network of the cluster: names, addresses of pods and services, and what is behind them. */
import type { ContainerNetwork, ContainerSession } from "@/lib/ContainerSession";
import { askServer, Host, LOCAL, ParsedUrl, reply, request, Server, WebResult } from "@/lib/web";
import type { Cluster } from "./Cluster";
import type { KObject, Loose, Pod, Service } from "./types";

/**
 * The ports the programs of one container listen on. The containers of a pod
 * share their network, so each one finds the ports of the others taken.
 */
export class PodPorts extends Map<number, Server> {
  /** @param pod the ports of every container of the pod. */
  constructor(private readonly pod: Map<string, PodPorts>) {
    super();
  }
  owns(port: number): Server | undefined {
    return super.get(port);
  }
  get(port: number): Server | undefined {
    for (const other of this.pod?.values() ?? []) if (other !== this && other.owns(port)) return other.owns(port);
    return super.get(port);
  }
  has(port: number): boolean {
    return this.get(port) !== undefined;
  }
}

/** Who listens on a port of a pod. */
export const serverOf = (cluster: Cluster, pod: Pod, port: number): { server: Server; session: ContainerSession } | undefined => {
  if (!pod.spec!.nodeName) return undefined;
  const engine = cluster.engineOf(pod.spec!.nodeName);
  for (const { id } of Object.values(cluster.runs[pod.metadata.uid!]?.containers ?? {})) {
    const session = id ? engine.processes.get(id)?.session : undefined;
    const { servers } = session?.machine ?? {};
    const server = servers instanceof PodPorts ? servers.owns(port) : servers?.get(port);
    if (server) return { server, session: session! };
  }
  return undefined;
};

// ---- Names ----------------------------------------------------------------------------

const DOMAIN = "cluster.local";

/** What a name of the cluster stands for. */
interface Record {
  ips: string[];
  full: string;
  /** Another name to ask for: a service of type ExternalName. */
  alias?: string;
}

const addressesOf = (cluster: Cluster, s: KObject, ready = true): Loose[] => {
  const subsets: Loose[] = cluster.find("Endpoints", s.metadata.namespace, s.metadata.name)?.subsets ?? [];
  return subsets.flatMap((x) => (ready ? x.addresses ?? [] : [...(x.addresses ?? []), ...(x.notReadyAddresses ?? [])]));
};

/** A whole name: web.default.svc.cluster.local, web-0.web.default.svc.cluster.local. */
const exact = (cluster: Cluster, full: string): Record | null => {
  if (!full.endsWith(`.${DOMAIN}`)) return null;
  const parts = full.slice(0, -DOMAIN.length - 1).split(".");
  const type = parts.pop();
  const namespace = parts.pop();
  if (type === "pod" && parts.length === 1) return { ips: [parts[0].replace(/-/g, ".")], full };
  if (type !== "svc" || parts.length === 0 || parts.length > 2) return null;
  const service = cluster.find<Service>("Service", namespace, parts[parts.length - 1]);
  if (!service) return null;
  const { clusterIP, externalName, type: kind } = service.spec!;
  if (kind === "ExternalName") return { ips: [], full, alias: externalName };
  const headless = clusterIP === "None";
  if (parts.length === 2) {
    const one = addressesOf(cluster, service, !service.spec!.publishNotReadyAddresses).find((a) => a.hostname === parts[0]);
    return headless && one ? { ips: [one.ip], full } : null;
  }
  const ips = headless ? addressesOf(cluster, service).map((a) => a.ip) : [clusterIP!];
  return ips.length > 0 ? { ips, full } : null;
};

/** A name as a pod of this namespace asks for it, with the endings of its /etc/resolv.conf. */
export const resolveName = (cluster: Cluster, name: string, namespace = "default"): Record | null => {
  const host = name.replace(/\.$/, "").toLowerCase();
  if (name.endsWith(".")) return exact(cluster, host);
  for (const end of [`${namespace}.svc.${DOMAIN}`, `svc.${DOMAIN}`, DOMAIN]) {
    const found = exact(cluster, `${host}.${end}`);
    if (found) return found;
  }
  return exact(cluster, host);
};

// ---- Addresses --------------------------------------------------------------------------

const isIp = (host: string) => /^\d+(\.\d+){3}$/.test(host);
const podAt = (cluster: Cluster, ip: string) => cluster.list<Pod>("Pod").find((p) => p.status?.podIP === ip && !p.spec!.hostNetwork && !["Succeeded", "Failed"].includes(p.status.phase));
const nodeAt = (cluster: Cluster, ip: string) => cluster.list("Node").find((n) => n.status.addresses.some((a: Loose) => a.address === ip));

/** Note that a pod had work to do: its use of the processor comes from here. */
const count = (cluster: Cluster, pod: Pod) => {
  const list = cluster.requests.get(pod.metadata.uid!) ?? [];
  const now = Date.now();
  cluster.requests.set(pod.metadata.uid!, [...list.filter((t) => t > now - 60_000).slice(-2000), now]);
};

/** One of the pods behind a port of a service, each time the next one. */
export const endpointOf = (cluster: Cluster, s: Service, port: number, from: string): { ip: string; port: number } | "none" | "closed" => {
  const wanted = s.spec!.ports?.find((p) => p.port === port);
  if (!wanted) return "closed";
  const subsets: Loose[] = cluster.find("Endpoints", s.metadata.namespace, s.metadata.name)?.subsets ?? [];
  const all = subsets.flatMap((x) => {
    const open = x.ports?.find((p: Loose) => (p.name ?? "") === (wanted.name ?? ""));
    return open ? (x.addresses ?? []).map((a: Loose) => ({ ip: a.ip, port: open.port })) : [];
  });
  if (all.length === 0) return "none";
  const key = `${s.metadata.uid}:${port}`;
  const turn = s.spec!.sessionAffinity === "ClientIP" ? [...from].reduce((n, c) => n + c.charCodeAt(0), 0) : cluster.turns.get(key) ?? 0;
  cluster.turns.set(key, turn + 1);
  return all[turn % all.length];
};

/** The program behind an address and a port. A text says how the connection fails. */
export const reachAddress = (cluster: Cluster, ip: string, port: number, from: string, depth = 0): { server: Server; session: ContainerSession; pod: Pod } | "refused" | "timeout" => {
  const service = cluster.list<Service>("Service").find((s) => s.spec!.clusterIP === ip);
  if (service && depth === 0) {
    const target = endpointOf(cluster, service, port, from);
    if (target === "none") return "refused";
    return target === "closed" ? "timeout" : reachAddress(cluster, target.ip, target.port, from, 1);
  }
  if (nodeAt(cluster, ip)) {
    const open = cluster.list<Service>("Service").flatMap((s) => (s.spec!.ports ?? []).map((p) => ({ s, p }))).find(({ p }) => p.nodePort === port);
    if (open) {
      const target = endpointOf(cluster, open.s, open.p.port, from);
      return typeof target === "string" ? "refused" : reachAddress(cluster, target.ip, target.port, cluster.gateway, 1);
    }
    for (const pod of cluster.list<Pod>("Pod").filter((p) => p.spec!.hostNetwork && p.status?.podIP === ip)) {
      const found = serverOf(cluster, pod, port);
      if (found) return { ...found, pod };
    }
    // A container may ask for a port of its node: hostPort.
    for (const pod of cluster.list<Pod>("Pod").filter((p) => p.status?.phase === "Running" && !p.spec!.hostNetwork)) {
      const inside = pod.spec!.containers.flatMap((c) => c.ports ?? []).find((p) => p.hostPort === port)?.containerPort;
      const found = inside && serverOf(cluster, pod, inside);
      if (found) return { ...found, pod };
    }
    return "refused";
  }
  const pod = podAt(cluster, ip);
  if (!pod) return "timeout";
  const found = serverOf(cluster, pod, port);
  if (!found || found.server.local) return "refused";
  count(cluster, pod);
  return { ...found, pod };
};

const API_ANSWER = (path: string) => reply(403, "application/json", `${JSON.stringify({ kind: "Status", apiVersion: "v1", metadata: {}, status: "Failure", message: `forbidden: User "system:anonymous" cannot get path "${path}"`, reason: "Forbidden", details: {}, code: 403 }, null, 2)}\n`);

/** A request to an address of the cluster. */
export const requestTo = (cluster: Cluster, ip: string, url: ParsedUrl, method: string, data: string | undefined, from: string): WebResult => {
  if (url.port === 443 && cluster.find<Service>("Service", "default", "kubernetes")?.spec!.clusterIP === ip) return API_ANSWER(url.path);
  const found = reachAddress(cluster, ip, url.port, from);
  return typeof found === "string" ? { error: found } : askServer(found.server, url, method, data, from);
};

/** Names are told by the pods of CoreDNS: without them nobody finds anything. */
const hasDns = (cluster: Cluster) => ((cluster.find("Endpoints", "kube-system", "kube-dns")?.subsets ?? []) as Loose[]).some((s) => s.addresses?.length);

/** What a container of a pod can reach. */
export const containerNetwork = (cluster: Cluster, uid: string): ContainerNetwork => {
  const me = () => cluster.byUid("Pod", uid) as Pod | undefined;
  const find = (host: string): Record | null => {
    const pod = me();
    if (!pod) return null;
    if (host === (pod.spec!.hostname ?? pod.metadata.name)) return { ips: [pod.status?.podIP ?? ""], full: host };
    const alias = (pod.spec!.hostAliases as Loose[] | undefined)?.find((a) => a.hostnames?.includes(host));
    if (alias) return { ips: [alias.ip], full: host };
    if (!isIp(host) && !hasDns(cluster)) return null;
    if (!isIp(host)) return resolveName(cluster, host, pod.metadata.namespace);
    const owner = cluster.list<Service>("Service").find((s) => s.spec!.clusterIP === host);
    if (owner) return { ips: [host], full: `${owner.metadata.name}.${owner.metadata.namespace}.svc.${DOMAIN}` };
    return podAt(cluster, host) || nodeAt(cluster, host) || /^10\.(244|96)\./.test(host) ? { ips: [host], full: "" } : null;
  };
  const here = (port: number) => {
    const pod = me();
    return pod && serverOf(cluster, pod, port);
  };
  return {
    lookup: (host): Host | null => {
      if (LOCAL.test(host)) return { ip: "127.0.0.1", name: "localhost" };
      const found = find(host);
      return found && found.ips.length > 0 ? { ip: found.ips[0], name: isIp(host) ? found.full : "", full: found.full, all: found.ips } : null;
    },
    isOffline: () => !hasDns(cluster),
    reach: (host, port) => {
      if (LOCAL.test(host)) return here(port)?.session ?? null;
      const found = find(host);
      if (!found?.ips[0]) return null;
      const end = reachAddress(cluster, found.ips[0], port, me()?.status?.podIP ?? "");
      return typeof end === "string" ? null : end.session;
    },
    request: (url, method, data) => {
      if (LOCAL.test(url.host)) return askServer(here(url.port)?.server, url, method, data, "127.0.0.1");
      const found = find(url.host);
      if (found?.alias) return request({ ...url, host: found.alias, headers: { Host: url.host, ...url.headers } }, method, data);
      if (found) return found.ips[0] ? requestTo(cluster, found.ips[0], url, method, data, me()?.status?.podIP ?? "") : { error: "dns" };
      return isIp(url.host) || hasDns(cluster) ? request(url, method, data) : { error: "dns" };
    },
  };
};

/** Ports of the computer that lead to the node: the cluster was made with them (extraPortMappings, in ~/kind.yaml). */
export const MAPPED_PORTS = [80, 443, 30080];

/** What the computer kubectl runs on can reach: forwarded ports, the ones of the node, and the node with its NodePorts. */
export const computerNetwork = (cluster: Cluster) => ({
  /** null: it is not a matter of the cluster. */
  request: (url: ParsedUrl, method: string, data?: string): WebResult | null => {
    const forward = LOCAL.test(url.host) ? cluster.forwards.get(url.port) : undefined;
    if (forward) return forward.request(url, method, data);
    const node = LOCAL.test(url.host) && MAPPED_PORTS.includes(url.port) ? cluster.list("Node")[0]?.status.addresses[0].address : undefined;
    if (node) {
      const result = requestTo(cluster, node, url, method, data, "172.18.0.1");
      // As with any port Docker publishes: it takes the connection, finds nobody inside, and drops it.
      return "error" in result && result.error === "refused" ? { error: "reset" } : result;
    }
    if (nodeAt(cluster, url.host)) return requestTo(cluster, url.host, url, method, data, "172.18.0.1");
    // Addresses of pods and services only mean something inside.
    return /^10\.(244|96)\./.test(url.host) ? { error: "timeout" } : null;
  },
});
