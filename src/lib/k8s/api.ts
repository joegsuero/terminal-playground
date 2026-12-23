/** The API server: what happens when someone, or a controller, creates, changes or deletes an object. */
import { admit, admitUpdate } from "./admission";
import type { Cluster } from "./Cluster";
import { applyDefaults } from "./defaults";
import { ApiError, invalid, notFound } from "./errors";
import { fullName, resourceOf } from "./resources";
import type { KObject, Loose, Pod } from "./types";
import { copy, stamp, suffix } from "./util";
import { validate, validateUpdate } from "./validate";

export interface WriteOptions {
  dryRun?: boolean;
}

/** Fill in, check and admit an object, without keeping it. */
const prepare = (cluster: Cluster, given: KObject): KObject => {
  const o = copy(given);
  const r = resourceOf(o.kind);
  if (!r.verbs.includes("create")) throw new ApiError("MethodNotAllowed", "the server does not allow this method on the requested resource");
  o.metadata = { ...o.metadata };
  // These are the server's to write.
  for (const f of ["uid", "resourceVersion", "creationTimestamp", "deletionTimestamp", "deletionGracePeriodSeconds", "generation", "managedFields", "selfLink"]) delete (o.metadata as Loose)[f];
  if (r.namespaced) o.metadata.namespace ??= "default";
  if (!o.metadata.name && !o.metadata.generateName) throw invalid(o.kind, "", [{ path: "metadata.name", problem: "Required value: name or generateName is required" }]);
  if (r.namespaced) {
    const ns = cluster.find("Namespace", undefined, o.metadata.namespace!);
    if (!ns) throw notFound("namespaces", o.metadata.namespace!);
    if (ns.metadata.deletionTimestamp) throw new ApiError("Forbidden", `${fullName(r)} "${o.metadata.name}" is forbidden: unable to create new content in namespace ${o.metadata.namespace} because it is being terminated`);
  }
  const old = o.metadata.name ? cluster.find(o.kind, o.metadata.namespace, o.metadata.name) : undefined;
  if (old) throw new ApiError("AlreadyExists", `${old.metadata.deletionTimestamp ? "object is being deleted: " : ""}${fullName(r)} "${o.metadata.name}" already exists`);
  if (!["Pod", "Job"].includes(o.kind) || !o.status) delete o.status;
  o.metadata.name ||= `${o.metadata.generateName}${suffix()}`;
  applyDefaults(o);
  admit(cluster, o);
  const errors = validate(o);
  if (errors.length > 0) throw invalid(o.kind, o.metadata.name, errors);
  return o;
};

export const create = <T extends KObject>(cluster: Cluster, object: T, options: WriteOptions = {}): T => {
  const ready = prepare(cluster, object) as T;
  if (options.dryRun) return { ...ready, metadata: { ...ready.metadata, creationTimestamp: stamp(cluster.now()) } };
  const made = cluster.add(ready);
  cluster.settle();
  return cluster.find<T>(made.kind, made.metadata.namespace, made.metadata.name) ?? made;
};

/** Templates say `creationTimestamp: null`, which a merge takes for an order to remove it. It is no change. */
const keepBlank = (old: KObject, next: KObject) => {
  const templates = (o: KObject) => [o.spec?.template, o.spec?.jobTemplate, o.spec?.jobTemplate?.spec?.template].map((t) => t?.metadata as Loose | undefined);
  const now = templates(next);
  templates(old).forEach((before, i) => {
    if (before?.creationTimestamp === null && now[i]) now[i]!.creationTimestamp = null;
  });
};

/** Replace the spec, labels and data of an object. Its status stays what it is. */
export const update = <T extends KObject>(cluster: Cluster, object: T, options: WriteOptions = {}): T => {
  const old = cluster.get<T>(object.kind, object.metadata.namespace, object.metadata.name);
  const next = copy(object);
  if (next.metadata.resourceVersion && next.metadata.resourceVersion !== old.metadata.resourceVersion) {
    throw new ApiError("Conflict", `Operation cannot be fulfilled on ${fullName(resourceOf(old.kind))} "${old.metadata.name}": the object has been modified; please apply your changes to the latest version and try again`);
  }
  const { uid, resourceVersion, generation, creationTimestamp, deletionTimestamp, deletionGracePeriodSeconds, ownerReferences } = old.metadata;
  next.metadata = JSON.parse(JSON.stringify({ ...next.metadata, namespace: old.metadata.namespace, uid, resourceVersion, generation, creationTimestamp, deletionTimestamp, deletionGracePeriodSeconds, ownerReferences: next.metadata.ownerReferences ?? ownerReferences }));
  if (old.status !== undefined) (next as KObject).status = old.status;
  else delete (next as KObject).status;
  keepBlank(old, next);
  applyDefaults(next);
  admitUpdate(cluster, old, next);
  const errors = [...validate(next), ...validateUpdate(old, next)];
  if (errors.length > 0) throw invalid(next.kind, next.metadata.name, errors);
  if (options.dryRun) return next;
  const made = cluster.save(next);
  cluster.settle();
  return cluster.find<T>(made.kind, made.metadata.namespace, made.metadata.name) ?? made;
};

export interface DeleteOptions {
  /** Seconds the programs get to end. */
  grace?: number;
  /** What it made stays: `--cascade=orphan`. */
  orphan?: boolean;
}

/**
 * Delete an object. Pods and namespaces take a moment: they are marked, and
 * whoever is in charge of them takes them out when they are done.
 */
export const remove = (cluster: Cluster, object: KObject, options: DeleteOptions = {}): void => {
  const { kind, metadata } = object;
  const now = cluster.find(kind, metadata.namespace, metadata.name);
  if (!now || now.metadata.uid !== metadata.uid) return;
  if (kind === "Namespace") {
    if (["default", "kube-system", "kube-public", "kube-node-lease"].includes(metadata.name)) throw new ApiError("Forbidden", `namespaces "${metadata.name}" is forbidden: this namespace may not be deleted`);
    cluster.change(now, (n) => {
      n.metadata.deletionTimestamp ??= stamp(cluster.now());
      n.status = { phase: "Terminating" };
    });
  } else if (kind === "Pod" && (now as Pod).spec!.nodeName && options.grace !== 0) {
    const grace = options.grace ?? (now as Pod).spec!.terminationGracePeriodSeconds ?? 30;
    cluster.change(now, (p) => {
      p.metadata.deletionTimestamp ??= stamp(cluster.now() + grace * 1000);
      p.metadata.deletionGracePeriodSeconds = grace;
    });
  } else if (now.metadata.finalizers?.length) {
    cluster.change(now, (o) => {
      o.metadata.deletionTimestamp ??= stamp(cluster.now());
      o.metadata.deletionGracePeriodSeconds = 0;
    });
  } else {
    if (options.orphan) {
      for (const k of ["Pod", "ReplicaSet", "Job"]) {
        for (const o of cluster.list(k, metadata.namespace)) {
          if (o.metadata.ownerReferences?.some((r) => r.uid === metadata.uid)) cluster.change(o, (c) => void (c.metadata.ownerReferences = c.metadata.ownerReferences!.filter((r) => r.uid !== metadata.uid)));
        }
      }
    }
    cluster.drop(now);
  }
  cluster.settle();
};
