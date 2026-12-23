/** StatefulSet: pods with a name, a number and a volume of their own, one after the other. */
import { create } from "../api";
import type { Cluster } from "../Cluster";
import type { KObject, Loose, Pod } from "../types";
import { currentRevision, deletePod, isAvailable, isOver, isReady, makePod, podsOf, revisionsOf, setStatus } from "./workload";

const COMPONENT = "statefulset-controller";
const HASH = "controller-revision-hash";

const numberOf = (pod: Pod) => Number(pod.metadata.name.match(/-(\d+)$/)?.[1] ?? -1);

const make = (cluster: Cluster, set: KObject, n: number, revision: KObject): boolean => {
  const name = `${set.metadata.name}-${n}`;
  const claims: Loose[] = set.spec.volumeClaimTemplates ?? [];
  for (const t of claims) {
    const claim = `${t.metadata.name}-${name}`;
    if (cluster.find("PersistentVolumeClaim", set.metadata.namespace, claim)) continue;
    create(cluster, { apiVersion: "v1", kind: "PersistentVolumeClaim", metadata: { name: claim, namespace: set.metadata.namespace, labels: { ...set.spec.selector.matchLabels, ...t.metadata.labels }, ...(t.metadata.annotations ? { annotations: t.metadata.annotations } : {}) }, spec: t.spec });
    cluster.event(set, "Normal", "SuccessfulCreate", `create Claim ${claim} Pod ${name} in StatefulSet ${set.metadata.name} success`, COMPONENT);
  }
  return makePod(cluster, set, revision.data.spec.template, COMPONENT, {
    name,
    labels: { "apps.kubernetes.io/pod-index": String(n), [HASH]: revision.metadata.name, "statefulset.kubernetes.io/pod-name": name },
    edit: (p) => {
      p.spec!.hostname = name;
      p.spec!.subdomain = set.spec.serviceName || undefined;
      const mine = claims.map((t) => ({ name: t.metadata.name, persistentVolumeClaim: { claimName: `${t.metadata.name}-${name}` } }));
      if (mine.length) p.spec!.volumes = [...mine, ...(p.spec!.volumes ?? []).filter((v) => !mine.some((m) => m.name === v.name))];
    },
  });
};

const sync = (cluster: Cluster, set: KObject): void => {
  const { spec } = set;
  const update = currentRevision(cluster, set);
  // The revision the pods that are not updated have.
  let current = revisionsOf(cluster, set).find((r) => r.metadata.name === set.status?.currentRevision) ?? update;
  const first = spec.ordinals?.start ?? 0;
  const last = first + spec.replicas - 1;
  const inOrder = spec.podManagementPolicy !== "Parallel";
  const partition = spec.updateStrategy.rollingUpdate?.partition ?? 0;
  const pods = () => podsOf(cluster, set).sort((a, b) => numberOf(a) - numberOf(b));
  const well = (p: Pod) => isReady(p) && isAvailable(cluster, p, spec.minReadySeconds) && !p.metadata.deletionTimestamp;

  if (!set.metadata.deletionTimestamp) {
    let waiting = false;
    for (let n = first; n <= last; n++) {
      const pod = pods().find((p) => numberOf(p) === n);
      if (pod && isOver(pod)) deletePod(cluster, set, pod, COMPONENT);
      else if (!pod) waiting = !make(cluster, set, n, n < first + partition ? current : update) || inOrder;
      else if (inOrder && !well(pod)) waiting = true;
      if (waiting && inOrder) break;
    }
    const extra = pods().filter((p) => numberOf(p) > last || numberOf(p) < first).reverse();
    // From the last one down, and only when the ones before are well.
    if (!waiting && !extra.some((p) => p.metadata.deletionTimestamp)) for (const p of inOrder ? extra.slice(0, 1) : extra) deletePod(cluster, set, p, COMPONENT);
    else if (!inOrder) extra.forEach((p) => deletePod(cluster, set, p, COMPONENT));
    if (!waiting && !extra.length && spec.updateStrategy.type === "RollingUpdate") {
      for (const p of pods().reverse()) {
        if (numberOf(p) < first + partition) break;
        if (p.metadata.labels?.[HASH] !== update.metadata.name) {
          deletePod(cluster, set, p, COMPONENT);
          break;
        }
        if (!well(p)) break;
      }
    }
  }
  const now = pods().filter((p) => !isOver(p));
  const updated = now.filter((p) => p.metadata.labels?.[HASH] === update.metadata.name && !p.metadata.deletionTimestamp);
  if (updated.length === spec.replicas && now.length === spec.replicas && updated.every(well)) current = update;
  setStatus(cluster, set, {
    availableReplicas: now.filter(well).length, collisionCount: 0, currentReplicas: now.filter((p) => p.metadata.labels?.[HASH] === current.metadata.name).length || undefined, currentRevision: current.metadata.name,
    observedGeneration: set.metadata.generation, readyReplicas: now.filter(isReady).length || undefined, replicas: now.length, updateRevision: update.metadata.name, updatedReplicas: updated.length || undefined,
  });
};

export const statefulSets = (cluster: Cluster): void => cluster.list("StatefulSet").forEach((s) => sync(cluster, s));
