/** Who can reach whom: names, addresses and ports of the containers. */
import type { ContainerNetwork, ContainerSession } from "@/lib/ContainerSession";
import type { DockerEngine } from "@/lib/DockerEngine";
import { ParsedUrl, request, WebResult } from "@/lib/web";
import type { DockerContainer } from "@/types/types";
import { containerIp, shortId } from "./util";

const isRunning = (c: DockerContainer) => c.status === "running";
const networkOf = (c: DockerContainer) => c.network ?? "bridge";

/** Containers on the same network, itself included. */
const peers = (engine: DockerEngine, me: DockerContainer) => engine.containers.filter((c) => isRunning(c) && networkOf(c) === networkOf(me) && networkOf(me) !== "none");

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0)$/;

/** The container a name or an address stands for, seen from another one. */
const findPeer = (engine: DockerEngine, me: DockerContainer, host: string): DockerContainer | undefined => {
  const near = peers(engine, me);
  const byAddress = near.find((c) => containerIp(engine, c) === host);
  if (byAddress) return byAddress;
  const link = (me.links ?? []).map((l) => l.split(":")).find(([name, alias]) => host === (alias ?? name) || host === name);
  if (link) return near.find((c) => c.name === link[0] || c.id.startsWith(link[0]));
  if (host === shortId(me.id) || host === me.hostname) return me;
  // The default network has no names: that is what networks of your own are for.
  if (networkOf(me) === "bridge") return undefined;
  return near.find((c) => c.name === host || shortId(c.id) === host);
};

/** Ask the program that listens on a port of a container. */
export const askContainer = (engine: DockerEngine, c: DockerContainer, port: number, url: ParsedUrl, method: string, data: string | undefined, from: string): WebResult => {
  const server = engine.processes.get(c.id)?.session.machine.servers.get(port);
  if (!server || (server.local && from !== "127.0.0.1")) return { error: "refused" };
  const host = url.port === 80 ? url.host : `${url.host}:${url.port}`;
  return server.answer({ method, path: url.path, host, data, from, agent: "curl/7.88.1" }) ?? { error: "empty" };
};

/** What the container with this id can reach. */
export const networkFor = (engine: DockerEngine, id: string): ContainerNetwork => {
  const me = () => engine.containers.find((c) => c.id === id);
  const peer = (host: string) => {
    const c = me();
    return c && (LOCAL.test(host) ? c : findPeer(engine, c, host));
  };
  return {
    lookup: (host) => {
      const c = peer(host);
      if (!c) return null;
      return LOCAL.test(host) ? "127.0.0.1" : containerIp(engine, c);
    },
    reach: (host, port): ContainerSession | null => {
      const c = peer(host);
      const session = c && engine.processes.get(c.id)?.session;
      return session?.machine.servers.has(port) ? session : null;
    },
    request: (url, method, data) => {
      const self = me();
      const c = peer(url.host);
      if (self && c) return askContainer(engine, c, url.port, url, method, data, LOCAL.test(url.host) ? "127.0.0.1" : containerIp(engine, self));
      if (self && networkOf(self) === "none") return { error: "dns" };
      return request(url, method, data);
    },
  };
};
