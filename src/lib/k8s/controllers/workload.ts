/** What the controllers that make pods have in common. */
import { create, remove } from "../api";
import type { Cluster } from "../Cluster";
import { ApiError } from "../errors";
import type { KObject, Loose, Pod, PodTemplate } from "../types";
import { asOwner, copy, isOwnedBy, matches, ownerOf, stable, templateHash } from "../util";

export const isReady = (pod: Pod) => pod.status?.conditions?.some((c) => c.type === "Ready" && c.status === "True") ?? false;
export const isOver = (pod: Pod) => pod.status?.phase === "Succeeded" || pod.status?.phase === "Failed";
/** It counts as one of the pods someone asked for. */
export const isActive = (pod: Pod) => !isOver(pod) && !pod.metadata.deletionTimestamp;

/** Ready for as long as minReadySeconds says. Asks to be woken when that is in the future. */
export const isAvailable = (cluster: Cluster, pod: Pod, minReadySeconds = 0): boolean => {
  if (!isReady(pod)) return false;
  if (minReadySeconds === 0) return true;
  const since = Date.parse(pod.status!.conditions!.find((c) => c.type === "Ready")!.lastTransitionTime!) + minReadySeconds * 1000;
  if (since > cluster.now()) cluster.wakeAt(since);
  return since <= cluster.now();
};

/** The first number of a budget: 3 stays 3, "25%" of 4 is 1. */
export const share = (value: number | string | undefined, total: number, round: "up" | "down"): number => {
  if (typeof value !== "string" || !value.endsWith("%")) return Number(value ?? 0);
  const part = (parseFloat(value) / 100) * total;
  return round === "up" ? Math.ceil(part) : Math.floor(part);
};

/**
 * The pods an object is in charge of. Pods that fit its selector and have
 * no owner become its own; the ones that no longer fit are let go.
 */
export const podsOf = (cluster: Cluster, owner: KObject): Pod[] => {
  const mine: Pod[] = [];
  for (const pod of cluster.list<Pod>("Pod", owner.metadata.namespace)) {
    const fits = matches(owner.spec.selector, pod.metadata.labels);
    if (isOwnedBy(pod, owner)) {
      if (fits) mine.push(pod);
      else cluster.change(pod, (p) => void delete p.metadata.ownerReferences);
    } else if (fits && !ownerOf(pod) && isActive(pod)) mine.push(cluster.change(pod, (p) => void (p.metadata.ownerReferences = [asOwner(owner)])));
  }
  return mine;
};

/** When something that failed is tried again, by what it was for. */
const retries = new WeakMap<Cluster, Map<string, { due: number; wait: number }>>();

/** Try something that may be refused. Each time it fails the next try is further away. */
export const attempt = (cluster: Cluster, key: string, action: () => void, refused: (e: ApiError) => void): boolean => {
  let list = retries.get(cluster);
  if (!list) retries.set(cluster, (list = new Map()));
  const last = list.get(key);
  if (last && last.due > cluster.now()) {
    cluster.wakeAt(last.due);
    return false;
  }
  try {
    action();
    list.delete(key);
    return true;
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    const wait = Math.min((last?.wait ?? 1000) * 2, 60_000);
    list.set(key, { due: cluster.now() + wait, wait });
    cluster.wakeAt(cluster.now() + wait);
    refused(e);
    return false;
  }
};

export interface NewPod {
  name?: string;
  labels?: Record<string, string>;
  edit?: (pod: Pod) => void;
}

/** Make a pod from a template. Returns whether it was accepted. */
export const makePod = (cluster: Cluster, owner: KObject, template: PodTemplate, component: string, options: NewPod = {}): boolean => {
  const { metadata = {}, spec } = copy(template);
  const pod: Pod = {
    apiVersion: "v1", kind: "Pod", spec,
    metadata: {
      ...(options.name ? { name: options.name } : { name: "", generateName: `${owner.metadata.name}-` }),
      namespace: owner.metadata.namespace, labels: { ...metadata.labels, ...options.labels }, ...(metadata.annotations ? { annotations: metadata.annotations } : {}), ownerReferences: [asOwner(owner)],
    },
  };
  options.edit?.(pod);
  return attempt(cluster, owner.metadata.uid!, () => {
    const made = create(cluster, pod);
    cluster.event(owner, "Normal", "SuccessfulCreate", owner.kind === "StatefulSet" ? `create Pod ${made.metadata.name} in StatefulSet ${owner.metadata.name} successful` : `Created pod: ${made.metadata.name}`, component);
  }, (e) => cluster.event(owner, "Warning", "FailedCreate", owner.kind === "StatefulSet" ? `create Pod ${options.name} in StatefulSet ${owner.metadata.name} failed error: ${e.message}` : `Error creating: ${e.message}`, component));
};

export const deletePod = (cluster: Cluster, owner: KObject, pod: Pod, component: string): void => {
  if (pod.metadata.deletionTimestamp) return;
  remove(cluster, pod);
  cluster.event(owner, "Normal", "SuccessfulDelete", owner.kind === "StatefulSet" ? `delete Pod ${pod.metadata.name} in StatefulSet ${owner.metadata.name} successful` : `Deleted pod: ${pod.metadata.name}`, component);
};

export const setStatus = <T extends KObject>(cluster: Cluster, object: T, status: Loose): void => {
  // Counts that are zero are not written.
  const clean = Object.fromEntries(Object.entries(status).filter(([, v]) => v !== undefined));
  cluster.change(object, (o) => void ((o as KObject).status = clean));
};

// ---- Revisions of StatefulSets and DaemonSets ---------------------------------------

export const revisionsOf = (cluster: Cluster, owner: KObject) => cluster.list("ControllerRevision", owner.metadata.namespace).filter((r) => isOwnedBy(r, owner)).sort((a, b) => a.revision - b.revision);

/** The revision of the template an object has now, made if it is new. Old ones are kept for `rollout undo`. */
export const currentRevision = (cluster: Cluster, owner: KObject): KObject => {
  const all = revisionsOf(cluster, owner);
  const last = all[all.length - 1];
  const known = all.find((r) => stable(r.data.spec.template) === stable(owner.spec.template));
  if (known === last && known) return known;
  const revision = (last?.revision ?? 0) + 1;
  if (known) return cluster.change(known, (r) => void (r.revision = revision));
  const hash = templateHash(owner.spec.template);
  const made = cluster.add({
    apiVersion: "apps/v1", kind: "ControllerRevision", revision, data: { spec: { template: owner.spec.template } },
    metadata: { name: `${owner.metadata.name}-${hash}`, namespace: owner.metadata.namespace, labels: { ...owner.spec.template.metadata?.labels, "controller-revision-hash": hash }, ownerReferences: [asOwner(owner)], ...(owner.metadata.annotations?.["kubernetes.io/change-cause"] ? { annotations: { "kubernetes.io/change-cause": owner.metadata.annotations["kubernetes.io/change-cause"] } } : {}) },
  });
  for (const old of all.slice(0, Math.max(0, all.length - (owner.spec.revisionHistoryLimit ?? 10)))) cluster.drop(old);
  return made;
};
