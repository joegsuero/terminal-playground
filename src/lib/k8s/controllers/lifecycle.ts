/** What keeps the cluster in order: namespaces that begin and end, things whose owner is gone, and the pods the node starts by itself. */
import { usedBy } from "../admission";
import { create, remove } from "../api";
import type { Cluster } from "../Cluster";
import { ROOT_CA } from "../kubelet/volumes";
import { RESOURCES } from "../resources";
import { staticPods } from "../system";
import type { Pod } from "../types";
import { quantity, stamp } from "../util";

const NAMESPACED = RESOURCES.filter((r) => r.namespaced).map((r) => r.kind);

/** How long a namespace takes to go, at least. */
const NAMESPACE_END = 5_000;

export const namespaces = (cluster: Cluster): void => {
  for (const ns of cluster.list("Namespace")) {
    const { name, deletionTimestamp } = ns.metadata;
    if (deletionTimestamp) {
      const inside = NAMESPACED.flatMap((kind) => cluster.list(kind, name));
      for (const o of inside.filter((x) => !x.metadata.deletionTimestamp && x.kind !== "Event")) remove(cluster, o);
      const end = Date.parse(deletionTimestamp) + NAMESPACE_END;
      if (end > cluster.now()) cluster.wakeAt(end);
      else if (!NAMESPACED.some((kind) => kind !== "Event" && cluster.list(kind, name).length > 0)) {
        cluster.list("Event", name).forEach((e) => cluster.drop(e));
        cluster.drop(ns);
      }
      continue;
    }
    if (!cluster.find("ServiceAccount", name, "default")) cluster.add({ apiVersion: "v1", kind: "ServiceAccount", metadata: { name: "default", namespace: name } });
    if (!cluster.find("ConfigMap", name, "kube-root-ca.crt")) {
      cluster.add({ apiVersion: "v1", kind: "ConfigMap", metadata: { name: "kube-root-ca.crt", namespace: name, annotations: { "kubernetes.io/description": "Contains a CA bundle that can be used to verify the kube-apiserver when using internal endpoints such as the internal service IP or kubernetes.default.svc. No other usage is guaranteed across distributions of Kubernetes clusters." } }, data: { "ca.crt": ROOT_CA } });
    }
  }
};

/** Garbage collection: what belongs to something that is gone goes too. */
export const ownerless = (cluster: Cluster): void => {
  const known = new Set(RESOURCES.flatMap((r) => cluster.list(r.kind).map((o) => o.metadata.uid)));
  for (const { kind } of RESOURCES) {
    for (const o of cluster.list(kind)) {
      const owners = o.metadata.ownerReferences;
      if (owners?.length && !o.metadata.deletionTimestamp && owners.every((r) => !known.has(r.uid))) remove(cluster, o);
    }
  }
};

/** The service of the API server is always there: it makes it again when someone deletes it. */
export const apiService = (cluster: Cluster): void => {
  if (cluster.find("Service", "default", "kubernetes") || !cluster.find("Namespace", undefined, "default")) return;
  create(cluster, { apiVersion: "v1", kind: "Service", metadata: { name: "kubernetes", namespace: "default", labels: { component: "apiserver", provider: "kubernetes" } }, spec: { clusterIP: "10.96.0.1", ports: [{ name: "https", port: 443, targetPort: 6443 }] } });
};

/** The parts of the control plane: the kubelet starts them from files of the node, and again if someone deletes them. */
export const mirrors = (cluster: Cluster): void => {
  for (const node of cluster.list("Node").filter((n) => "node-role.kubernetes.io/control-plane" in (n.metadata.labels ?? {}))) {
    for (const pod of staticPods(node)) {
      if (cluster.find<Pod>("Pod", "kube-system", pod.metadata.name)) continue;
      pod.status = { phase: "Pending", qosClass: "Burstable", conditions: [{ type: "PodScheduled", status: "True", lastTransitionTime: stamp(cluster.now()) }] };
      cluster.add(pod);
    }
  }
};

/** How much of each quota is in use. */
export const quotas = (cluster: Cluster): void => {
  for (const q of cluster.list("ResourceQuota")) {
    const { hard = {} } = q.spec;
    const used = usedBy(cluster, q.metadata.namespace!, Object.keys(hard));
    cluster.change(q, (o) => void (o.status = { hard, used: Object.fromEntries(Object.entries(used).map(([k, v]) => [k, quantity(v, k)])) }));
  }
};
