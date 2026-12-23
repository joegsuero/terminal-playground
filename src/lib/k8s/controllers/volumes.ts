/** Claims and volumes: who gets which, and the ones that are made when someone asks. */
import { create } from "../api";
import type { Cluster } from "../Cluster";
import { makeDirectory } from "../kubelet/volumes";
import type { KObject, Loose, Pod } from "../types";
import { amount, matches } from "../util";
import { isOver } from "./workload";

const COMPONENT = "persistentvolume-controller";
const PROVISIONER = "rancher.io/local-path";
const PROVIDER = `${PROVISIONER}_local-path-provisioner`;
/** How long it takes to make a volume. */
const MAKING = 1_800;

const usersOf = (cluster: Cluster, claim: KObject) => cluster.list<Pod>("Pod", claim.metadata.namespace).filter((p) => !isOver(p) && p.spec!.volumes?.some((v) => v.persistentVolumeClaim?.claimName === claim.metadata.name));
const waits = (cluster: Cluster, claim: KObject) => cluster.find("StorageClass", undefined, claim.spec.storageClassName ?? "")?.volumeBindingMode === "WaitForFirstConsumer";

/** Why the claims of a pod keep it from being scheduled. "" when they are on their way. null when nothing does. */
export const claimProblem = (cluster: Cluster, pod: Pod): string | null => {
  let coming = false;
  for (const { persistentVolumeClaim: v } of pod.spec!.volumes ?? []) {
    if (!v) continue;
    const claim = cluster.find("PersistentVolumeClaim", pod.metadata.namespace, v.claimName);
    if (!claim) return `persistentvolumeclaim "${v.claimName}" not found.`;
    if (claim.metadata.deletionTimestamp) return `persistentvolumeclaim "${v.claimName}" is being deleted.`;
    if (claim.status?.phase === "Bound") continue;
    if (!waits(cluster, claim)) return "pod has unbound immediate PersistentVolumeClaims.";
    coming = true;
  }
  return coming ? "" : null;
};

const bind = (cluster: Cluster, claim: KObject, volume: KObject) => {
  const { name, namespace, uid } = claim.metadata;
  cluster.change(volume, (v) => {
    v.spec.claimRef = { apiVersion: "v1", kind: "PersistentVolumeClaim", name, namespace, uid };
    v.status = { phase: "Bound" };
  });
  cluster.change(claim, (c) => {
    c.metadata.annotations = { ...c.metadata.annotations, "pv.kubernetes.io/bind-completed": "yes" };
    c.spec.volumeName = volume.metadata.name;
    c.status = { accessModes: volume.spec.accessModes, capacity: { storage: volume.spec.capacity.storage }, phase: "Bound" };
  });
};

/** The smallest volume that fits a claim. */
const matching = (cluster: Cluster, claim: KObject): KObject | undefined => {
  const { spec, metadata } = claim;
  return cluster.list("PersistentVolume").filter((v) => {
    const ref = v.spec.claimRef;
    if (ref && (ref.name !== metadata.name || ref.namespace !== metadata.namespace || (ref.uid && ref.uid !== metadata.uid))) return false;
    if (v.metadata.deletionTimestamp || v.status?.phase === "Released") return false;
    if (spec.volumeName) return v.metadata.name === spec.volumeName;
    return (v.spec.storageClassName ?? "") === (spec.storageClassName ?? "") && (spec.accessModes as string[]).every((m) => v.spec.accessModes.includes(m)) && amount(v.spec.capacity.storage) >= amount(spec.resources.requests.storage) && (!spec.selector || matches(spec.selector, v.metadata.labels));
  }).sort((a, b) => amount(a.spec.capacity.storage) - amount(b.spec.capacity.storage))[0];
};

const provision = (cluster: Cluster, claim: KObject, c: KObject, node: string) => {
  const { name, namespace, uid } = claim.metadata;
  const id = `pvc-${uid}`;
  const path = `/var/local-path-provisioner/${id}_${namespace}_${name}`;
  makeDirectory(cluster.engineOf(node), path, "drwxrwxrwx");
  const volume = create(cluster, {
    apiVersion: "v1", kind: "PersistentVolume", metadata: { name: id, annotations: { "pv.kubernetes.io/provisioned-by": PROVISIONER }, finalizers: ["kubernetes.io/pv-protection"] },
    spec: { accessModes: claim.spec.accessModes, capacity: { storage: claim.spec.resources.requests.storage }, hostPath: { path, type: "DirectoryOrCreate" }, nodeAffinity: { required: { nodeSelectorTerms: [{ matchExpressions: [{ key: "kubernetes.io/hostname", operator: "In", values: [node] }] }] } }, persistentVolumeReclaimPolicy: c.reclaimPolicy, storageClassName: c.metadata.name, volumeMode: "Filesystem" },
  });
  cluster.event(claim, "Normal", "ProvisioningSucceeded", `Successfully provisioned volume ${id}`, PROVIDER);
  bind(cluster, claim, volume);
};

/** When each claim that is being made will be ready. */
const making = new WeakMap<Cluster, Map<string, number>>();

const syncClaim = (cluster: Cluster, claim: KObject): void => {
  const { metadata, spec } = claim;
  if (metadata.deletionTimestamp) {
    // It stays while a pod uses it.
    if (usersOf(cluster, claim).length === 0) cluster.drop(claim);
    return;
  }
  if (claim.status?.phase === "Bound") {
    if (!cluster.find("PersistentVolume", undefined, spec.volumeName)) cluster.change(claim, (c) => void (c.status = { ...c.status, phase: "Lost" }));
    return;
  }
  const c = spec.storageClassName ? cluster.find("StorageClass", undefined, spec.storageClassName) : undefined;
  const user = usersOf(cluster, claim)[0];
  const ready = matching(cluster, claim);
  if (ready && (!waits(cluster, claim) || user)) return bind(cluster, claim, ready);
  const say = (type: "Normal" | "Warning", reason: string, message: string, who = COMPONENT) => {
    // Once: the real one repeats it every few seconds.
    if (!cluster.list("Event", metadata.namespace).some((e) => e.involvedObject.uid === metadata.uid && e.message === message)) cluster.event(claim, type, reason, message, who);
  };
  if (!spec.storageClassName) return say("Normal", "FailedBinding", "no persistent volumes available for this claim and no storage class is set");
  if (!c) return say("Warning", "ProvisioningFailed", `storageclass.storage.k8s.io "${spec.storageClassName}" not found`);
  if (waits(cluster, claim) && !user) return say("Normal", "WaitForFirstConsumer", "waiting for first consumer to be created before binding");
  if (c.provisioner !== PROVISIONER) return c.provisioner === "kubernetes.io/no-provisioner" ? undefined : say("Normal", "ExternalProvisioning", `Waiting for a volume to be created either by the external provisioner '${c.provisioner}' or manually by the system administrator. If volume creation is delayed, please verify that the provisioner is running and correctly registered.`);
  let list = making.get(cluster);
  if (!list) making.set(cluster, (list = new Map()));
  let due = list.get(metadata.uid!);
  if (due === undefined) {
    list.set(metadata.uid!, (due = cluster.now() + MAKING));
    say("Normal", "ExternalProvisioning", `Waiting for a volume to be created either by the external provisioner '${PROVISIONER}' or manually by the system administrator. If volume creation is delayed, please verify that the provisioner is running and correctly registered.`);
    say("Normal", "Provisioning", `External provisioner is provisioning volume for claim "${metadata.namespace}/${metadata.name}"`, PROVIDER);
  }
  if (due > cluster.now()) return cluster.wakeAt(due);
  if (!(spec.accessModes as string[]).every((m) => m === "ReadWriteOnce" || m === "ReadWriteOncePod")) return say("Warning", "ProvisioningFailed", `failed to provision volume with StorageClass "${c.metadata.name}": NodePath only supports ReadWriteOnce and ReadWriteOncePod (1.22+) access modes`, PROVIDER);
  provision(cluster, claim, c, cluster.list("Node")[0].metadata.name);
};

const syncVolume = (cluster: Cluster, volume: KObject): void => {
  const ref: Loose = volume.spec.claimRef;
  const claim = ref && cluster.find("PersistentVolumeClaim", ref.namespace, ref.name);
  if (ref?.uid && claim?.metadata.uid !== ref.uid) {
    if (volume.spec.persistentVolumeReclaimPolicy === "Delete" && volume.metadata.annotations?.["pv.kubernetes.io/provisioned-by"]) {
      for (const engine of cluster.nodes.values()) engine.host.remove(volume.spec.hostPath.path, true);
      return cluster.drop(volume);
    }
    if (volume.status?.phase !== "Released") cluster.change(volume, (v) => void (v.status = { phase: "Released" }));
  } else if (!ref?.uid && volume.status?.phase !== "Available") cluster.change(volume, (v) => void (v.status = { phase: "Available" }));
  if (volume.metadata.deletionTimestamp && !(claim && ref.uid === claim.metadata.uid)) cluster.drop(volume);
};

export const volumes = (cluster: Cluster): void => {
  cluster.list("PersistentVolume").forEach((v) => syncVolume(cluster, v));
  cluster.list("PersistentVolumeClaim").forEach((c) => syncClaim(cluster, c));
};
