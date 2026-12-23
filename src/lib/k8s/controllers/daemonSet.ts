/** DaemonSet: one pod on every node it fits. */
import type { Cluster } from "../Cluster";
import type { KObject, Loose, Node } from "../types";
import { matches } from "../util";
import { currentRevision, deletePod, isActive, isAvailable, isReady, makePod, podsOf, setStatus } from "./workload";

const COMPONENT = "daemonset-controller";
export const HASH = "controller-revision-hash";

/** What every pod of a DaemonSet puts up with. */
const TOLERATIONS = [["not-ready", "NoExecute"], ["unreachable", "NoExecute"], ["disk-pressure", "NoSchedule"], ["memory-pressure", "NoSchedule"], ["pid-pressure", "NoSchedule"], ["unschedulable", "NoSchedule"]].map(([k, effect]) => ({ effect, key: `node.kubernetes.io/${k}`, operator: "Exists" }));

const fits = (ds: KObject, node: Node) => {
  const { nodeSelector, tolerations = [] } = ds.spec.template.spec;
  return (!nodeSelector || matches({ matchLabels: nodeSelector }, node.metadata.labels)) && (node.spec?.taints ?? []).every((t) => t.key === "node.kubernetes.io/unschedulable" || t.effect === "PreferNoSchedule" || tolerations.some((x: Loose) => (!x.key && x.operator === "Exists") || (x.key === t.key && (x.operator === "Exists" || x.value === t.value))));
};

const sync = (cluster: Cluster, ds: KObject) => {
  const revision = currentRevision(cluster, ds);
  const hash = revision.metadata.labels![HASH];
  const nodes = cluster.list<Node>("Node").filter((n) => fits(ds, n));
  const pods = podsOf(cluster, ds);
  const on = (node: Node) => pods.filter((p) => p.spec!.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms?.[0]?.matchFields?.[0]?.values[0] === node.metadata.name);
  for (const pod of pods.filter(isActive)) if (!nodes.some((n) => on(n).includes(pod))) deletePod(cluster, ds, pod, COMPONENT);
  const min = ds.spec.minReadySeconds;
  let broken = nodes.filter((n) => !on(n).some((p) => isActive(p) && isAvailable(cluster, p, min))).length;
  for (const node of nodes) {
    const here = on(node);
    const active = here.filter(isActive);
    if (here.length === 0) {
      makePod(cluster, ds, ds.spec.template, COMPONENT, {
        labels: { [HASH]: hash, "pod-template-generation": String(ds.metadata.generation) },
        edit: (p) => {
          p.spec!.affinity = { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: [{ matchFields: [{ key: "metadata.name", operator: "In", values: [node.metadata.name] }] }] } } };
          p.spec!.tolerations = [...(p.spec!.tolerations ?? []), ...TOLERATIONS];
        },
      });
    } else if (ds.spec.updateStrategy?.type === "RollingUpdate") {
      const old = active.find((p) => p.metadata.labels?.[HASH] !== hash);
      // One node at a time, unless the pod there did not work anyway.
      if (old && (broken < 1 || !isReady(old))) {
        if (isReady(old)) broken++;
        deletePod(cluster, ds, old, COMPONENT);
      }
    }
  }
  const now = podsOf(cluster, ds).filter(isActive);
  setStatus(cluster, ds, {
    currentNumberScheduled: now.length, desiredNumberScheduled: nodes.length, numberAvailable: now.filter((p) => isAvailable(cluster, p, min)).length || undefined, numberMisscheduled: 0, numberReady: now.filter(isReady).length,
    numberUnavailable: nodes.length - now.filter((p) => isAvailable(cluster, p, min)).length || undefined, observedGeneration: ds.metadata.generation, updatedNumberScheduled: now.filter((p) => p.metadata.labels?.[HASH] === hash).length || undefined,
  });
};

export const daemonSets = (cluster: Cluster): void => cluster.list("DaemonSet").filter((ds) => !ds.metadata.deletionTimestamp).forEach((ds) => sync(cluster, ds));
