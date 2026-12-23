/** The last word before an object is kept: accounts, addresses, limits and quotas. */
import type { Cluster } from "./Cluster";
import { ApiError } from "./errors";
import { ingressClash } from "./ingress";
import { fullName, resourceOf } from "./resources";
import type { Container, KObject, Loose, Pod, PodSpec, Service, Toleration } from "./types";
import { amount, newUid, quantity, requestsOf, same, suffix } from "./util";

const forbidden = (o: KObject, why: string) => new ApiError("Forbidden", `${fullName(resourceOf(o.kind))} "${o.metadata.name ?? o.metadata.generateName}" is forbidden: ${why}`);

// ---- Pods ---------------------------------------------------------------------------

export const TOKEN_PATH = "/var/run/secrets/kubernetes.io/serviceaccount";

const NOT_READY: Toleration[] = ["not-ready", "unreachable"].map((k) => ({ effect: "NoExecute", key: `node.kubernetes.io/${k}`, operator: "Exists", tolerationSeconds: 300 }));

export const qosOf = (spec: PodSpec): string => {
  const all = [...spec.containers, ...(spec.initContainers ?? [])];
  if (all.every((c) => !Object.keys(c.resources?.requests ?? {}).length && !Object.keys(c.resources?.limits ?? {}).length)) return "BestEffort";
  const sure = (c: Container) => ["cpu", "memory"].every((r) => c.resources?.limits?.[r] !== undefined && amount(c.resources.limits[r]) === amount(c.resources.requests?.[r]));
  return all.every(sure) ? "Guaranteed" : "Burstable";
};

/** A LimitRange gives containers what they do not ask for, and refuses what is too much. */
const applyLimits = (cluster: Cluster, pod: Pod) => {
  const limits = cluster.list("LimitRange", pod.metadata.namespace).flatMap((l) => l.spec.limits as Loose[]).filter((l) => l.type === "Container");
  for (const l of limits) {
    for (const c of [...pod.spec!.containers, ...(pod.spec!.initContainers ?? [])]) {
      const asked = c.resources?.requests ?? {};
      const own = c.resources?.limits ?? {};
      const limit = { ...l.default, ...own };
      const request = { ...l.defaultRequest, ...Object.fromEntries(Object.entries(own).filter(([k]) => !(k in asked))), ...asked };
      c.resources = { ...(Object.keys(limit).length ? { limits: limit } : {}), ...(Object.keys(request).length ? { requests: request } : {}) };
      for (const [k, max] of Object.entries<string>(l.max ?? {})) {
        if (limit[k] === undefined) throw forbidden(pod, `maximum ${k} usage per Container is ${max}.  No limit is specified`);
        if (amount(limit[k]) > amount(max)) throw forbidden(pod, `maximum ${k} usage per Container is ${max}, but limit is ${limit[k]}`);
      }
      for (const [k, min] of Object.entries<string>(l.min ?? {})) if (amount(request[k]) < amount(min)) throw forbidden(pod, `minimum ${k} usage per Container is ${min}, but request is ${request[k] ?? 0}`);
    }
  }
};

const admitPod = (cluster: Cluster, pod: Pod) => {
  const spec = pod.spec!;
  if (!Array.isArray(spec.containers)) return;
  const account = cluster.find("ServiceAccount", pod.metadata.namespace, spec.serviceAccountName!);
  if (!account) throw forbidden(pod, `error looking up service account ${pod.metadata.namespace}/${spec.serviceAccountName}: serviceaccount "${spec.serviceAccountName}" not found`);
  if (spec.priorityClassName) {
    const known = cluster.find("PriorityClass", undefined, spec.priorityClassName);
    if (!known) throw forbidden(pod, `no PriorityClass with name ${spec.priorityClassName} was found`);
    spec.priority = known.value;
  }
  if ((spec.automountServiceAccountToken ?? account.automountServiceAccountToken) !== false && !spec.volumes?.some((v) => v.name.startsWith("kube-api-access-"))) {
    const name = `kube-api-access-${suffix()}`;
    spec.volumes = [...(spec.volumes ?? []), { name, projected: { defaultMode: 420, sources: [{ serviceAccountToken: { expirationSeconds: 3607, path: "token" } }, { configMap: { items: [{ key: "ca.crt", path: "ca.crt" }], name: "kube-root-ca.crt" } }, { downwardAPI: { items: [{ fieldRef: { apiVersion: "v1", fieldPath: "metadata.namespace" }, path: "namespace" }] } }] } }];
    for (const c of [...spec.containers, ...(spec.initContainers ?? [])]) c.volumeMounts = [...(c.volumeMounts ?? []), { mountPath: TOKEN_PATH, name, readOnly: true }];
  }
  for (const t of NOT_READY) if (!spec.tolerations?.some((x) => (!x.key && x.operator === "Exists") || (x.key === t.key && (!x.effect || x.effect === t.effect)))) spec.tolerations = [...(spec.tolerations ?? []), t];
  applyLimits(cluster, pod);
  pod.status = { phase: "Pending", qosClass: qosOf(spec) };
};

// ---- Quotas ---------------------------------------------------------------------------

/** What one object takes from a quota, for the resources that quota names. */
const costOf = (o: KObject, hard: string[]): Record<string, number> => {
  const r = resourceOf(o.kind);
  const cost: Record<string, number> = {};
  const count = (name: string) => hard.includes(name) && (cost[name] = 1);
  count(`count/${fullName(r)}`);
  if (["Service", "ConfigMap", "Secret", "PersistentVolumeClaim", "ResourceQuota", "ReplicationController"].includes(o.kind)) count(r.plural);
  if (o.kind === "Service") {
    if (o.spec.type === "LoadBalancer") count("services.loadbalancers");
    if (o.spec.type === "NodePort" || o.spec.type === "LoadBalancer") count("services.nodeports");
  }
  if (o.kind === "PersistentVolumeClaim" && hard.includes("requests.storage")) cost["requests.storage"] = amount(o.spec.resources.requests.storage);
  if (o.kind === "Pod") {
    if (["Succeeded", "Failed"].includes(o.status?.phase)) return {};
    count("pods");
    for (const what of ["requests", "limits"] as const) {
      const sum = requestsOf(o.spec, what);
      for (const res of ["cpu", "memory", "ephemeral-storage"]) {
        for (const name of [`${what}.${res}`, ...(what === "requests" ? [res] : [])]) if (hard.includes(name)) cost[name] = sum[res] ?? 0;
      }
    }
  }
  return cost;
};

const COUNTED = ["Pod", "Service", "ConfigMap", "Secret", "PersistentVolumeClaim", "ResourceQuota", "Deployment", "ReplicaSet", "StatefulSet", "Job", "CronJob"];

export const usedBy = (cluster: Cluster, namespace: string, hard: string[]): Record<string, number> => {
  const used = Object.fromEntries(hard.map((h) => [h, 0]));
  for (const kind of COUNTED) for (const o of cluster.list(kind, namespace)) for (const [k, v] of Object.entries(costOf(o, hard))) used[k] += v;
  return used;
};

const checkQuota = (cluster: Cluster, o: KObject) => {
  for (const q of cluster.list("ResourceQuota", o.metadata.namespace)) {
    const hard = Object.keys(q.spec.hard ?? {});
    const cost = costOf(o, hard);
    if (o.kind === "Pod") {
      const unsaid = hard.filter((h) => /^(requests\.|limits\.)?(cpu|memory)$/.test(h)).flatMap((h) => {
        const what = h.startsWith("limits.") ? "limits" : "requests";
        const names = (o.spec as PodSpec).containers.filter((c) => c.resources?.[what]?.[h.split(".").pop()!] === undefined).map((c) => c.name);
        return names.length ? [`${h} for: ${names.join(",")}`] : [];
      });
      if (unsaid.length > 0) throw forbidden(o, `failed quota: ${q.metadata.name}: must specify ${unsaid.join("; ")}`);
    }
    const used = usedBy(cluster, o.metadata.namespace!, hard);
    const over = Object.keys(cost).filter((k) => cost[k] > 0 && used[k] + cost[k] > amount(q.spec.hard[k])).sort();
    if (over.length > 0) {
      const list = (value: (k: string) => string) => over.map((k) => `${k}=${value(k)}`).join(",");
      throw forbidden(o, `exceeded quota: ${q.metadata.name}, requested: ${list((k) => quantity(cost[k], k))}, used: ${list((k) => quantity(used[k], k))}, limited: ${list((k) => String(q.spec.hard[k]))}`);
    }
  }
};

// ---- Services ----------------------------------------------------------------------------

const admitService = (cluster: Cluster, s: Service, old?: Service) => {
  const spec = s.spec!;
  if (spec.type === "ExternalName") {
    delete spec.clusterIP;
    delete spec.clusterIPs;
    return;
  }
  const others = cluster.list<Service>("Service").filter((o) => o.metadata.uid !== old?.metadata.uid);
  const invalidIp = (why: string) => new ApiError("Invalid", `The Service "${s.metadata.name}" is invalid: spec.clusterIPs: Invalid value: []string{"${spec.clusterIP}"}: ${why}`);
  if (!spec.clusterIP) {
    spec.clusterIP = old?.spec?.clusterIP;
    while (!spec.clusterIP || others.some((o) => o.spec!.clusterIP === spec.clusterIP)) spec.clusterIP = `10.96.${1 + Math.floor(Math.random() * 254)}.${1 + Math.floor(Math.random() * 254)}`;
  } else if (spec.clusterIP !== "None" && !old) {
    if (!/^10\.96\.\d+\.\d+$/.test(spec.clusterIP)) throw invalidIp("failed to allocate IP: the provided IP is not in the valid range. The range of valid IPs is 10.96.0.0/16");
    if (others.some((o) => o.spec!.clusterIP === spec.clusterIP)) throw invalidIp(`failed to allocate IP ${spec.clusterIP}: provided IP is already allocated`);
  }
  spec.clusterIPs = [spec.clusterIP!];
  const open = ["NodePort", "LoadBalancer"].includes(spec.type!);
  const taken = new Set(others.flatMap((o) => (o.spec!.ports ?? []).map((p) => p.nodePort)));
  (spec.ports ?? []).forEach((p, i) => {
    if (!open) {
      // The port it had goes when the service is no longer open to the outside.
      if (old && old.spec!.type !== spec.type) delete p.nodePort;
      return;
    }
    if (p.nodePort) {
      const bad = (why: string) => new ApiError("Invalid", `The Service "${s.metadata.name}" is invalid: spec.ports[${i}].nodePort: Invalid value: ${p.nodePort}: ${why}`);
      if (p.nodePort < 30000 || p.nodePort > 32767) throw bad("provided port is not in the valid range. The range of valid ports is 30000-32767");
      if (taken.has(p.nodePort)) throw bad("provided port is already allocated");
    } else {
      p.nodePort = old?.spec?.ports?.find((o) => o.port === p.port && (o.name ?? "") === (p.name ?? ""))?.nodePort;
      // The first 86 are left for those who choose one.
      while (!p.nodePort || taken.has(p.nodePort)) p.nodePort = 30086 + Math.floor(Math.random() * 2682);
    }
    taken.add(p.nodePort);
  });
};

// ---- Everything --------------------------------------------------------------------------

export const defaultClass = (cluster: Cluster) => cluster.list("StorageClass").find((c) => c.metadata.annotations?.["storageclass.kubernetes.io/is-default-class"] === "true")?.metadata.name;

const admitJob = (job: KObject) => {
  const { spec, metadata } = job;
  if (spec?.manualSelector || !spec?.template) return;
  metadata.uid = newUid();
  const labels = { "batch.kubernetes.io/controller-uid": metadata.uid, "batch.kubernetes.io/job-name": metadata.name, "controller-uid": metadata.uid, "job-name": metadata.name };
  spec.selector = { matchLabels: { "batch.kubernetes.io/controller-uid": metadata.uid } };
  spec.template.metadata = { ...spec.template.metadata, labels: { ...spec.template.metadata?.labels, ...labels } };
  metadata.labels = { ...spec.template.metadata.labels, ...metadata.labels };
};

const checkIngress = (cluster: Cluster, o: KObject) => {
  const clash = o.spec && ingressClash(cluster, o);
  if (clash) throw new ApiError("BadRequest", clash);
};

export const admit = (cluster: Cluster, o: KObject): void => {
  if (o.kind === "Pod") admitPod(cluster, o as Pod);
  if (o.kind === "Service") admitService(cluster, o as Service);
  if (o.kind === "Job") admitJob(o);
  if (o.kind === "PersistentVolumeClaim" && o.spec) {
    o.spec.storageClassName ??= defaultClass(cluster);
    o.metadata.finalizers = [...new Set([...(o.metadata.finalizers ?? []), "kubernetes.io/pvc-protection"])];
    o.status = { phase: "Pending" };
  }
  if (o.kind === "Ingress") {
    o.status = { loadBalancer: {} };
    checkIngress(cluster, o);
  }
  if (o.kind === "Service") (o as KObject).status = { loadBalancer: {} };
  if (o.kind === "Namespace") o.status = { phase: "Active" };
  if (o.kind === "PersistentVolume") o.status = { phase: "Pending" };
  if (o.kind !== "ResourceQuota" && resourceOf(o.kind).namespaced) checkQuota(cluster, o);
};

export const admitUpdate = (cluster: Cluster, old: KObject, next: KObject): void => {
  if (old.kind === "Ingress") checkIngress(cluster, next);
  if (old.kind === "Service") admitService(cluster, next as Service, old as Service);
  // What the server wrote in a job stays there when the manifest is applied again.
  if (old.kind === "Job" && same({ ...old.spec.template, metadata: 0 }, { ...next.spec?.template, metadata: 0 })) {
    next.spec.selector = old.spec.selector;
    next.spec.template = old.spec.template;
  }
};
