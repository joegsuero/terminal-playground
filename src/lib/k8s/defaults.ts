/** What the API server fills in when a manifest does not say it. */
import type { Container, KObject, Loose, PodSpec, ProbeSpec } from "./types";
import { amount } from "./util";

const fill = (target: Loose, values: Loose) => {
  for (const [k, v] of Object.entries(values)) target[k] ??= v;
};

/** 0.5 is kept as 500m, and 1024Mi as 1Gi. */
const canonical = (q: string | number): string => {
  const [, number, unit] = String(q).match(/^([\d.]+)([a-zA-Z]*)$/) ?? [];
  if (number === undefined) return String(q);
  if (/^[KMGT]i$/.test(unit)) {
    const bytes = amount(q);
    for (const u of ["Ti", "Gi", "Mi", "Ki"]) if (Number.isInteger(bytes / amount(`1${u}`))) return `${bytes / amount(`1${u}`)}${u}`;
    return String(Math.round(bytes));
  }
  if (unit === "" || unit === "m") return Number.isInteger(amount(q)) ? String(amount(q)) : `${Math.ceil(amount(q) * 1000 - 1e-9)}m`;
  return String(q);
};

const probe = (p: ProbeSpec | undefined) => {
  if (!p) return;
  if (p.httpGet) fill(p.httpGet, { path: "/", scheme: "HTTP" });
  fill(p, { failureThreshold: 3, periodSeconds: 10, successThreshold: 1, timeoutSeconds: 1 });
};

const container = (c: Container) => {
  const tag = c.image?.includes("@") ? "digest" : c.image?.split("/").pop()!.split(":")[1] ?? "latest";
  fill(c, { imagePullPolicy: tag === "latest" ? "Always" : "IfNotPresent", resources: {}, terminationMessagePath: "/dev/termination-log", terminationMessagePolicy: "File" });
  for (const p of c.ports ?? []) fill(p, { protocol: "TCP" });
  [c.livenessProbe, c.readinessProbe, c.startupProbe].forEach(probe);
  for (const list of [c.resources?.requests, c.resources?.limits]) for (const [k, v] of Object.entries(list ?? {})) list![k] = canonical(v);
  // A limit with no request asks for the limit.
  if (c.resources?.limits) c.resources.requests = { ...c.resources.limits, ...c.resources.requests };
  for (const e of c.env ?? []) if (e.valueFrom?.fieldRef) fill(e.valueFrom.fieldRef, { apiVersion: "v1" });
};

export const podDefaults = (spec: PodSpec | undefined) => {
  if (!spec) return;
  [...(Array.isArray(spec.containers) ? spec.containers : []), ...(spec.initContainers ?? [])].forEach(container);
  for (const v of spec.volumes ?? []) {
    if (v.configMap) fill(v.configMap, { defaultMode: 420 });
    if (v.secret) fill(v.secret, { defaultMode: 420 });
    if (v.hostPath) fill(v.hostPath, { type: "" });
    if (Object.keys(v).length === 1) v.emptyDir = {};
  }
  if (spec.serviceAccount && !spec.serviceAccountName) spec.serviceAccountName = spec.serviceAccount;
  if (spec.serviceAccountName) spec.serviceAccount = spec.serviceAccountName;
  fill(spec, { dnsPolicy: "ClusterFirst", restartPolicy: "Always", schedulerName: "default-scheduler", securityContext: {}, terminationGracePeriodSeconds: 30 });
};

const jobDefaults = (spec: Loose) => {
  if (!spec) return;
  podDefaults(spec.template?.spec);
  if (spec.parallelism === undefined && spec.completions === undefined) spec.completions = 1;
  fill(spec, { backoffLimit: 6, completionMode: "NonIndexed", parallelism: 1, podReplacementPolicy: "TerminatingOrFailed", suspend: false });
};

const KINDS: Record<string, (o: Loose) => void> = {
  Pod: (o) => {
    podDefaults(o.spec);
    if (o.spec) fill(o.spec, { enableServiceLinks: true, preemptionPolicy: "PreemptLowerPriority", priority: 0, serviceAccount: "default", serviceAccountName: "default" });
  },
  Deployment: (o) => {
    podDefaults(o.spec.template?.spec);
    fill(o.spec, { progressDeadlineSeconds: 600, replicas: 1, revisionHistoryLimit: 10, strategy: {} });
    fill(o.spec.strategy, { type: "RollingUpdate" });
    if (o.spec.strategy.type === "RollingUpdate") {
      fill(o.spec.strategy, { rollingUpdate: {} });
      fill(o.spec.strategy.rollingUpdate, { maxSurge: "25%", maxUnavailable: "25%" });
    }
  },
  ReplicaSet: (o) => {
    podDefaults(o.spec.template?.spec);
    fill(o.spec, { replicas: 1 });
  },
  StatefulSet: (o) => {
    podDefaults(o.spec.template?.spec);
    fill(o.spec, { persistentVolumeClaimRetentionPolicy: { whenDeleted: "Retain", whenScaled: "Retain" }, podManagementPolicy: "OrderedReady", replicas: 1, revisionHistoryLimit: 10, serviceName: "", updateStrategy: { type: "RollingUpdate" } });
    if (o.spec.updateStrategy.type === "RollingUpdate") {
      fill(o.spec.updateStrategy, { rollingUpdate: {} });
      fill(o.spec.updateStrategy.rollingUpdate, { partition: 0 });
    }
    for (const claim of o.spec.volumeClaimTemplates ?? []) {
      fill(claim, { apiVersion: "v1", kind: "PersistentVolumeClaim" });
      if (claim.spec) fill(claim.spec, { volumeMode: "Filesystem" });
    }
  },
  DaemonSet: (o) => {
    podDefaults(o.spec.template?.spec);
    fill(o.spec, { revisionHistoryLimit: 10, updateStrategy: { type: "RollingUpdate" } });
    if (o.spec.updateStrategy.type === "RollingUpdate") {
      fill(o.spec.updateStrategy, { rollingUpdate: {} });
      fill(o.spec.updateStrategy.rollingUpdate, { maxSurge: 0, maxUnavailable: 1 });
    }
  },
  Job: (o) => jobDefaults(o.spec),
  CronJob: (o) => {
    // What is about jobs is filled in on each job, not here.
    podDefaults(o.spec.jobTemplate?.spec?.template?.spec);
    fill(o.spec, { concurrencyPolicy: "Allow", failedJobsHistoryLimit: 1, successfulJobsHistoryLimit: 3, suspend: false });
  },
  Service: (o) => {
    fill(o.spec, { type: "ClusterIP", sessionAffinity: "None" });
    if (o.spec.type !== "ExternalName") fill(o.spec, { internalTrafficPolicy: "Cluster", ipFamilies: ["IPv4"], ipFamilyPolicy: "SingleStack" });
    if (["NodePort", "LoadBalancer"].includes(o.spec.type)) fill(o.spec, { externalTrafficPolicy: "Cluster" });
    if (o.spec.type === "LoadBalancer") fill(o.spec, { allocateLoadBalancerNodePorts: true });
    for (const p of o.spec.ports ?? []) fill(p, { protocol: "TCP", targetPort: p.port });
  },
  Secret: (o) => {
    fill(o, { type: "Opaque" });
    if (!o.stringData) return;
    o.data = { ...o.data, ...Object.fromEntries(Object.entries(o.stringData).map(([k, v]) => [k, encode64(String(v))])) };
    delete o.stringData;
  },
  Namespace: (o) => {
    o.metadata.labels = { "kubernetes.io/metadata.name": o.metadata.name, ...o.metadata.labels };
    fill(o, { spec: {} });
    fill(o.spec, { finalizers: ["kubernetes"] });
  },
  PersistentVolumeClaim: (o) => fill(o.spec, { volumeMode: "Filesystem" }),
  PersistentVolume: (o) => {
    fill(o.spec, { persistentVolumeReclaimPolicy: "Retain", volumeMode: "Filesystem" });
    if (o.spec.hostPath) fill(o.spec.hostPath, { type: "" });
  },
  StorageClass: (o) => fill(o, { reclaimPolicy: "Delete", volumeBindingMode: "Immediate" }),
  NetworkPolicy: (o) => fill(o.spec, { policyTypes: ["Ingress", ...(o.spec.egress ? ["Egress"] : [])] }),
  HorizontalPodAutoscaler: (o) => {
    fill(o.spec, { minReplicas: 1 });
    // The first version of the API could only say one thing.
    const percent = o.spec.targetCPUUtilizationPercentage;
    delete o.spec.targetCPUUtilizationPercentage;
    o.apiVersion = "autoscaling/v2";
    fill(o.spec, { metrics: [{ type: "Resource", resource: { name: "cpu", target: { type: "Utilization", averageUtilization: percent ?? 80 } } }] });
  },
  RoleBinding: (o) => o.subjects?.forEach((s: Loose) => s.kind !== "ServiceAccount" && fill(s, { apiGroup: "rbac.authorization.k8s.io" })),
  ClusterRoleBinding: (o) => o.subjects?.forEach((s: Loose) => s.kind !== "ServiceAccount" && fill(s, { apiGroup: "rbac.authorization.k8s.io" })),
  LimitRange: (o) => {
    for (const l of o.spec.limits ?? []) {
      if (l.type !== "Container") continue;
      if (l.max && !l.default) l.default = { ...l.max };
      if (l.default || l.min) l.defaultRequest = { ...l.default, ...l.min, ...l.defaultRequest };
    }
  },
};

/** Fill in an object, in place. */
export const applyDefaults = (o: KObject): void => {
  if (Object.hasOwn(KINDS, o.kind) && (o.spec !== undefined || ["Secret", "Namespace", "StorageClass", "RoleBinding", "ClusterRoleBinding"].includes(o.kind))) KINDS[o.kind](o);
};

export const encode64 = (text: string) => btoa(Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join(""));
/** The text behind the base64, or null when it is not base64. */
export const decode64 = (text: string): string | null => {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(text.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
};
