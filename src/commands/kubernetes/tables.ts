/** The tables of `kubectl get`: which columns each kind has. */
import type { Cluster } from "@/lib/k8s/Cluster";
import { resourceOf, shownKind } from "@/lib/k8s/resources";
import type { Container, ContainerStatus, KObject, Loose, Pod, PodSpec } from "@/lib/k8s/types";
import { duration, labelText, ownerOf, selectorText } from "@/lib/k8s/util";

export interface Column {
  header: string;
  /** Only with -o wide. */
  wide?: boolean;
}
type Row = (o: Loose, now: number, cluster: Cluster) => (string | number)[];
interface Table {
  header: string;
  wide: string;
  row: Row;
}

export const ageOf = (time: string | undefined, now: number) => (time ? duration(now - Date.parse(time)) : "<unknown>");
const age = (o: KObject, now: number) => ageOf(o.metadata.creationTimestamp, now);

const signalOrCode = (code: number, signal?: number) => (signal ? `Signal:${signal}` : `ExitCode:${code}`);

/** The STATUS of a pod, which is not its phase but the most telling thing of its containers. */
export const podStatus = (pod: Pod): { status: string; ready: number; total: number; restarts: number; last?: string } => {
  const { status = { phase: "Unknown" } as Loose, spec, metadata } = pod;
  const { initContainers = [], containers } = spec!;
  const inits: ContainerStatus[] = status.initContainerStatuses ?? [];
  const mains: ContainerStatus[] = status.containerStatuses ?? [];
  const sidecar = (name: string) => initContainers.find((c) => c.name === name)?.restartPolicy === "Always";
  let text: string = status.reason ?? status.phase;
  let restarts = 0;
  let ready = 0;
  let last: string | undefined;
  const note = (s: ContainerStatus) => {
    restarts += s.restartCount;
    const at = s.lastState.terminated?.finishedAt;
    if (at && (!last || at > last)) last = at;
  };
  let initializing = false;
  for (const [i, s] of inits.entries()) {
    if (sidecar(s.name)) {
      note(s);
      if (s.ready) ready++;
      if (s.started) continue;
    } else if (!initializing) note(s);
    if (s.state.terminated?.exitCode === 0 || initializing) continue;
    const { terminated, waiting } = s.state;
    if (terminated) text = `Init:${terminated.reason || signalOrCode(terminated.exitCode)}`;
    else if (waiting?.reason && waiting.reason !== "PodInitializing") text = `Init:${waiting.reason}`;
    else text = `Init:${i}/${initContainers.length}`;
    initializing = true;
  }
  if (!initializing) {
    restarts = inits.filter((s) => sidecar(s.name)).reduce((n, s) => n + s.restartCount, 0);
    let running = false;
    for (const s of [...mains].reverse()) {
      note(s);
      const { waiting, terminated } = s.state;
      if (waiting?.reason) text = waiting.reason;
      else if (terminated) text = terminated.reason || signalOrCode(terminated.exitCode);
      else if (s.ready && s.state.running) {
        running = true;
        ready++;
      }
    }
    // One that finished does not hide the ones that still run.
    if (text === "Completed" && running) text = status.conditions?.some((c: Loose) => c.type === "Ready" && c.status === "True") ? "Running" : "NotReady";
  }
  if (metadata.deletionTimestamp) text = "Terminating";
  return { status: text, ready, total: containers.length + initContainers.filter((c) => c.restartPolicy === "Always").length, restarts, last };
};

const names = (list: Container[] | undefined) => (list ?? []).map((c) => c.name).join(",");
const images = (list: Container[] | undefined) => (list ?? []).map((c) => c.image).join(",");
const template = (spec: { template?: { spec?: PodSpec } }) => [names(spec.template?.spec?.containers), images(spec.template?.spec?.containers)];
const conditionOf = (o: KObject, type: string) => (o.status?.conditions as Loose[] | undefined)?.find((c) => c.type === type);

export const servicePorts = (ports: Loose[] | undefined) => (ports ?? []).map((p) => (p.nodePort ? `${p.port}:${p.nodePort}/${p.protocol}` : `${p.port}/${p.protocol}`)).join(",") || "<none>";
export const externalIp = (s: KObject): string => {
  if (s.spec.type === "ExternalName") return s.spec.externalName;
  const own = (s.spec.externalIPs ?? []).join(",");
  if (s.spec.type !== "LoadBalancer") return own || "<none>";
  return (s.status?.loadBalancer?.ingress ?? []).map((i: Loose) => i.ip ?? i.hostname).join(",") || own || "<pending>";
};

/** "10.244.0.5:80,10.244.0.6:80 + 2 more..." */
export const endpointText = (o: KObject | undefined, name?: string, max = 3): string => {
  const all = ((o?.subsets ?? []) as Loose[]).flatMap((s) => (s.addresses ?? []).flatMap((a: Loose) => (s.ports?.length ? s.ports.filter((p: Loose) => name === undefined || (p.name ?? "") === name).map((p: Loose) => `${a.ip}:${p.port}`) : [a.ip])));
  return all.length === 0 ? "<none>" : all.length > max ? `${all.slice(0, max).join(",")} + ${all.length - max} more...` : all.join(",");
};

const MODES: Record<string, string> = { ReadWriteOnce: "RWO", ReadOnlyMany: "ROX", ReadWriteMany: "RWX", ReadWriteOncePod: "RWOP" };
export const modesText = (modes: string[] | undefined) => (modes ?? []).map((m) => MODES[m] ?? m).join(",");

export const rolesOf = (node: KObject) => Object.keys(node.metadata.labels ?? {}).filter((l) => l.startsWith("node-role.kubernetes.io/")).map((l) => l.slice(24)).sort().join(",") || "<none>";
export const nodeStatus = (node: KObject) => (conditionOf(node, "Ready")?.status === "True" ? "Ready" : "NotReady") + (node.spec?.unschedulable ? ",SchedulingDisabled" : "");

export const eventObject = (e: KObject) => `${e.involvedObject.kind.toLowerCase()}/${e.involvedObject.name}`;
export const lastSeen = (e: KObject, now: number) => (e.count > 1 ? `${ageOf(e.lastTimestamp, now)} (x${e.count} over ${ageOf(e.firstTimestamp, now)})` : ageOf(e.lastTimestamp, now));

const quotaText = (o: KObject, limits: boolean) =>
  Object.keys(o.spec.hard ?? {}).filter((k) => k.startsWith("limits.") === limits).sort().map((k) => `${k}: ${o.status?.used?.[k] ?? 0}/${o.spec.hard[k]}`).join(", ");

export const targetsOf = (o: KObject): string =>
  (o.spec.metrics ?? []).map((m: Loose) => {
    const now = o.status?.currentMetrics?.find((c: Loose) => c.resource?.name === m.resource?.name)?.resource.current;
    const { target, name } = m.resource ?? { target: {}, name: m.type };
    return target.averageUtilization !== undefined ? `${name}: ${now?.averageUtilization ?? "<unknown>"}${now ? "%" : ""}/${target.averageUtilization}%` : `${name}: ${now?.averageValue ?? "<unknown>"}/${target.averageValue}`;
  }).join(", ");

export const jobTime = (o: KObject, now: number) => (!o.status?.startTime ? "" : duration((o.status.completionTime ? Date.parse(o.status.completionTime) : now) - Date.parse(o.status.startTime)));
export const jobStatus = (o: KObject) => (conditionOf(o, "Complete")?.status === "True" ? "Complete" : conditionOf(o, "Failed")?.status === "True" ? "Failed" : o.metadata.deletionTimestamp ? "Terminating" : conditionOf(o, "Suspended")?.status === "True" ? "Suspended" : conditionOf(o, "SuccessCriteriaMet")?.status === "True" ? "SuccessCriteriaMet" : conditionOf(o, "FailureTarget")?.status === "True" ? "FailureTarget" : "Running");

const subjects = (o: KObject, kind: string) => ((o.subjects ?? []) as Loose[]).filter((s) => s.kind === kind).map((s) => (kind === "ServiceAccount" ? `${s.namespace}/${s.name}` : s.name)).join(", ");
const BINDING: Table = { header: "NAME,ROLE,AGE", wide: "USERS,GROUPS,SERVICEACCOUNTS", row: (o, now) => [o.metadata.name, `${o.roleRef.kind}/${o.roleRef.name}`, age(o, now), subjects(o, "User"), subjects(o, "Group"), subjects(o, "ServiceAccount")] };

const TABLES: Record<string, Table> = {
  Pod: {
    header: "NAME,READY,STATUS,RESTARTS,AGE", wide: "IP,NODE,NOMINATED NODE,READINESS GATES",
    row: (o, now) => {
      const { status, ready, total, restarts, last } = podStatus(o);
      return [o.metadata.name, `${ready}/${total}`, status, restarts > 0 && last ? `${restarts} (${ageOf(last, now)} ago)` : restarts, age(o, now), o.status?.podIP ?? "<none>", o.spec.nodeName ?? "<none>", "<none>", "<none>"];
    },
  },
  Deployment: {
    header: "NAME,READY,UP-TO-DATE,AVAILABLE,AGE", wide: "CONTAINERS,IMAGES,SELECTOR",
    row: (o, now) => [o.metadata.name, `${o.status?.readyReplicas ?? 0}/${o.spec.replicas}`, o.status?.updatedReplicas ?? 0, o.status?.availableReplicas ?? 0, age(o, now), ...template(o.spec), selectorText(o.spec.selector)],
  },
  ReplicaSet: {
    header: "NAME,DESIRED,CURRENT,READY,AGE", wide: "CONTAINERS,IMAGES,SELECTOR",
    row: (o, now) => [o.metadata.name, o.spec.replicas, o.status?.replicas ?? 0, o.status?.readyReplicas ?? 0, age(o, now), ...template(o.spec), selectorText(o.spec.selector)],
  },
  DaemonSet: {
    header: "NAME,DESIRED,CURRENT,READY,UP-TO-DATE,AVAILABLE,NODE SELECTOR,AGE", wide: "CONTAINERS,IMAGES,SELECTOR",
    row: (o, now) => [o.metadata.name, o.status?.desiredNumberScheduled ?? 0, o.status?.currentNumberScheduled ?? 0, o.status?.numberReady ?? 0, o.status?.updatedNumberScheduled ?? 0, o.status?.numberAvailable ?? 0, labelText(o.spec.template.spec.nodeSelector), age(o, now), ...template(o.spec), selectorText(o.spec.selector)],
  },
  StatefulSet: {
    header: "NAME,READY,AGE", wide: "CONTAINERS,IMAGES",
    row: (o, now) => [o.metadata.name, `${o.status?.readyReplicas ?? 0}/${o.spec.replicas}`, age(o, now), ...template(o.spec)],
  },
  Job: {
    header: "NAME,STATUS,COMPLETIONS,DURATION,AGE", wide: "CONTAINERS,IMAGES,SELECTOR",
    row: (o, now) => [o.metadata.name, jobStatus(o), o.spec.completions !== undefined ? `${o.status?.succeeded ?? 0}/${o.spec.completions}` : `${o.status?.succeeded ?? 0}/1 of ${o.spec.parallelism}`, jobTime(o, now), age(o, now), ...template(o.spec), selectorText(o.spec.selector)],
  },
  CronJob: {
    header: "NAME,SCHEDULE,TIMEZONE,SUSPEND,ACTIVE,LAST SCHEDULE,AGE", wide: "CONTAINERS,IMAGES,SELECTOR",
    row: (o, now) => [o.metadata.name, o.spec.schedule, o.spec.timeZone ?? "<none>", o.spec.suspend ? "True" : "False", (o.status?.active ?? []).length, o.status?.lastScheduleTime ? ageOf(o.status.lastScheduleTime, now) : "<none>", age(o, now), ...template(o.spec.jobTemplate.spec), "<none>"],
  },
  Service: {
    header: "NAME,TYPE,CLUSTER-IP,EXTERNAL-IP,PORT(S),AGE", wide: "SELECTOR",
    row: (o, now) => [o.metadata.name, o.spec.type, o.spec.clusterIP ?? "<none>", externalIp(o), servicePorts(o.spec.ports), age(o, now), labelText(o.spec.selector)],
  },
  Endpoints: { header: "NAME,ENDPOINTS,AGE", wide: "", row: (o, now) => [o.metadata.name, endpointText(o), age(o, now)] },
  EndpointSlice: {
    header: "NAME,ADDRESSTYPE,PORTS,ENDPOINTS,AGE", wide: "",
    row: (o, now) => [o.metadata.name, o.addressType, o.ports.map((p: Loose) => p.port).join(",") || "<unset>", ((all: string[]) => (all.length > 3 ? `${all.slice(0, 3).join(",")} + ${all.length - 3} more...` : all.join(",") || "<unset>"))(o.endpoints.flatMap((e: Loose) => e.addresses)), age(o, now)],
  },
  Node: {
    header: "NAME,STATUS,ROLES,AGE,VERSION", wide: "INTERNAL-IP,EXTERNAL-IP,OS-IMAGE,KERNEL-VERSION,CONTAINER-RUNTIME",
    row: (o, now) => [o.metadata.name, nodeStatus(o), rolesOf(o), age(o, now), o.status.nodeInfo.kubeletVersion, o.status.addresses.find((a: Loose) => a.type === "InternalIP")?.address ?? "<none>", "<none>", o.status.nodeInfo.osImage, o.status.nodeInfo.kernelVersion, o.status.nodeInfo.containerRuntimeVersion],
  },
  Namespace: { header: "NAME,STATUS,AGE", wide: "", row: (o, now) => [o.metadata.name, o.status?.phase ?? "Active", age(o, now)] },
  ConfigMap: { header: "NAME,DATA,AGE", wide: "", row: (o, now) => [o.metadata.name, Object.keys(o.data ?? {}).length + Object.keys(o.binaryData ?? {}).length, age(o, now)] },
  Secret: { header: "NAME,TYPE,DATA,AGE", wide: "", row: (o, now) => [o.metadata.name, o.type, Object.keys(o.data ?? {}).length, age(o, now)] },
  ServiceAccount: { header: "NAME,SECRETS,AGE", wide: "", row: (o, now) => [o.metadata.name, (o.secrets ?? []).length, age(o, now)] },
  Event: {
    header: "LAST SEEN,TYPE,REASON,OBJECT,MESSAGE", wide: "",
    row: (o, now) => [ageOf(o.lastTimestamp, now), o.type, o.reason, eventObject(o), o.message.trim()],
  },
  Ingress: {
    header: "NAME,CLASS,HOSTS,ADDRESS,PORTS,AGE", wide: "",
    row: (o, now) => [o.metadata.name, o.spec.ingressClassName ?? "<none>", [...new Set((o.spec.rules ?? []).map((r: Loose) => r.host ?? "*"))].join(",") || "*", (o.status?.loadBalancer?.ingress ?? []).map((i: Loose) => i.ip ?? i.hostname).join(","), o.spec.tls?.length ? "80, 443" : "80", age(o, now)],
  },
  RoleBinding: BINDING,
  ClusterRoleBinding: BINDING,
  PodDisruptionBudget: { header: "NAME,MIN AVAILABLE,MAX UNAVAILABLE,ALLOWED DISRUPTIONS,AGE", wide: "", row: (o, now) => [o.metadata.name, o.spec.minAvailable ?? "N/A", o.spec.maxUnavailable ?? "N/A", o.status?.disruptionsAllowed ?? 0, age(o, now)] },
  IngressClass: { header: "NAME,CONTROLLER,PARAMETERS,AGE", wide: "", row: (o, now) => [o.metadata.name, o.spec?.controller ?? "", o.spec?.parameters ? `${o.spec.parameters.kind}/${o.spec.parameters.name}` : "<none>", age(o, now)] },
  PersistentVolumeClaim: {
    header: "NAME,STATUS,VOLUME,CAPACITY,ACCESS MODES,STORAGECLASS,VOLUMEATTRIBUTESCLASS,AGE", wide: "VOLUMEMODE",
    row: (o, now) => [o.metadata.name, o.metadata.deletionTimestamp ? "Terminating" : o.status?.phase, o.spec.volumeName ?? "", o.status?.capacity?.storage ?? "", modesText(o.status?.accessModes), o.spec.storageClassName ?? "", "<unset>", age(o, now), o.spec.volumeMode],
  },
  PersistentVolume: {
    header: "NAME,CAPACITY,ACCESS MODES,RECLAIM POLICY,STATUS,CLAIM,STORAGECLASS,VOLUMEATTRIBUTESCLASS,REASON,AGE", wide: "VOLUMEMODE",
    row: (o, now) => [o.metadata.name, o.spec.capacity?.storage ?? "", modesText(o.spec.accessModes), o.spec.persistentVolumeReclaimPolicy, o.metadata.deletionTimestamp ? "Terminating" : o.status?.phase, o.spec.claimRef ? `${o.spec.claimRef.namespace}/${o.spec.claimRef.name}` : "", o.spec.storageClassName ?? "", "<unset>", o.status?.reason ?? "", age(o, now), o.spec.volumeMode],
  },
  StorageClass: {
    header: "NAME,PROVISIONER,RECLAIMPOLICY,VOLUMEBINDINGMODE,ALLOWVOLUMEEXPANSION,AGE", wide: "",
    row: (o, now) => [`${o.metadata.name}${o.metadata.annotations?.["storageclass.kubernetes.io/is-default-class"] === "true" ? " (default)" : ""}`, o.provisioner, o.reclaimPolicy, o.volumeBindingMode, String(o.allowVolumeExpansion ?? false), age(o, now)],
  },
  HorizontalPodAutoscaler: {
    header: "NAME,REFERENCE,TARGETS,MINPODS,MAXPODS,REPLICAS,AGE", wide: "",
    row: (o, now) => [o.metadata.name, `${o.spec.scaleTargetRef.kind}/${o.spec.scaleTargetRef.name}`, targetsOf(o), o.spec.minReplicas, o.spec.maxReplicas, o.status?.currentReplicas ?? 0, age(o, now)],
  },
  PriorityClass: { header: "NAME,VALUE,GLOBAL-DEFAULT,AGE", wide: "", row: (o, now) => [o.metadata.name, o.value, String(o.globalDefault ?? false), age(o, now)] },
  ControllerRevision: { header: "NAME,CONTROLLER,REVISION,AGE", wide: "", row: (o, now) => [o.metadata.name, ((r) => (r ? `${r.kind === "DaemonSet" || r.kind === "StatefulSet" ? `${r.kind.toLowerCase()}.apps` : r.kind}/${r.name}` : "<none>"))(ownerOf(o)), o.revision, age(o, now)] },
  ResourceQuota: { header: "NAME,AGE,REQUEST,LIMIT", wide: "", row: (o, now) => [o.metadata.name, age(o, now), quotaText(o, false), quotaText(o, true)] },
};
/** Kinds nobody described: like custom resources, a name and an age. */
const PLAIN: Table = { header: "NAME,AGE", wide: "", row: (o, now) => [o.metadata.name, age(o, now)] };
const DATED: Table = { header: "NAME,CREATED AT", wide: "", row: (o) => [o.metadata.name, o.metadata.creationTimestamp ?? ""] };

const tableFor = (kind: string) => (Object.hasOwn(TABLES, kind) ? TABLES[kind] : ["LimitRange", "Role", "ClusterRole"].includes(kind) ? DATED : PLAIN);

export interface TableOptions {
  wide?: boolean;
  /** A column with the namespace first. */
  namespaces?: boolean;
  /** "pod/web" and not "web". */
  kinds?: boolean;
  labels?: boolean;
  /** -L */
  columns?: string[];
}

export const headerFor = (kind: string, o: TableOptions): string[] => {
  const t = tableFor(kind);
  return [...(o.namespaces ? ["NAMESPACE"] : []), ...t.header.split(","), ...(o.wide && t.wide ? t.wide.split(",") : []), ...(o.columns ?? []).map((c) => c.split("/").pop()!.toUpperCase()), ...(o.labels ? ["LABELS"] : [])];
};

export const rowFor = (object: KObject, o: TableOptions, now: number, cluster: Cluster): string[] => {
  const t = tableFor(object.kind);
  const cells = t.row(object, now, cluster).slice(0, t.header.split(",").length + (o.wide && t.wide ? t.wide.split(",").length : 0)).map(String);
  if (o.kinds && object.kind !== "Event") cells[0] = `${shownKind(resourceOf(object.kind))}/${cells[0]}`;
  return [...(o.namespaces ? [object.metadata.namespace ?? ""] : []), ...cells, ...(o.columns ?? []).map((c) => object.metadata.labels?.[c] ?? ""), ...(o.labels ? [labelText(object.metadata.labels)] : [])];
};

