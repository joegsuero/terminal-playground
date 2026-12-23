/** `kubectl describe`: each kind in full, with what happened to it. The tabs are lined up by format.ts. */
import { newReplicaSet, replicaSetsOf } from "@/lib/k8s/controllers/deployment";
import { decode64 } from "@/lib/k8s/defaults";
import type { Container, ContainerState, ContainerStatus, Deployment, KObject, Labels, Loose, Pod, PodTemplate, ProbeSpec, ReplicaSet, Volume } from "@/lib/k8s/types";
import { amount, labelText, ownerOf, quantity, requestsOf, selectorText } from "@/lib/k8s/util";
import type { Running } from "@/lib/process";
import { Context, fail } from "./context";
import { align, DESCRIBE } from "./format";
import { RULE_HEADER, ruleRows } from "./info";
import { yamlOf } from "./output";
import { findObjects, readFiles } from "./select";
import { ageOf, endpointText, externalIp, jobTime, lastSeen, modesText, rolesOf, targetsOf } from "./tables";

/** Tue, 01 Dec 2026 10:00:00 +0000 */
const date = (time: string | undefined) => (time ? new Date(time).toUTCString().replace("GMT", "+0000") : "<unset>");
const LAST = "kubectl.kubernetes.io/last-applied-configuration";

const multiline = (title: string, entries: string[]) => (entries.length ? entries.map((e, i) => `${i ? "" : `${title}:`}\t${e}\n`).join("") : `${title}:\t<none>\n`);
const labels = (title: string, map: Labels | undefined) => multiline(title, Object.keys(map ?? {}).sort().map((k) => `${k}=${map![k]}`));
const annotations = (map: Labels | undefined, title = "Annotations") => {
  const lines = Object.keys(map ?? {}).filter((k) => k !== LAST).sort().flatMap((k) => {
    const value = map![k];
    // A long one, or one of several lines, goes under its name.
    return value.length + k.length > 140 || value.includes("\n") ? [`${k}:`, ...value.replace(/\n$/, "").split("\n").map((l) => `  ${l.length > 137 ? `${l.slice(0, 137)}...` : l}`)] : [`${k}: ${value}`];
  });
  return multiline(title, lines);
};

const head = (o: KObject) => `Name:\t${o.metadata.name}\n${o.metadata.namespace === undefined ? "" : `Namespace:\t${o.metadata.namespace}\n`}`;
const meta = (o: KObject) => head(o) + labels("Labels", o.metadata.labels) + annotations(o.metadata.annotations);

const eventsOf = (ctx: Context, o: KObject): string => {
  const list = ctx.cluster.list("Event").filter((e) => e.involvedObject.uid === o.metadata.uid).sort((a, b) => (a.lastTimestamp === b.lastTimestamp ? Number(a.metadata.resourceVersion) - Number(b.metadata.resourceVersion) : a.lastTimestamp < b.lastTimestamp ? -1 : 1));
  if (ctx.flags.isSet("show-events") && !ctx.flags.has("show-events")) return "";
  if (list.length === 0) return "Events:\t<none>\n";
  return `Events:\n  Type\tReason\tAge\tFrom\tMessage\n  ----\t------\t----\t----\t-------\n${list.map((e) => `  ${e.type}\t${e.reason}\t${lastSeen(e, ctx.now())}\t${e.source.component}\t${e.message.trim()}\n`).join("")}`;
};

// ---- Pods and templates -----------------------------------------------------------------

const probe = (p: ProbeSpec) => {
  const tail = `delay=${p.initialDelaySeconds ?? 0}s timeout=${p.timeoutSeconds ?? 1}s period=${p.periodSeconds ?? 10}s #success=${p.successThreshold ?? 1} #failure=${p.failureThreshold ?? 3}`;
  if (p.exec) return `exec [${p.exec.command.join(" ")}] ${tail}`;
  if (p.httpGet) return `http-get ${(p.httpGet.scheme ?? "HTTP").toLowerCase()}://${p.httpGet.host ?? ""}:${p.httpGet.port}${p.httpGet.path ?? "/"} ${tail}`;
  if (p.tcpSocket) return `tcp-socket ${p.tcpSocket.host ?? ""}:${p.tcpSocket.port} ${tail}`;
  return `grpc <pod>:${p.grpc?.port}  ${tail}`;
};

const state = (title: string, s: ContainerState): string => {
  if (s.running) return `    ${title}:\tRunning\n      Started:\t${date(s.running.startedAt)}\n`;
  if (s.terminated) {
    const t = s.terminated;
    return `    ${title}:\tTerminated\n${t.reason ? `      Reason:\t${t.reason}\n` : ""}${t.message ? `      Message:\t${t.message}\n` : ""}      Exit Code:\t${t.exitCode}\n      Started:\t${date(t.startedAt)}\n      Finished:\t${date(t.finishedAt)}\n`;
  }
  return `    ${title}:\tWaiting\n${s.waiting?.reason ? `      Reason:\t${s.waiting.reason}\n` : ""}`;
};

const env = (e: NonNullable<Container["env"]>[number], pod?: Pod) => {
  const { configMapKeyRef: c, secretKeyRef: s, fieldRef: f, resourceFieldRef: r } = e.valueFrom ?? {};
  if (c) return `<set to the key '${c.key}' of config map '${c.name}'>\tOptional: ${c.optional ?? false}`;
  if (s) return `<set to the key '${s.key}' in secret '${s.name}'>\tOptional: ${s.optional ?? false}`;
  if (f) return `${pod && f.fieldPath === "metadata.name" ? pod.metadata.name : pod && f.fieldPath === "metadata.namespace" ? pod.metadata.namespace : ""} (v1:${f.fieldPath})`;
  if (r) return `  (${r.resource})`;
  return (e.value ?? "").replace(/\n/g, "\n        ");
};

const containerText = (c: Container, indent: string, pod?: Pod, status?: ContainerStatus): string => {
  const ports = c.ports ?? [];
  const many = ports.length > 1 ? "s" : "";
  const words = (title: string, list: string[] | undefined) => (list?.length ? `    ${title}:\n${list.flatMap((w) => w.split("\n")).map((l) => `      ${l}\n`).join("")}` : "");
  const amounts = (title: string, list: Labels | undefined) => (list && Object.keys(list).length ? `    ${title}:\n${Object.keys(list).sort().map((k) => `      ${k}:\t${list[k]}\n`).join("")}` : "");
  const mounts = [...(c.volumeMounts ?? [])].sort((a, b) => (a.mountPath < b.mountPath ? -1 : 1));
  return [
    `  ${indent}${c.name}:\n`,
    status ? `    Container ID:\t${status.containerID ?? ""}\n` : "",
    `    Image:\t${c.image}\n`,
    status ? `    Image ID:\t${status.imageID}\n` : "",
    `    Port${many}:\t${ports.map((p) => `${p.containerPort}/${p.protocol ?? "TCP"}`).join(", ") || "<none>"}\n`,
    `    Host Port${many}:\t${ports.map((p) => `${p.hostPort ?? 0}/${p.protocol ?? "TCP"}`).join(", ") || "<none>"}\n`,
    words("Command", c.command),
    words("Args", c.args),
    status ? state("State", status.state) + (status.lastState.terminated ? state("Last State", status.lastState) : "") + `    Ready:\t${status.ready ? "True" : "False"}\n    Restart Count:\t${status.restartCount}\n` : "",
    amounts("Limits", c.resources?.limits),
    amounts("Requests", c.resources?.requests),
    c.livenessProbe ? `    Liveness:\t${probe(c.livenessProbe)}\n` : "",
    c.readinessProbe ? `    Readiness:\t${probe(c.readinessProbe)}\n` : "",
    c.startupProbe ? `    Startup:\t${probe(c.startupProbe)}\n` : "",
    c.envFrom?.length ? `    Environment Variables from:\n${c.envFrom.map((e) => `      ${(e.configMapRef ?? e.secretRef)!.name}\t${e.configMapRef ? "ConfigMap" : "Secret"}${e.prefix ? ` with prefix '${e.prefix}'` : ""}\tOptional: ${(e.configMapRef ?? e.secretRef)!.optional ?? false}\n`).join("")}` : "",
    c.env?.length ? `    Environment:\n${c.env.map((e) => `      ${e.name}:\t${env(e, pod)}\n`).join("")}` : `    Environment:\t<none>\n`,
    mounts.length ? `    Mounts:\n${mounts.map((m) => `      ${m.mountPath} from ${m.name} (${m.readOnly ? "ro" : "rw"}${m.subPath ? `,path="${m.subPath}"` : ""})\n`).join("")}` : `    Mounts:\t<none>\n`,
  ].join("");
};

const volumeText = (v: Volume, indent: string): string => {
  const lines = (type: string, ...rest: [string, unknown][]) => [["Type", type], ...rest].map(([k, x]) => `    ${k}:\t${x}\n`).join("");
  let body: string;
  if (v.configMap) body = lines("ConfigMap (a volume populated by a ConfigMap)", ["Name", v.configMap.name], ["Optional", v.configMap.optional ?? false]);
  else if (v.secret) body = lines("Secret (a volume populated by a Secret)", ["SecretName", v.secret.secretName], ["Optional", v.secret.optional ?? false]);
  else if (v.emptyDir) body = lines("EmptyDir (a temporary directory that shares a pod's lifetime)", ["Medium", v.emptyDir.medium ?? ""], ["SizeLimit", v.emptyDir.sizeLimit ?? "<unset>"]);
  else if (v.hostPath) body = lines("HostPath (bare host directory volume)", ["Path", v.hostPath.path], ["HostPathType", v.hostPath.type ?? ""]);
  else if (v.persistentVolumeClaim) body = lines("PersistentVolumeClaim (a reference to a PersistentVolumeClaim in the same namespace)", ["ClaimName", v.persistentVolumeClaim.claimName], ["ReadOnly", v.persistentVolumeClaim.readOnly ?? false]);
  else if (v.projected) {
    body = lines("Projected (a volume that contains injected data from multiple sources)", ...(v.projected.sources as Loose[]).flatMap((s): [string, unknown][] => (s.serviceAccountToken ? [["TokenExpirationSeconds", s.serviceAccountToken.expirationSeconds]] : s.configMap ? [["ConfigMapName", s.configMap.name], ["ConfigMapOptional", s.configMap.optional ?? "<nil>"]] : s.secret ? [["SecretName", s.secret.name], ["SecretOptionalName", s.secret.optional ?? "<nil>"]] : s.downwardAPI ? [["DownwardAPI", true]] : [])));
  } else if (v.downwardAPI) body = lines("DownwardAPI (a volume populated by information about the pod)") + `    Items:\n${(v.downwardAPI.items ?? []).map((i: Loose) => `      ${i.fieldRef?.fieldPath ?? i.resourceFieldRef?.resource} -> ${i.path}\n`).join("")}`;
  else body = lines("<unknown>");
  return `  ${indent}${v.name}:\n${body}`;
};

const tolerations = (list: Loose[] | undefined, title: string) =>
  multiline(title, (list ?? []).map((t) => `${t.key ?? ""}${t.effect ? `:${t.effect}` : ""}${t.operator === "Exists" ? " op=Exists" : ""}${t.value ? `=${t.value}` : ""}${t.tolerationSeconds !== undefined ? ` for ${t.tolerationSeconds}s` : ""}`.trim()).sort());

export const templateText = (t: PodTemplate): string =>
  `Pod Template:\n${labels("  Labels", t.metadata?.labels)}${Object.keys(t.metadata?.annotations ?? {}).length ? annotations(t.metadata!.annotations, "  Annotations") : ""}${t.spec.serviceAccountName ? `  Service Account:\t${t.spec.serviceAccountName}\n` : ""}` +
  (t.spec.initContainers?.length ? `  Init Containers:\n${t.spec.initContainers.map((c) => containerText(c, " ")).join("")}` : "") +
  `  Containers:\n${t.spec.containers.map((c) => containerText(c, " ")).join("")}` +
  (t.spec.volumes?.length ? `  Volumes:\n${t.spec.volumes.map((v) => volumeText(v, " ")).join("")}` : "  Volumes:\t<none>\n") +
  (t.spec.priorityClassName ? `  Priority Class Name:\t${t.spec.priorityClassName}\n` : "") +
  labels("  Node-Selectors", t.spec.nodeSelector) + tolerations(t.spec.tolerations, "  Tolerations");

const podText = (pod: Pod, ctx: Context): string => {
  const { spec, status, metadata } = pod;
  const owner = ownerOf(pod);
  const of = (list: ContainerStatus[] | undefined, c: Container) => list?.find((s) => s.name === c.name);
  const status_ = metadata.deletionTimestamp ? `Terminating (${ageOf(metadata.deletionTimestamp, ctx.now()) === "<invalid>" ? `lasts <invalid>` : `lasts ${ageOf(metadata.deletionTimestamp, ctx.now())}`})\nTermination Grace Period:\t${metadata.deletionGracePeriodSeconds}s` : status?.phase;
  return [
    head(pod),
    `Priority:\t${spec!.priority ?? 0}\n`,
    spec!.priorityClassName ? `Priority Class Name:\t${spec!.priorityClassName}\n` : "",
    `Service Account:\t${spec!.serviceAccountName}\n`,
    `Node:\t${spec!.nodeName ? `${spec!.nodeName}/${status?.hostIP ?? ""}` : "<none>"}\n`,
    status?.startTime ? `Start Time:\t${date(status.startTime)}\n` : "",
    labels("Labels", metadata.labels), annotations(metadata.annotations),
    `Status:\t${status_}\n`,
    status?.reason ? `Reason:\t${status.reason}\n` : "", status?.message ? `Message:\t${status.message}\n` : "",
    `IP:\t${status?.podIP ?? ""}\n`,
    status?.podIPs?.length ? `IPs:\n${status.podIPs.map((i) => `  IP:\t${i.ip}\n`).join("")}` : "IPs:\t<none>\n",
    owner ? `Controlled By:\t${owner.kind}/${owner.name}\n` : "",
    spec!.initContainers?.length ? `Init Containers:\n${spec!.initContainers.map((c) => containerText(c, "", pod, of(status?.initContainerStatuses, c))).join("")}` : "",
    `Containers:\n${spec!.containers.map((c) => containerText(c, "", pod, of(status?.containerStatuses, c))).join("")}`,
    status?.conditions?.length ? `Conditions:\n  Type\tStatus\n${status.conditions.map((c) => `  ${c.type} \t${c.status} \n`).join("")}` : "",
    spec!.volumes?.length ? `Volumes:\n${spec!.volumes.map((v) => volumeText(v, "")).join("")}` : "Volumes:\t<none>\n",
    `QoS Class:\t${status?.qosClass ?? "BestEffort"}\n`,
    labels("Node-Selectors", spec!.nodeSelector), tolerations(spec!.tolerations, "Tolerations"),
    eventsOf(ctx, pod),
  ].join("");
};

const conditions = (o: KObject) => (o.status?.conditions?.length ? `Conditions:\n  Type\tStatus\tReason\n  ----\t------\t------\n${o.status.conditions.map((c: Loose) => `  ${c.type} \t${c.status}\t${c.reason ?? ""}\n`).join("")}` : "");

const deploymentText = (d: Deployment, ctx: Context): string => {
  const { spec, status } = d;
  const all = replicaSetsOf(ctx.cluster, d);
  const now = newReplicaSet(all, d);
  const olds = all.filter((rs) => rs !== now);
  const created = (rs: ReplicaSet) => `${rs.metadata.name} (${rs.status?.replicas ?? 0}/${rs.spec!.replicas ?? 0} replicas created)`;
  const { type, rollingUpdate } = spec!.strategy ?? {};
  return [
    head(d), `CreationTimestamp:\t${date(d.metadata.creationTimestamp)}\n`, labels("Labels", d.metadata.labels), annotations(d.metadata.annotations),
    `Selector:\t${selectorText(spec!.selector)}\n`,
    `Replicas:\t${spec!.replicas} desired | ${status?.updatedReplicas ?? 0} updated | ${status?.replicas ?? 0} total | ${status?.availableReplicas ?? 0} available | ${status?.unavailableReplicas ?? 0} unavailable\n`,
    `StrategyType:\t${type}\nMinReadySeconds:\t${spec!.minReadySeconds ?? 0}\n`,
    rollingUpdate ? `RollingUpdateStrategy:\t${rollingUpdate.maxUnavailable} max unavailable, ${rollingUpdate.maxSurge} max surge\n` : "",
    templateText(spec!.template), conditions(d),
    `OldReplicaSets:\t${olds.map(created).join(", ") || "<none>"}\nNewReplicaSet:\t${now ? created(now) : "<none>"}\n`,
    eventsOf(ctx, d),
  ].join("");
};

const podCounts = (ctx: Context, owner: KObject) => {
  const pods = ctx.cluster.list<Pod>("Pod", owner.metadata.namespace).filter((p) => ownerOf(p)?.uid === owner.metadata.uid);
  const n = (phase: string) => pods.filter((p) => p.status?.phase === phase).length;
  return `${n("Running")} Running / ${n("Pending")} Waiting / ${n("Succeeded")} Succeeded / ${n("Failed")} Failed`;
};
const controlledBy = (o: KObject) => (ownerOf(o) ? `Controlled By:\t${ownerOf(o)!.kind}/${ownerOf(o)!.name}\n` : "");

// ---- Everything else ------------------------------------------------------------------------

const nodeText = (node: KObject, ctx: Context): string => {
  const pods = ctx.cluster.list<Pod>("Pod").filter((p) => p.spec!.nodeName === node.metadata.name && !["Succeeded", "Failed"].includes(p.status?.phase ?? "")).sort((a, b) => (`${a.metadata.namespace}/${a.metadata.name}` < `${b.metadata.namespace}/${b.metadata.name}` ? -1 : 1));
  const room: Labels = node.status.allocatable;
  const list = (title: string, map: Labels) => `${title}:\n${Object.keys(map).sort().map((k) => `  ${k}:\t${map[k]}\n`).join("")}`;
  const part = (value: number, r: string) => `${quantity(value, r)} (${Math.floor((value / amount(room[r])) * 100)}%)`;
  const total = (what: "requests" | "limits", r: string) => pods.reduce((n, p) => n + (requestsOf(p.spec!, what)[r] ?? 0), 0);
  const beat = date(new Date(Math.floor(ctx.now() / 60_000) * 60_000).toISOString());
  const taints: Loose[] = node.spec?.taints ?? [];
  const info = node.status.nodeInfo;
  return [
    head(node), `Roles:\t${rolesOf(node)}\n`, labels("Labels", node.metadata.labels), annotations(node.metadata.annotations),
    `CreationTimestamp:\t${date(node.metadata.creationTimestamp)}\n`,
    multiline("Taints", taints.map((t) => `${t.key}${t.value ? `=${t.value}` : ""}:${t.effect}`)),
    `Unschedulable:\t${node.spec?.unschedulable ?? false}\n`,
    `Lease:\n  HolderIdentity:\t${node.metadata.name}\n  AcquireTime:\t<unset>\n  RenewTime:\t${date(new Date(ctx.now()).toISOString())}\n`,
    `Conditions:\n  Type\tStatus\tLastHeartbeatTime\tLastTransitionTime\tReason\tMessage\n  ----\t------\t-----------------\t------------------\t------\t-------\n`,
    node.status.conditions.map((c: Loose) => `  ${c.type} \t${c.status} \t${beat} \t${date(c.lastTransitionTime)} \t${c.reason} \t${c.message}\n`).join(""),
    `Addresses:\n${node.status.addresses.map((a: Loose) => `  ${a.type}:\t${a.address}\n`).join("")}`,
    list("Capacity", node.status.capacity), list("Allocatable", room),
    `System Info:\n  Machine ID:\t${info.machineID}\n  System UUID:\t${info.systemUUID}\n  Boot ID:\t${info.bootID}\n  Kernel Version:\t${info.kernelVersion}\n  OS Image:\t${info.osImage}\n  Operating System:\t${info.operatingSystem}\n  Architecture:\t${info.architecture}\n  Container Runtime Version:\t${info.containerRuntimeVersion}\n  Kubelet Version:\t${info.kubeletVersion}\n  Kube-Proxy Version:\t${info.kubeProxyVersion}\n`,
    `PodCIDR:\t${node.spec?.podCIDR}\nPodCIDRs:\t${node.spec?.podCIDRs?.join(",")}\nProviderID:\t${node.spec?.providerID}\n`,
    `Non-terminated Pods:\t(${pods.length} in total)\n  Namespace\tName\t\tCPU Requests\tCPU Limits\tMemory Requests\tMemory Limits\tAge\n  ---------\t----\t\t------------\t----------\t---------------\t-------------\t---\n`,
    pods.map((p) => `  ${p.metadata.namespace}\t${p.metadata.name}\t\t${(["cpu", "memory"] as const).flatMap((r) => (["requests", "limits"] as const).map((w) => part(requestsOf(p.spec!, w)[r] ?? 0, r))).join("\t")}\t${ageOf(p.metadata.creationTimestamp, ctx.now())}\n`).join(""),
    `Allocated resources:\n  (Total limits may be over 100 percent, i.e., overcommitted.)\n  Resource\tRequests\tLimits\n  --------\t--------\t------\n`,
    ["cpu", "memory", "ephemeral-storage", "hugepages-2Mi"].map((r) => `  ${r}\t${r === "hugepages-2Mi" ? "0 (0%)\t0 (0%)" : `${part(total("requests", r), r)}\t${part(total("limits", r), r)}`}\n`).join(""),
    eventsOf(ctx, node),
  ].join("");
};

const serviceText = (s: KObject, ctx: Context): string => {
  const { spec } = s;
  const ends = ctx.cluster.find("Endpoints", s.metadata.namespace, s.metadata.name);
  return [
    meta(s), `Selector:\t${labelText(spec.selector)}\nType:\t${spec.type}\n`,
    spec.ipFamilyPolicy ? `IP Family Policy:\t${spec.ipFamilyPolicy}\n` : "", spec.ipFamilies ? `IP Families:\t${spec.ipFamilies.join(",")}\n` : "",
    `IP:\t${spec.clusterIP ?? ""}\nIPs:\t${spec.clusterIPs?.join(",") ?? "<none>"}\n`,
    spec.externalIPs?.length ? `External IPs:\t${spec.externalIPs.join(",")}\n` : "", spec.externalName ? `External Name:\t${spec.externalName}\n` : "",
    spec.type === "LoadBalancer" && externalIp(s) !== "<pending>" ? `LoadBalancer Ingress:\t${externalIp(s)}\n` : "",
    (spec.ports ?? []).map((p: Loose) => `Port:\t${p.name || "<unset>"}\t${p.port}/${p.protocol}\nTargetPort:\t${p.targetPort}/${p.protocol}\n${p.nodePort ? `NodePort:\t${p.name || "<unset>"}\t${p.nodePort}/${p.protocol}\n` : ""}Endpoints:\t${endpointText(ends, p.name ?? "")}\n`).join(""),
    `Session Affinity:\t${spec.sessionAffinity}\n`, spec.externalTrafficPolicy ? `External Traffic Policy:\t${spec.externalTrafficPolicy}\n` : "", spec.internalTrafficPolicy ? `Internal Traffic Policy:\t${spec.internalTrafficPolicy}\n` : "",
    eventsOf(ctx, s),
  ].join("");
};

const quotas = (ctx: Context, name: string) => {
  const list = ctx.cluster.list("ResourceQuota", name);
  if (!list.length) return "No resource quota.\n";
  return `Resource Quotas\n${list.map((q) => `  Name:\t${q.metadata.name}\n  Resource\tUsed\tHard\n  --------\t---\t---\n${Object.keys(q.spec.hard).sort().map((k) => `  ${k}\t${q.status?.used?.[k] ?? 0}\t${q.spec.hard[k]}\n`).join("")}`).join("")}`;
};
const limitRows = (l: KObject) => (l.spec.limits as Loose[]).flatMap((i) => [...new Set(["max", "min", "default", "defaultRequest"].flatMap((k) => Object.keys(i[k] ?? {})))].sort().map((r) => [i.type, r, i.min?.[r] ?? "-", i.max?.[r] ?? "-", i.defaultRequest?.[r] ?? "-", i.default?.[r] ?? "-", "-"].join("\t")));
const LIMIT_HEAD = "Type\tResource\tMin\tMax\tDefault Request\tDefault Limit\tMax Limit/Request Ratio\n";
const LIMIT_LINE = "----\t--------\t---\t---\t---------------\t-------------\t-----------------------\n";

const TEXTS: Record<string, (o: Loose, ctx: Context) => string> = {
  Pod: podText, Deployment: deploymentText, Node: nodeText, Service: serviceText,
  ReplicaSet: (o, ctx) => `${head(o)}Selector:\t${selectorText(o.spec.selector)}\n${labels("Labels", o.metadata.labels)}${annotations(o.metadata.annotations)}${controlledBy(o)}Replicas:\t${o.status?.replicas ?? 0} current / ${o.spec.replicas} desired\nPods Status:\t${podCounts(ctx, o)}\n${templateText(o.spec.template)}${eventsOf(ctx, o)}`,
  DaemonSet: (o, ctx) => `${head(o)}Selector:\t${selectorText(o.spec.selector)}\nNode-Selector:\t${labelText(o.spec.template.spec.nodeSelector)}\n${labels("Labels", o.metadata.labels)}${annotations(o.metadata.annotations)}Desired Number of Nodes Scheduled: ${o.status?.desiredNumberScheduled ?? 0}\nCurrent Number of Nodes Scheduled: ${o.status?.currentNumberScheduled ?? 0}\nNumber of Nodes Scheduled with Up-to-date Pods: ${o.status?.updatedNumberScheduled ?? 0}\nNumber of Nodes Scheduled with Available Pods: ${o.status?.numberAvailable ?? 0}\nNumber of Nodes Misscheduled: ${o.status?.numberMisscheduled ?? 0}\nPods Status:\t${podCounts(ctx, o)}\n${templateText(o.spec.template)}${eventsOf(ctx, o)}`,
  StatefulSet: (o, ctx) => `${head(o)}CreationTimestamp:\t${date(o.metadata.creationTimestamp)}\nSelector:\t${selectorText(o.spec.selector)}\n${labels("Labels", o.metadata.labels)}${annotations(o.metadata.annotations)}Replicas:\t${o.spec.replicas} desired | ${o.status?.replicas ?? 0} total\nUpdate Strategy:\t${o.spec.updateStrategy.type}\n${o.spec.updateStrategy.rollingUpdate ? `  Partition:\t${o.spec.updateStrategy.rollingUpdate.partition}\n` : ""}Pods Status:\t${podCounts(ctx, o)}\n${templateText(o.spec.template)}${o.spec.volumeClaimTemplates?.length ? `Volume Claims:\n${o.spec.volumeClaimTemplates.map((c: Loose) => `  Name:\t${c.metadata.name}\n  StorageClass:\t${c.spec.storageClassName ?? ""}\n${labels("  Labels", c.metadata.labels)}${annotations(c.metadata.annotations, "  Annotations")}  Capacity:\t${c.spec.resources?.requests?.storage}\n  Access Modes:\t[${c.spec.accessModes?.join(" ")}]\n`).join("")}` : "Volume Claims:\t<none>\n"}${eventsOf(ctx, o)}`,
  Job: (o, ctx) => `${head(o)}Selector:\t${selectorText(o.spec.selector)}\n${labels("Labels", o.metadata.labels)}${annotations(o.metadata.annotations)}${controlledBy(o)}Parallelism:\t${o.spec.parallelism}\nCompletions:\t${o.spec.completions ?? "<unset>"}\nCompletion Mode:\t${o.spec.completionMode}\nSuspend:\t${o.spec.suspend}\nBackoff Limit:\t${o.spec.backoffLimit}\n${o.status?.startTime ? `Start Time:\t${date(o.status.startTime)}\n` : ""}${o.status?.completionTime ? `Completed At:\t${date(o.status.completionTime)}\nDuration:\t${jobTime(o, ctx.now())}\n` : ""}${o.spec.activeDeadlineSeconds ? `Active Deadline Seconds:\t${o.spec.activeDeadlineSeconds}s\n` : ""}Pods Statuses:\t${o.status?.active ?? 0} Active (${o.status?.ready ?? 0} Ready) / ${o.status?.succeeded ?? 0} Succeeded / ${o.status?.failed ?? 0} Failed\n${templateText(o.spec.template)}${eventsOf(ctx, o)}`,
  CronJob: (o, ctx) => `${meta(o)}Schedule:\t${o.spec.schedule}\nConcurrency Policy:\t${o.spec.concurrencyPolicy}\nSuspend:\t${o.spec.suspend ? "True" : "False"}\nSuccessful Job History Limit:\t${o.spec.successfulJobsHistoryLimit}\nFailed Job History Limit:\t${o.spec.failedJobsHistoryLimit}\nStarting Deadline Seconds:\t${o.spec.startingDeadlineSeconds !== undefined ? `${o.spec.startingDeadlineSeconds}s` : "<unset>"}\nSelector:\t<unset>\nParallelism:\t${o.spec.jobTemplate.spec.parallelism ?? "<unset>"}\nCompletions:\t${o.spec.jobTemplate.spec.completions ?? "<unset>"}\n${templateText(o.spec.jobTemplate.spec.template)}Last Schedule Time:\t${date(o.status?.lastScheduleTime)}\nActive Jobs:\t${(o.status?.active ?? []).map((a: Loose) => a.name).join(", ") || "<none>"}\n${eventsOf(ctx, o)}`,
  ConfigMap: (o, ctx) => `${meta(o)}\nData\n====\n${Object.keys(o.data ?? {}).sort().map((k) => `${k}:\n----\n${o.data[k]}\n\n`).join("")}\nBinaryData\n====\n${Object.keys(o.binaryData ?? {}).sort().map((k) => `${k}: ${(decode64(o.binaryData[k]) ?? "").length} bytes\n`).join("")}\n${eventsOf(ctx, o)}`,
  Secret: (o) => `${meta(o)}\nType:\t${o.type}\n\nData\n====\n${Object.keys(o.data ?? {}).sort().map((k) => `${k}:\t${new TextEncoder().encode(decode64(o.data[k]) ?? "").length} bytes\n`).join("")}`,
  Namespace: (o, ctx) => `${head(o)}${labels("Labels", o.metadata.labels)}${annotations(o.metadata.annotations)}Status:\t${o.status?.phase}\n\n${quotas(ctx, o.metadata.name)}\n${((list) => (list.length ? `Resource Limits\n ${LIMIT_HEAD} ${LIMIT_LINE}${list.flatMap(limitRows).map((r) => ` ${r}\n`).join("")}` : "No LimitRange resource.\n"))(ctx.cluster.list("LimitRange", o.metadata.name))}`,
  ServiceAccount: (o, ctx) => `${meta(o)}Image pull secrets:\t<none>\nMountable secrets:\t<none>\nTokens:\t<none>\n${eventsOf(ctx, o)}`,
  Endpoints: (o, ctx) => `${meta(o)}Subsets:\n${((o.subsets ?? []) as Loose[]).map((s) => `  Addresses:\t${(s.addresses ?? []).map((a: Loose) => a.ip).join(",") || "<none>"}\n  NotReadyAddresses:\t${(s.notReadyAddresses ?? []).map((a: Loose) => a.ip).join(",") || "<none>"}\n  Ports:\n    Name\tPort\tProtocol\n    ----\t----\t--------\n${(s.ports ?? []).map((p: Loose) => `    ${p.name || "<unset>"}\t${p.port}\t${p.protocol}\n`).join("")}\n`).join("")}${eventsOf(ctx, o)}`,
  ResourceQuota: (o) => `Name:\t${o.metadata.name}\nNamespace:\t${o.metadata.namespace}\nResource\tUsed\tHard\n--------\t----\t----\n${Object.keys(o.spec.hard ?? {}).sort().map((k) => `${k}\t${o.status?.used?.[k] ?? 0}\t${o.spec.hard[k]}\n`).join("")}`,
  LimitRange: (o) => `Name:\t${o.metadata.name}\nNamespace:\t${o.metadata.namespace}\n${LIMIT_HEAD}${LIMIT_LINE}${limitRows(o).map((r) => `${r}\n`).join("")}`,
  PersistentVolumeClaim: (o, ctx) => {
    const users = ctx.cluster.list<Pod>("Pod", o.metadata.namespace).filter((p) => p.spec!.volumes?.some((v) => v.persistentVolumeClaim?.claimName === o.metadata.name)).map((p) => p.metadata.name);
    return `${head(o)}StorageClass:\t${o.spec.storageClassName ?? ""}\nStatus:\t${o.metadata.deletionTimestamp ? `Terminating (lasts ${ageOf(o.metadata.deletionTimestamp, ctx.now())})` : o.status?.phase}\nVolume:\t${o.spec.volumeName ?? ""}\n${labels("Labels", o.metadata.labels)}${annotations(o.metadata.annotations)}Finalizers:\t[${(o.metadata.finalizers ?? []).join(" ")}]\nCapacity:\t${o.status?.capacity?.storage ?? ""}\nAccess Modes:\t${modesText(o.status?.accessModes)}\nVolumeMode:\t${o.spec.volumeMode}\n${multiline("Used By", users)}${eventsOf(ctx, o)}`;
  },
  PersistentVolume: (o, ctx) => `${meta(o)}Finalizers:\t[${(o.metadata.finalizers ?? []).join(" ")}]\nStorageClass:\t${o.spec.storageClassName ?? ""}\nStatus:\t${o.status?.phase}\nClaim:\t${o.spec.claimRef ? `${o.spec.claimRef.namespace}/${o.spec.claimRef.name}` : ""}\nReclaim Policy:\t${o.spec.persistentVolumeReclaimPolicy}\nAccess Modes:\t${modesText(o.spec.accessModes)}\nVolumeMode:\t${o.spec.volumeMode}\nCapacity:\t${o.spec.capacity.storage}\n${o.spec.nodeAffinity ? `Node Affinity:\n  Required Terms:\n    Term 0:\t${o.spec.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions.map((e: Loose) => `${e.key} in [${e.values.join(", ")}]`).join("\n\t")}\n` : "Node Affinity:\t<none>\n"}Message:\t\nSource:\n    Type:\tHostPath (bare host directory volume)\n    Path:\t${o.spec.hostPath?.path ?? o.spec.local?.path ?? ""}\n    HostPathType:\t${o.spec.hostPath?.type ?? ""}\n${eventsOf(ctx, o)}`,
  StorageClass: (o, ctx) => `Name:\t${o.metadata.name}\nIsDefaultClass:\t${o.metadata.annotations?.["storageclass.kubernetes.io/is-default-class"] === "true" ? "Yes" : "No"}\n${annotations(o.metadata.annotations)}Provisioner:\t${o.provisioner}\nParameters:\t${labelText(o.parameters)}\nAllowVolumeExpansion:\t${o.allowVolumeExpansion ?? "<unset>"}\nMountOptions:\t<none>\nReclaimPolicy:\t${o.reclaimPolicy}\nVolumeBindingMode:\t${o.volumeBindingMode}\n${eventsOf(ctx, o)}`,
  Ingress: (o, ctx) => {
    const back = (b: Loose) => `${b.service.name}:${b.service.port.number ?? b.service.port.name} (${ctx.cluster.find("Service", o.metadata.namespace, b.service.name) ? endpointText(ctx.cluster.find("Endpoints", o.metadata.namespace, b.service.name)) : `<error: services "${b.service.name}" not found>`})`;
    return `Name:\t${o.metadata.name}\n${labels("Labels", o.metadata.labels)}Namespace:\t${o.metadata.namespace}\nAddress:\t${(o.status?.loadBalancer?.ingress ?? []).map((i: Loose) => i.ip ?? i.hostname).join(",")}\nIngress Class:\t${o.spec.ingressClassName ?? "<none>"}\nDefault backend:\t${o.spec.defaultBackend ? back(o.spec.defaultBackend) : "<default>"}\n${o.spec.tls?.length ? `TLS:\n${o.spec.tls.map((t: Loose) => `  ${t.secretName ?? "SNI routes"} terminates ${(t.hosts ?? []).join(",")}\n`).join("")}` : ""}Rules:\n  Host\tPath\tBackends\n  ----\t----\t--------\n${(o.spec.rules ?? []).map((r: Loose) => `  ${r.host ?? "*"}\t\n${(r.http?.paths ?? []).map((p: Loose) => `  \t${p.path}\t${back(p.backend)}\n`).join("")}`).join("")}${annotations(o.metadata.annotations)}${eventsOf(ctx, o)}`;
  },
  HorizontalPodAutoscaler: (o, ctx) => `${meta(o)}CreationTimestamp:\t${date(o.metadata.creationTimestamp)}\nReference:\t${o.spec.scaleTargetRef.kind}/${o.spec.scaleTargetRef.name}\nMetrics:\t( current / target )\n  ${targetsOf(o).replace(": ", "\t").replace("cpu", "resource cpu on pods  (as a percentage of request):")}\nMin replicas:\t${o.spec.minReplicas}\nMax replicas:\t${o.spec.maxReplicas}\nDeployment pods:\t${o.status?.currentReplicas ?? 0} current / ${o.status?.desiredReplicas ?? 0} desired\n${o.status?.conditions?.length ? `Conditions:\n  Type\tStatus\tReason\tMessage\n  ----\t------\t------\t-------\n${o.status.conditions.map((c: Loose) => `  ${c.type}\t${c.status}\t${c.reason}\t${c.message}\n`).join("")}` : ""}${eventsOf(ctx, o)}`,
};

/** These do not say in which namespace they are. */
const plainMeta = (o: KObject) => `Name:\t${o.metadata.name}\n${labels("Labels", o.metadata.labels)}${annotations(o.metadata.annotations)}`;
const roleText = (o: KObject) => `${plainMeta(o)}PolicyRule:\n  ${RULE_HEADER.join("\t")}\n  ${RULE_HEADER.map((h) => "-".repeat(h.length)).join("\t")}\n${ruleRows(o.rules ?? []).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((r) => `  ${r.join("\t")}\n`).join("")}`;
const bindingText = (o: KObject) => `${plainMeta(o)}Role:\n  Kind:\t${o.roleRef.kind}\n  Name:\t${o.roleRef.name}\nSubjects:\n  Kind\tName\tNamespace\n  ----\t----\t---------\n${((o.subjects ?? []) as Loose[]).map((s) => `  ${s.kind}\t${s.name}\t${s.namespace ?? ""}\n`).join("")}`;
Object.assign(TEXTS, {
  Role: roleText, ClusterRole: roleText, RoleBinding: bindingText, ClusterRoleBinding: bindingText,
  PodDisruptionBudget: (o: KObject, ctx: Context) => `${head(o)}${o.spec.minAvailable !== undefined ? `Min available:\t${o.spec.minAvailable}` : `Max unavailable:\t${o.spec.maxUnavailable}`}\nSelector:\t${selectorText(o.spec.selector)}\nStatus:\n    Allowed disruptions:\t${o.status?.disruptionsAllowed ?? 0}\n    Current:\t${o.status?.currentHealthy ?? 0}\n    Desired:\t${o.status?.desiredHealthy ?? 0}\n    Total:\t${o.status?.expectedPods ?? 0}\n${eventsOf(ctx, o)}`,
});

/** Any other kind: its fields, with their names in words. */
const plainText = (o: KObject, ctx: Context) => {
  const { apiVersion, kind, metadata, ...rest } = o;
  return `${meta(o)}API Version:\t${apiVersion}\nKind:\t${kind}\nMetadata:\n  Creation Timestamp:\t${metadata.creationTimestamp}\n${yamlOf(rest).replace(/^(\s*)([\w-]+):/gm, (_, space, key: string) => `${space}${key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase())}:`)}${eventsOf(ctx, o)}`;
};

export const describeObject = (ctx: Context, o: KObject) => align(Object.hasOwn(TEXTS, o.kind) ? TEXTS[o.kind](o, ctx) : plainText(o, ctx), DESCRIBE);

export function* describe(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  if (flags.args.length === 0 && !flags.isSet("filename")) return void fail(`You must specify the type of resource to describe. Use "kubectl api-resources" for a complete list of supported resources.`);
  const objects = flags.isSet("filename") ? readFiles(ctx, "describe").map(({ object: o }) => ctx.cluster.get(o.kind, o.metadata.namespace, o.metadata.name)) : findObjects(ctx, flags.args, { prefix: true }).objects;
  if (objects.length === 0 && !ctx.failed) return ctx.warn(flags.has("all-namespaces") ? "No resources found" : `No resources found in ${ctx.namespace} namespace.`);
  ctx.raw(objects.map((o) => describeObject(ctx, o)).join("\n\n"));
}
