/** Claims: what the scheduler has to know about the volumes of a pod. */
import type { Cluster } from "../Cluster";
import type { Pod } from "../types";

/** Why the claims of a pod keep it from being scheduled, or null. */
export const claimProblem = (cluster: Cluster, pod: Pod): string | null => {
  for (const { persistentVolumeClaim: v } of pod.spec!.volumes ?? []) {
    if (!v) continue;
    const claim = cluster.find("PersistentVolumeClaim", pod.metadata.namespace, v.claimName);
    if (!claim) return `persistentvolumeclaim "${v.claimName}" not found.`;
    if (claim.status?.phase !== "Bound") return "pod has unbound immediate PersistentVolumeClaims.";
  }
  return null;
};
