/** Pod disruption budgets: how many pods of an application may be taken away on purpose at the same time. */
import { remove } from "../api";
import type { Cluster } from "../Cluster";
import { ApiError } from "../errors";
import type { KObject, Pod } from "../types";
import { matches, ownerOf } from "../util";
import { isActive, isReady, share } from "./workload";

const podsUnder = (cluster: Cluster, budget: KObject) => cluster.list<Pod>("Pod", budget.metadata.namespace).filter((p) => isActive(p) && matches(budget.spec.selector, p.metadata.labels));

const statusOf = (cluster: Cluster, budget: KObject) => {
  const pods = podsUnder(cluster, budget);
  const { minAvailable, maxUnavailable } = budget.spec;
  // What there should be, by whoever made the pods, and not what there is right now.
  const owners = new Map(pods.map((p) => [ownerOf(p)?.uid ?? p.metadata.uid, ownerOf(p)] as const));
  const expected = [...owners.values()].reduce((n, o) => n + ((o && cluster.find(o.kind, budget.metadata.namespace, o.name)?.spec?.replicas) ?? 1), 0);
  const desired = Math.max(0, minAvailable !== undefined ? share(minAvailable, expected, "up") : expected - share(maxUnavailable, expected, "up"));
  const healthy = pods.filter(isReady).length;
  return { currentHealthy: healthy, desiredHealthy: desired, disruptionsAllowed: Math.max(0, healthy - desired), expectedPods: expected, observedGeneration: budget.metadata.generation };
};

export const budgets = (cluster: Cluster): void => {
  for (const b of cluster.list("PodDisruptionBudget")) cluster.change(b, (o) => void (o.status = statusOf(cluster, b)));
};

/** Ask a pod to go somewhere else. A budget may say that this is not the moment. */
export const evict = (cluster: Cluster, pod: Pod, grace?: number): void => {
  const mine = cluster.list("PodDisruptionBudget", pod.metadata.namespace).filter((b) => matches(b.spec.selector, pod.metadata.labels));
  if (isReady(pod) && mine.some((b) => statusOf(cluster, b).disruptionsAllowed === 0)) throw new ApiError("TooManyRequests", "Cannot evict pod as it would violate the pod's disruption budget.");
  remove(cluster, pod, { grace });
};
