/** Who can reach whom: names, addresses and ports of the containers. */
import type { ContainerNetwork, ContainerSession } from "@/lib/ContainerSession";
import type { DockerEngine } from "@/lib/DockerEngine";
import { askServer, LOCAL, ParsedUrl, request, Server, WebResult } from "@/lib/web";
import type { DockerContainer } from "@/types/types";
import { attachments, containerIp, isOn, rangeOf, shortId } from "./util";

/** Another container, as one container sees it: over which network, and by which name. */
interface Peer {
  container: DockerContainer;
  ip: string;
  /** "db.shop", what a reverse lookup says. */
  name: string;
}

const running = (engine: DockerEngine) => engine.containers.filter((c) => c.status === "running");
const peerOn = (container: DockerContainer, network: string): Peer => ({ container, ip: containerIp(container, network), name: `${container.name}.${network}` });

/** The container a name or an address stands for, seen from another one. */
const findPeer = (engine: DockerEngine, me: DockerContainer, host: string): Peer | undefined => {
  if (host === shortId(me.id) || host === me.hostname) return peerOn(me, attachments(me)[0].name);
  for (const { name: network } of attachments(me)) {
    const near = running(engine).filter((c) => isOn(c, network) && containerIp(c, network));
    const link = (me.links ?? []).map((l) => l.split(":")).find(([target, alias]) => host === (alias ?? target) || host === target);
    const found =
      near.find((c) => containerIp(c, network) === host) ??
      (link && near.find((c) => c.name === link[0] || c.id.startsWith(link[0]))) ??
      // The default network has no names: that is what networks of your own are for.
      (network === "bridge" ? undefined : near.find((c) => c.name === host || shortId(c.id) === host || attachments(c).some((a) => a.name === network && a.aliases?.includes(host))));
    if (found) return peerOn(found, network);
  }
  return undefined;
};

/** Who listens there. Nobody answers in a paused container, but the connection stays open. */
const serverOf = (engine: DockerEngine, c: DockerContainer, port: number): Server | "asleep" | undefined => {
  const server = engine.processes.get(c.id)?.session.machine.servers.get(port);
  return server && c.paused ? "asleep" : server;
};

/** What the container with this id can reach. An unknown id has the internet and nothing else. */
export const networkFor = (engine: DockerEngine, id: string): ContainerNetwork => {
  if (engine.network) return engine.network(id);
  const me = () => engine.containers.find((c) => c.id === id);
  const peer = (host: string): Peer | undefined => {
    const c = me();
    if (!c) return undefined;
    return LOCAL.test(host) ? { container: c, ip: "127.0.0.1", name: "localhost" } : findPeer(engine, c, host);
  };
  return {
    lookup: (host) => {
      const found = peer(host);
      return found ? { ip: found.ip, name: found.name } : null;
    },
    isOffline: () => {
      const c = me();
      return !!c && attachments(c).every((a) => a.name === "none" || engine.networks.find((n) => n.name === a.name)?.internal);
    },
    reach: (host, port): ContainerSession | null => {
      const found = peer(host);
      const session = found && engine.processes.get(found.container.id)?.session;
      return session?.machine.servers.has(port) ? session : null;
    },
    request(url, method, data) {
      const self = me();
      const found = peer(url.host);
      if (self && found) {
        const network = attachments(self).find((a) => containerIp(found.container, a.name) === found.ip)?.name;
        return askServer(serverOf(engine, found.container, url.port), url, method, data, found.container === self ? "127.0.0.1" : containerIp(self, network));
      }
      return this.isOffline() ? { error: "dns" } : request(url, method, data);
    },
  };
};

// ---- From the computer Docker runs on -----------------------------------------------

/** The address of the host on a network: where its requests come from. */
export const gatewayOf = (engine: DockerEngine, network: string) => rangeOf(engine, network)?.gateway ?? "172.17.0.1";

/** Containers that share the network of the host: their ports are its ports. */
const onHost = (engine: DockerEngine) => running(engine).filter((c) => isOn(c, "host"));

/** Ports open on the host: what containers publish, and what runs in its network. */
export const hostPorts = (engine: DockerEngine): { port: number; local?: boolean; container: DockerContainer }[] => [
  ...running(engine).flatMap((container) => container.ports.map((p) => ({ port: Number(p.split(":")[0]), container }))),
  ...onHost(engine).flatMap((container) => [...(engine.processes.get(container.id)?.session.machine.servers ?? [])].map(([port, s]) => ({ port, local: s.local, container }))),
];

/** What the host itself can reach: published ports, and every container by its address. */
export const hostNetwork = (engine: DockerEngine) => {
  const byAddress = (host: string): Peer | undefined => {
    for (const c of running(engine)) for (const { name } of attachments(c)) if (containerIp(c, name) === host) return peerOn(c, name);
    return undefined;
  };
  return {
    lookup: (host: string) => {
      const found = byAddress(host);
      return found ? { ip: found.ip, name: "" } : null;
    },
    request: (url: ParsedUrl, method: string, data?: string): WebResult => {
      if (LOCAL.test(url.host) || url.host === "docker-playground") {
        for (const c of running(engine)) {
          const mapping = c.ports.find((p) => Number(p.split(":")[0]) === url.port);
          if (!mapping) continue;
          const network = attachments(c)[0].name;
          const result = askServer(serverOf(engine, c, Number(mapping.split(":")[1])), url, method, data, gatewayOf(engine, network));
          // Docker accepts the connection, finds nobody inside, and drops it.
          return "error" in result && result.error === "refused" ? { error: "reset" } : result;
        }
        for (const c of onHost(engine)) {
          const server = serverOf(engine, c, url.port);
          if (server) return askServer(server, url, method, data, "127.0.0.1");
        }
        return { error: "refused" };
      }
      const found = byAddress(url.host);
      if (found) return askServer(serverOf(engine, found.container, url.port), url, method, data, gatewayOf(engine, found.name.slice(found.container.name.length + 1)));
      return request(url, method, data);
    },
  };
};
