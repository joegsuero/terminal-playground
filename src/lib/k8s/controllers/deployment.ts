/** Deployment: one ReplicaSet for each version of the pods, and the way from one to the next. */
import type { Cluster } from "../Cluster";
import type { Deployment, Pod, ReplicaSet } from "../types";
import { asOwner, copy, isOwnedBy, same, stamp, templateHash } from "../util";
import { share } from "./workload";

const COMPONENT = "deployment-controller";
export const REVISION = "deployment.kubernetes.io/revision";
const DESIRED = "deployment.kubernetes.io/desired-replicas";
const MAXIMUM = "deployment.kubernetes.io/max-replicas";
export const HASH = "pod-template-hash";
export const CAUSE = "kubernetes.io/change-cause";
/** Annotations of the deployment that are not copied to its ReplicaSets. */
const OWN = ["kubectl.kubernetes.io/last-applied-configuration", REVISION, DESIRED, MAXIMUM];

/** The template of a ReplicaSet as it was written in the deployment. */
export const plainTemplate = (rs: ReplicaSet) => {
  const template = copy(rs.spec!.template);
  delete template.metadata?.labels?.[HASH];
  return template;
};

export const revisionOf = (rs: ReplicaSet) => Number(rs.metadata.annotations?.[REVISION] ?? 0);
export const replicaSetsOf = (cluster: Cluster, d: Deployment) => cluster.list<ReplicaSet>("ReplicaSet", d.metadata.namespace).filter((rs) => isOwnedBy(rs, d)).sort((a, b) => revisionOf(a) - revisionOf(b));
/** The ReplicaSet of the version the deployment asks for now. */
export const newReplicaSet = (all: ReplicaSet[], d: Deployment) => all.find((rs) => same(plainTemplate(rs), { ...d.spec!.template, metadata: { ...d.spec!.template.metadata } }));

/** How many pods there may be over what was asked for, and how many may be missing. */
export const budgetOf = (d: Deployment): { surge: number; unavailable: number } => {
  const { replicas = 1, strategy } = d.spec!;
  if (strategy?.type === "Recreate") return { surge: 0, unavailable: replicas };
  const surge = share(strategy?.rollingUpdate?.maxSurge, replicas, "up");
  const unavailable = share(strategy?.rollingUpdate?.maxUnavailable, replicas, "down");
  // Both rounded to nothing would never move.
  return surge === 0 && unavailable === 0 ? { surge, unavailable: 1 } : { surge, unavailable: Math.min(unavailable, replicas) };
};

const sum = (list: ReplicaSet[], value: (rs: ReplicaSet) => number | undefined) => list.reduce((n, rs) => n + (value(rs) ?? 0), 0);

const sync = (cluster: Cluster, d: Deployment): void => {
  const spec = d.spec!;
  const wanted = spec.replicas ?? 1;
  const { surge, unavailable } = budgetOf(d);
  const recreate = spec.strategy?.type === "Recreate";
  const all = () => replicaSetsOf(cluster, cluster.find<Deployment>("Deployment", d.metadata.namespace, d.metadata.name)!);
  const olds = () => all().filter((rs) => rs.metadata.uid !== current?.metadata.uid);

  const marks = () => ({ [DESIRED]: String(wanted), [MAXIMUM]: String(wanted + (recreate ? 0 : surge)) });
  const scale = (rs: ReplicaSet, to: number) => {
    const from = rs.spec!.replicas ?? 0;
    cluster.change(rs, (r) => {
      r.spec!.replicas = to;
      Object.assign((r.metadata.annotations ??= {}), marks());
    });
    if (from !== to) cluster.event(d, "Normal", "ScalingReplicaSet", `Scaled ${to > from ? "up" : "down"} replica set ${rs.metadata.name} to ${to} from ${from}`, COMPONENT);
  };

  let current = newReplicaSet(all(), d);
  const others = Object.fromEntries(Object.entries(d.metadata.annotations ?? {}).filter(([k]) => !OWN.includes(k)));
  let created = false;

  if (!spec.paused) {
    const oldPods = recreate && cluster.list<Pod>("Pod", d.metadata.namespace).some((p) => olds().some((rs) => isOwnedBy(p, rs)));
    if (recreate) olds().filter((rs) => rs.spec!.replicas).forEach((rs) => scale(rs, 0));
    if (recreate && oldPods) return status(cluster, d, current, all(), false);
    const last = Math.max(0, ...olds().map(revisionOf));
    if (!current) {
      const hash = templateHash(spec.template);
      const template = copy(spec.template);
      template.metadata = { ...template.metadata, labels: { ...template.metadata?.labels, [HASH]: hash } };
      const first = Math.min(wanted, Math.max(0, wanted + surge - sum(all(), (rs) => rs.spec!.replicas)));
      current = cluster.add<ReplicaSet>({
        apiVersion: "apps/v1", kind: "ReplicaSet",
        metadata: { name: `${d.metadata.name}-${hash}`, namespace: d.metadata.namespace, labels: { ...template.metadata.labels }, annotations: { ...others, ...marks(), [REVISION]: String(last + 1) }, ownerReferences: [asOwner(d)] },
        spec: { replicas: first, ...(spec.minReadySeconds ? { minReadySeconds: spec.minReadySeconds } : {}), selector: { ...copy(spec.selector), matchLabels: { ...spec.selector.matchLabels, [HASH]: hash } }, template },
        status: { replicas: 0 },
      });
      created = true;
      if (first > 0) cluster.event(d, "Normal", "ScalingReplicaSet", `Scaled up replica set ${current.metadata.name} to ${first}`, COMPONENT);
    } else if (revisionOf(current) <= last) {
      // An old version came back: it is the newest one now.
      current = cluster.change(current, (rs) => void (rs.metadata.annotations = { ...rs.metadata.annotations, ...others, [REVISION]: String(last + 1) }));
    }
    d = cluster.change(d, (x) => void (x.metadata.annotations = { ...x.metadata.annotations, [REVISION]: current!.metadata.annotations![REVISION] }));
    if (!same(current.metadata.annotations, { ...current.metadata.annotations, ...others })) current = cluster.change(current, (rs) => void Object.assign(rs.metadata.annotations!, others));

    // Grow the new one as far as the total allows.
    const has = current.spec!.replicas ?? 0;
    if (has > wanted) scale(current, wanted);
    else if (has < wanted) {
      const room = wanted + (recreate ? 0 : surge) - sum(all(), (rs) => rs.spec!.replicas);
      if (room > 0) scale(current, Math.min(wanted, has + room));
    }
    current = all().find((rs) => rs.metadata.uid === current!.metadata.uid)!;
    if (current.metadata.annotations?.[DESIRED] !== String(wanted)) scale(current, current.spec!.replicas ?? 0);

    // And shrink the old ones as far as there are enough pods that work.
    const least = wanted - unavailable;
    const missing = (current.spec!.replicas ?? 0) - (current.status?.availableReplicas ?? 0);
    let spare = sum(all(), (rs) => rs.spec!.replicas) - least - missing;
    // Pods of old versions that do not work can go at once.
    for (const rs of olds()) {
      const sick = (rs.spec!.replicas ?? 0) - (rs.status?.availableReplicas ?? 0);
      const go = Math.min(sick, spare);
      if (go <= 0 || rs.status?.observedGeneration !== rs.metadata.generation) continue;
      scale(rs, rs.spec!.replicas! - go);
      spare -= go;
    }
    let extra = Math.min(spare, sum(all(), (rs) => rs.status?.availableReplicas) - least);
    for (const rs of olds()) {
      const go = Math.min(rs.spec!.replicas ?? 0, extra);
      if (go <= 0) continue;
      scale(rs, rs.spec!.replicas! - go);
      extra -= go;
    }
    const idle = olds().filter((rs) => !rs.spec!.replicas && !rs.status?.replicas);
    for (const rs of idle.slice(0, Math.max(0, idle.length - (spec.revisionHistoryLimit ?? 10)))) cluster.drop(rs);
  } else {
    // While it is paused only the number of pods can change.
    const active = all().filter((rs) => rs.spec!.replicas);
    if (active.length === 1 && active[0].spec!.replicas !== wanted) scale(active[0], wanted);
  }
  status(cluster, d, current, all(), created);
};

const status = (cluster: Cluster, given: Deployment, current: ReplicaSet | undefined, all: ReplicaSet[], created: boolean) => {
  const d = cluster.find<Deployment>("Deployment", given.metadata.namespace, given.metadata.name)!;
  const spec = d.spec!;
  const wanted = spec.replicas ?? 1;
  const old = d.status;
  const replicas = sum(all, (rs) => rs.status?.replicas);
  const available = sum(all, (rs) => rs.status?.availableReplicas);
  const ready = sum(all, (rs) => rs.status?.readyReplicas);
  const mine = all.find((rs) => rs.metadata.uid === current?.metadata.uid);
  const updated = mine?.status?.replicas ?? 0;
  let conditions = old?.conditions ?? [];

  const enough = available >= wanted - budgetOf(d).unavailable;
  conditions = cluster.condition(conditions, enough
    ? { type: "Available", status: "True", reason: "MinimumReplicasAvailable", message: "Deployment has minimum availability." }
    : { type: "Available", status: "False", reason: "MinimumReplicasUnavailable", message: "Deployment does not have minimum availability." }, true);

  const progress = conditions.find((c) => c.type === "Progressing");
  const complete = !!mine && updated === wanted && replicas === wanted && available === wanted;
  if (spec.paused) conditions = cluster.condition(conditions, { type: "Progressing", status: "Unknown", reason: "DeploymentPaused", message: "Deployment is paused" }, true);
  else if (progress?.reason === "DeploymentPaused") conditions = cluster.condition(conditions, { type: "Progressing", status: "Unknown", reason: "DeploymentResumed", message: "Deployment is resumed" }, true);
  else if (mine) {
    const name = mine.metadata.name;
    const moved = updated > (old?.updatedReplicas ?? 0) || ready > (old?.readyReplicas ?? 0) || available > (old?.availableReplicas ?? 0) || replicas - updated < (old?.replicas ?? 0) - (old?.updatedReplicas ?? 0);
    if (complete) conditions = cluster.condition(conditions, { type: "Progressing", status: "True", reason: "NewReplicaSetAvailable", message: `ReplicaSet "${name}" has successfully progressed.` }, true);
    else if (created) conditions = cluster.condition(conditions.filter((c) => c !== progress), { type: "Progressing", status: "True", reason: "NewReplicaSetCreated", message: `Created new replica set "${name}"` }, true);
    else if (moved && progress?.reason !== "NewReplicaSetAvailable") conditions = [...conditions.filter((c) => c !== progress), { type: "Progressing", status: "True", reason: "ReplicaSetUpdated", message: `ReplicaSet "${name}" is progressing.`, lastTransitionTime: progress?.lastTransitionTime ?? stamp(cluster.now()), lastUpdateTime: stamp(cluster.now()) }];
    else if (progress && progress.status !== "False" && progress.reason !== "NewReplicaSetAvailable") {
      const limit = Date.parse(progress.lastUpdateTime!) + (spec.progressDeadlineSeconds ?? 600) * 1000;
      if (limit <= cluster.now()) conditions = cluster.condition(conditions, { type: "Progressing", status: "False", reason: "ProgressDeadlineExceeded", message: `ReplicaSet "${name}" has timed out progressing.` }, true);
      else cluster.wakeAt(limit);
    }
  }
  cluster.change(d, (x) => {
    x.status = JSON.parse(JSON.stringify({ availableReplicas: available || undefined, conditions, observedGeneration: x.metadata.generation, readyReplicas: ready || undefined, replicas: replicas || undefined, unavailableReplicas: Math.max(wanted, replicas) - available || undefined, updatedReplicas: updated || undefined }));
  });
};

export const deployments = (cluster: Cluster): void => cluster.list<Deployment>("Deployment").filter((d) => !d.metadata.deletionTimestamp).forEach((d) => sync(cluster, d));
