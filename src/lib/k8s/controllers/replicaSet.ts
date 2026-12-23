/** ReplicaSet: as many pods as it says, no more and no less. */
import type { Cluster } from "../Cluster";
import type { Pod, ReplicaSet } from "../types";
import { deletePod, isActive, isAvailable, isReady, makePod, podsOf, setStatus } from "./workload";

const COMPONENT = "replicaset-controller";

/** Which pods go first: the ones that do the least, and among equals the newest. */
const leastUseful = (a: Pod, b: Pod): number => {
  const rank = (p: Pod) => (!p.spec!.nodeName ? 0 : p.status?.phase === "Pending" ? 1 : !isReady(p) ? 2 : 3);
  return rank(a) - rank(b) || Date.parse(b.metadata.creationTimestamp!) - Date.parse(a.metadata.creationTimestamp!);
};

export const syncReplicaSet = (cluster: Cluster, rs: ReplicaSet): void => {
  const spec = rs.spec!;
  const wanted = spec.replicas ?? 1;
  const active = podsOf(cluster, rs).filter(isActive);
  if (!rs.metadata.deletionTimestamp) {
    for (let i = active.length; i < wanted; i++) if (!makePod(cluster, rs, spec.template, COMPONENT)) break;
    for (const pod of [...active].sort(leastUseful).slice(0, Math.max(0, active.length - wanted))) deletePod(cluster, rs, pod, COMPONENT);
  }
  const now = podsOf(cluster, rs).filter(isActive);
  const count = (test: (p: Pod) => boolean) => now.filter(test).length || undefined;
  setStatus(cluster, rs, { availableReplicas: count((p) => isAvailable(cluster, p, spec.minReadySeconds)), fullyLabeledReplicas: now.length || undefined, observedGeneration: rs.metadata.generation, readyReplicas: count(isReady), replicas: now.length });
};

export const replicaSets = (cluster: Cluster): void => cluster.list<ReplicaSet>("ReplicaSet").forEach((rs) => syncReplicaSet(cluster, rs));
