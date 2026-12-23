/** Endpoints: the addresses of the pods behind each service, as they come and go. */
import type { Cluster } from "../Cluster";
import type { KObject, Loose, Pod, Service } from "../types";
import { asOwner, isOwnedBy, stamp, suffix } from "../util";
import { isOver, isReady } from "./workload";

const portOf = (pod: Pod, target: number | string | undefined, port: number): number | undefined => {
  if (target === undefined) return port;
  if (typeof target === "number" || /^\d+$/.test(target)) return Number(target);
  return pod.spec!.containers.flatMap((c) => c.ports ?? []).find((p) => p.name === target)?.containerPort;
};

const subsetsOf = (cluster: Cluster, s: Service): Loose[] => {
  const pods = cluster.list<Pod>("Pod", s.metadata.namespace, { matchLabels: s.spec!.selector }).filter((p) => p.status?.podIP && !isOver(p) && !p.metadata.deletionTimestamp);
  const groups = new Map<string, Loose>();
  for (const pod of pods.sort((a, b) => (a.status!.podIP! < b.status!.podIP! ? -1 : 1))) {
    const ports = (s.spec!.ports ?? []).map((p) => ({ ...(p.name ? { name: p.name } : {}), port: portOf(pod, p.targetPort, p.port), protocol: p.protocol ?? "TCP" })).filter((p) => p.port !== undefined);
    if (ports.length === 0 && s.spec!.ports?.length) continue;
    const key = JSON.stringify(ports);
    const group = groups.get(key) ?? { ports };
    groups.set(key, group);
    const { name, namespace, uid } = pod.metadata;
    const list = isReady(pod) || s.spec!.publishNotReadyAddresses ? "addresses" : "notReadyAddresses";
    (group[list] ??= []).push({ ...(pod.spec!.hostname && pod.spec!.subdomain === s.metadata.name ? { hostname: pod.spec!.hostname } : {}), ip: pod.status!.podIP, nodeName: pod.spec!.nodeName, targetRef: { kind: "Pod", name, namespace, uid } });
  }
  return [...groups.values()].map(({ addresses, notReadyAddresses, ports }) => ({ ...(addresses ? { addresses } : {}), ...(notReadyAddresses ? { notReadyAddresses } : {}), ...(ports.length ? { ports } : {}) }));
};

/** The same in the newer form, which `kubectl get endpointslices` lists. */
const slices = (cluster: Cluster, s: Service, subsets: Loose[]) => {
  const { name, namespace } = s.metadata;
  const content = {
    addressType: "IPv4",
    endpoints: subsets.flatMap((x) => [...(x.addresses ?? []).map((a: Loose) => [a, true]), ...(x.notReadyAddresses ?? []).map((a: Loose) => [a, false])]).map(([a, ready]: Loose) => ({ addresses: [a.ip], conditions: { ready, serving: ready, terminating: false }, nodeName: a.nodeName, targetRef: a.targetRef })),
    ports: (subsets[0]?.ports ?? []).map((p: Loose) => ({ name: p.name ?? "", port: p.port, protocol: p.protocol })),
  };
  const mine = cluster.list("EndpointSlice", namespace).find((e) => isOwnedBy(e, s));
  if (mine) cluster.change(mine, (e) => void Object.assign(e, content));
  else cluster.add({ apiVersion: "discovery.k8s.io/v1", kind: "EndpointSlice", metadata: { name: `${name}-${suffix()}`, namespace, labels: { ...s.metadata.labels, "endpointslice.kubernetes.io/managed-by": "endpointslice-controller.k8s.io", "kubernetes.io/service-name": name }, ownerReferences: [asOwner(s)] }, ...content });
};

export const endpoints = (cluster: Cluster): void => {
  for (const s of cluster.list<Service>("Service")) {
    if (!s.spec!.selector || Object.keys(s.spec!.selector).length === 0 || s.spec!.type === "ExternalName") continue;
    const { name, namespace, labels } = s.metadata;
    const subsets = subsetsOf(cluster, s);
    const old = cluster.find("Endpoints", namespace, name);
    const extra = subsets.length ? { subsets } : {};
    if (!old) cluster.add({ apiVersion: "v1", kind: "Endpoints", metadata: { name, namespace, ...(labels ? { labels } : {}), annotations: { "endpoints.kubernetes.io/last-change-trigger-time": stamp(cluster.now()) } }, ...extra });
    else {
      cluster.change(old, (e: KObject) => {
        delete e.subsets;
        Object.assign(e, extra);
      });
    }
    slices(cluster, s, subsets);
  }
  // The endpoints of a service go with it.
  for (const e of cluster.list("Endpoints")) if (e.metadata.annotations?.["endpoints.kubernetes.io/last-change-trigger-time"] && !cluster.find("Service", e.metadata.namespace, e.metadata.name)) cluster.drop(e);
};

