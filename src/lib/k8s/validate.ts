/** What an object has to look like to be accepted. The messages are the API server's. */
import { decode64 } from "./defaults";
import { parseCron } from "./cron";
import type { FieldError } from "./errors";
import { ApiError } from "./errors";
import { Resource, resourceOf } from "./resources";
import { checkFields, itemType, typeNamed } from "./schema";
import type { Container, KObject, Labels, LabelSelector, Loose, PodSpec, PodTemplate, Quantities } from "./types";
import { amount, matches, same } from "./util";

const LABEL = "a lowercase RFC 1123 label must consist of lower case alphanumeric characters or '-', and must start and end with an alphanumeric character (e.g. 'my-name',  or '123-abc', regex used for validation is '[a-z0-9]([-a-z0-9]*[a-z0-9])?')";
const SUBDOMAIN = "a lowercase RFC 1123 subdomain must consist of lower case alphanumeric characters, '-' or '.', and must start and end with an alphanumeric character (e.g. 'example.com', regex used for validation is '[a-z0-9]([-a-z0-9]*[a-z0-9])?(\\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*')";
const DNS_1035 = "a DNS-1035 label must consist of lower case alphanumeric characters or '-', start with an alphabetic character, and end with an alphanumeric character (e.g. 'my-name',  or 'abc-123', regex used for validation is '[a-z]([-a-z0-9]*[a-z0-9])?')";
const LABEL_VALUE = "a valid label must be an empty string or consist of alphanumeric characters, '-', '_' or '.', and must start and end with an alphanumeric character (e.g. 'MyValue',  or 'my_value',  or '12345', regex used for validation is '(([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9])?')";
const CONFIG_KEY = "a valid config key must consist of alphanumeric characters, '-', '_' or '.' (e.g. 'key.name',  or 'KEY_NAME',  or 'key-name', regex used for validation is '[-._a-zA-Z0-9]+')";

const isLabel = (s: string) => s.length <= 63 && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(s);
const isSubdomain = (s: string) => s.length <= 253 && s.split(".").every((p) => /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(p));

/** Why a name is not good for this kind of object, or null. */
export const nameProblem = (kind: string, name: string): string | null => {
  const long = (max: number) => (name.length > max ? `must be no more than ${max} characters` : null);
  if (kind === "Service") return /^[a-z]([-a-z0-9]*[a-z0-9])?$/.test(name) ? long(63) : DNS_1035;
  if (kind === "Namespace") return isLabel(name) ? null : long(63) ?? LABEL;
  if (/^(Cluster)?Role(Binding)?$/.test(kind)) return /[/%]/.test(name) ? "may not contain '/'" : null;
  return isSubdomain(name) ? null : long(253) ?? SUBDOMAIN;
};

/** A value as Go prints it with %#v, for the messages that show one. */
export const goMap = (m: Labels | undefined) => (m ? `map[string]string{${Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `"${k}":"${v}"`).join(", ")}}` : "map[string]string(nil)");
const goSelector = (s: LabelSelector | undefined) => `v1.LabelSelector{MatchLabels:${goMap(s?.matchLabels)}, MatchExpressions:[]v1.LabelSelectorRequirement(nil)}`;

/** Fields the documentation calls required, but the server does not insist on. */
const LENIENT = new Set(["serviceName", "endpoints", "revision"]);

class Checker {
  readonly errors: FieldError[] = [];
  add(path: string, problem: string) {
    if (!this.errors.some((e) => e.path === path)) this.errors.push({ path, problem });
  }
  wrong(path: string, value: unknown, why: string) {
    this.add(path, `Invalid value: ${typeof value === "string" ? JSON.stringify(value) : value}: ${why}`);
  }

  /** What the types themselves say: required fields, and the values allowed. */
  fields(value: Loose, type: string, path = ""): void {
    if (value === null || value === undefined) return;
    if (type.startsWith("[]")) return Array.isArray(value) ? value.forEach((v, i) => this.fields(v, itemType(type), `${path}[${i}]`)) : undefined;
    const known = typeNamed(type);
    if (!known || typeof value !== "object") return;
    for (const f of known.fields.values()) {
      if (["metadata", "status"].includes(f.name)) continue;
      const at = path ? `${path}.${f.name}` : f.name;
      const v = value[f.name];
      if (f.required && !LENIENT.has(f.name) && (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0))) this.add(at, `Required value${f.name === "pathType" ? ": pathType must be specified" : f.name === "verbs" ? ": verbs must contain at least one value" : ""}`);
      else if (f.values && v && !f.values.includes(v)) this.add(at, `Unsupported value: "${v}": supported values: ${f.values.map((x) => `"${x}"`).join(", ")}`);
      else this.fields(v, f.type, at);
    }
  }

  labels(labels: Labels | undefined, path: string) {
    for (const [k, v] of Object.entries(labels ?? {})) {
      const name = k.split("/").pop()!;
      if (!/^([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9]$/.test(name) || name.length > 63) this.wrong(path, k, "name part must consist of alphanumeric characters, '-', '_' or '.', and must start and end with an alphanumeric character (e.g. 'MyName',  or 'my.name',  or '123-abc', regex used for validation is '([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9]')");
      if (!/^(([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9])?$/.test(v)) this.wrong(path, v, LABEL_VALUE);
      else if (v.length > 63) this.wrong(path, v, "must be no more than 63 characters");
    }
  }

  port(n: unknown, path: string) {
    if (typeof n === "number" && (n < 1 || n > 65535)) this.wrong(path, n, "must be between 1 and 65535, inclusive");
  }

  resources(c: Container, path: string) {
    const { requests = {}, limits = {} } = c.resources ?? {};
    for (const [what, list] of [["requests", requests], ["limits", limits]] as [string, Quantities][]) {
      for (const [name, q] of Object.entries(list)) {
        if (!/^(cpu|memory|ephemeral-storage|hugepages-.*)$/.test(name) && !name.includes("/")) this.wrong(`${path}.resources.${what}[${name}]`, name, "must be a standard resource type or fully qualified");
        else if (amount(q) < 0) this.wrong(`${path}.resources.${what}[${name}]`, String(q), "must be greater than or equal to 0");
      }
    }
    for (const [name, q] of Object.entries(requests)) if (name in limits && amount(q) > amount(limits[name])) this.wrong(`${path}.resources.requests`, String(q), `must be less than or equal to ${name} limit of ${limits[name]}`);
  }

  podSpec(spec: PodSpec | undefined, path: string, restart?: string[]) {
    if (!spec) return this.add(path.replace(/\.spec$/, ".spec.containers"), "Required value");
    const volumes = new Set<string>();
    (spec.volumes ?? []).forEach((v, i) => {
      if (volumes.has(v.name)) this.add(`${path}.volumes[${i}].name`, `Duplicate value: "${v.name}"`);
      volumes.add(v.name);
      if (Object.keys(v).length > 2) this.add(`${path}.volumes[${i}].${Object.keys(v).filter((k) => k !== "name").pop()}`, "Forbidden: may not specify more than 1 volume type");
    });
    const names = new Set<string>();
    for (const list of ["containers", "initContainers"] as const) {
      (spec[list] ?? []).forEach((c, i) => {
        const at = `${path}.${list}[${i}]`;
        if (c.name && !isLabel(c.name)) this.wrong(`${at}.name`, c.name, LABEL);
        if (names.has(c.name)) this.add(`${at}.name`, `Duplicate value: "${c.name}"`);
        names.add(c.name);
        if (!c.image) this.add(`${at}.image`, "Required value");
        else if (c.image !== c.image.trim()) this.wrong(`${at}.image`, c.image, "must not have leading or trailing whitespace");
        (c.ports ?? []).forEach((p, k) => this.port(p.containerPort, `${at}.ports[${k}].containerPort`));
        (c.env ?? []).forEach((e, k) => {
          if (e.name && !/^[-._a-zA-Z][-._a-zA-Z0-9]*$/.test(e.name)) this.wrong(`${at}.env[${k}].name`, e.name, "a valid environment variable name must consist of alphabetic characters, digits, '_', '-', or '.', and must not start with a digit (e.g. 'my.env-name',  or 'MY_ENV.NAME',  or 'MyEnvName1', regex used for validation is '[-._a-zA-Z][-._a-zA-Z0-9]*')");
          if (e.value && e.valueFrom) this.wrong(`${at}.env[${k}].valueFrom`, "", "may not be specified when `value` is not empty");
        });
        const seen = new Set<string>();
        (c.volumeMounts ?? []).forEach((m, k) => {
          if (!volumes.has(m.name)) this.add(`${at}.volumeMounts[${k}].name`, `Not found: "${m.name}"`);
          if (seen.has(m.mountPath)) this.wrong(`${at}.volumeMounts[${k}].mountPath`, m.mountPath, "must be unique");
          seen.add(m.mountPath);
        });
        for (const kind of ["livenessProbe", "readinessProbe", "startupProbe"] as const) {
          const p = c[kind];
          if (!p) continue;
          const how = ["exec", "httpGet", "tcpSocket", "grpc"].filter((h) => h in p);
          if (how.length === 0) this.add(`${at}.${kind}`, "Required value: must specify a handler type");
          if (how.length > 1) this.add(`${at}.${kind}.${how[1]}`, "Forbidden: may not specify more than 1 handler type");
          if (kind !== "readinessProbe" && (p.successThreshold ?? 1) !== 1) this.wrong(`${at}.${kind}.successThreshold`, p.successThreshold, "must be 1");
        }
        this.resources(c, at);
      });
    }
    if (restart && !restart.includes(spec.restartPolicy ?? "Always")) this.add(`${path}.restartPolicy`, `Unsupported value: "${spec.restartPolicy ?? "Always"}": supported values: ${restart.map((r) => `"${r}"`).join(", ")}`);
  }

  /** A workload: its selector has to pick the pods of its own template. */
  template(spec: { selector?: LabelSelector; template?: PodTemplate }, restart: string[]) {
    const { selector, template } = spec;
    const empty = !selector || (Object.keys(selector.matchLabels ?? {}).length === 0 && (selector.matchExpressions ?? []).length === 0);
    if (empty) this.add("spec.selector", selector ? `Invalid value: ${goSelector(selector)}: empty selector is invalid for deployment` : "Required value");
    if (!template) return;
    if (!empty && !matches(selector, template.metadata?.labels)) this.add("spec.template.metadata.labels", `Invalid value: ${goMap(template.metadata?.labels)}: \`selector\` does not match template \`labels\``);
    else if (empty) this.add("spec.template.metadata.labels", `Invalid value: ${goMap(template.metadata?.labels)}: \`selector\` does not match template \`labels\``);
    this.labels(template.metadata?.labels, "spec.template.labels");
    this.podSpec(template.spec, "spec.template.spec", restart);
  }

  positive(value: unknown, path: string) {
    if (typeof value === "number" && value < 0) this.wrong(path, value, "must be greater than or equal to 0");
  }
}

const BY_KIND: Record<string, (o: Loose, c: Checker) => void> = {
  Pod: (o, c) => c.podSpec(o.spec, "spec"),
  Deployment: (o, c) => {
    c.positive(o.spec.replicas, "spec.replicas");
    c.template(o.spec, ["Always"]);
    const r = o.spec.strategy?.rollingUpdate;
    if (o.spec.strategy?.type === "Recreate" && r) c.add("spec.strategy.rollingUpdate", "Forbidden: may not be specified when strategy `type` is 'Recreate'");
    else if (r && [0, "0%"].includes(r.maxSurge) && [0, "0%"].includes(r.maxUnavailable)) c.wrong("spec.strategy.rollingUpdate.maxUnavailable", `intstr.IntOrString{Type:0, IntVal:0, StrVal:""}`, "may not be 0 when `maxSurge` is 0");
  },
  ReplicaSet: (o, c) => {
    c.positive(o.spec.replicas, "spec.replicas");
    c.template(o.spec, ["Always"]);
  },
  StatefulSet: (o, c) => {
    c.positive(o.spec.replicas, "spec.replicas");
    // The claims of the set are volumes of its pods.
    const claims = (o.spec.volumeClaimTemplates ?? []).map((t: KObject) => ({ name: t.metadata.name }));
    const template = o.spec.template && { ...o.spec.template, spec: { ...o.spec.template.spec, volumes: [...(o.spec.template.spec?.volumes ?? []), ...claims] } };
    c.template({ ...o.spec, template }, ["Always"]);
  },
  DaemonSet: (o, c) => c.template(o.spec, ["Always"]),
  Job: (o, c) => c.podSpec(o.spec.template?.spec, "spec.template.spec", ["OnFailure", "Never"]),
  CronJob: (o, c) => {
    if (o.metadata.name?.length > 52) c.wrong("metadata.name", o.metadata.name, "must be no more than 52 characters");
    const bad = o.spec.schedule && parseCron(o.spec.schedule);
    if (typeof bad === "string") c.wrong("spec.schedule", o.spec.schedule, bad);
    if (o.spec.jobTemplate) c.podSpec(o.spec.jobTemplate.spec?.template?.spec, "spec.jobTemplate.spec.template.spec", ["OnFailure", "Never"]);
  },
  Service: (o, c) => {
    const { type, ports = [], clusterIP } = o.spec;
    if (type === "ExternalName") {
      if (!o.spec.externalName) c.add("spec.externalName", "Required value");
      return;
    }
    if (ports.length === 0 && clusterIP !== "None") c.add("spec.ports", "Required value");
    const seen = new Set<string>();
    ports.forEach((p: Loose, i: number) => {
      if (ports.length > 1 && !p.name) c.add(`spec.ports[${i}].name`, "Required value");
      if (p.name && seen.has(p.name)) c.add(`spec.ports[${i}].name`, `Duplicate value: "${p.name}"`);
      if (p.name && !isLabel(p.name)) c.wrong(`spec.ports[${i}].name`, p.name, LABEL);
      seen.add(p.name);
      c.port(p.port, `spec.ports[${i}].port`);
      c.port(p.targetPort, `spec.ports[${i}].targetPort`);
      if (p.nodePort && !["NodePort", "LoadBalancer"].includes(type)) c.add(`spec.ports[${i}].nodePort`, "Forbidden: may not be used when `type` is 'ClusterIP'");
    });
    c.labels(o.spec.selector, "spec.selector");
  },
  ConfigMap: (o, c) => {
    for (const k of [...Object.keys(o.data ?? {}), ...Object.keys(o.binaryData ?? {})]) if (!/^[-._a-zA-Z0-9]+$/.test(k)) c.wrong(`data[${k}]`, k, CONFIG_KEY);
  },
  Secret: (o, c) => {
    for (const k of Object.keys(o.data ?? {})) if (!/^[-._a-zA-Z0-9]+$/.test(k)) c.wrong(`data[${k}]`, k, CONFIG_KEY);
    if (o.type === "kubernetes.io/tls") for (const k of ["tls.crt", "tls.key"]) if (o.data?.[k] === undefined) c.add(`data[${k}]`, "Required value");
  },
  PersistentVolumeClaim: (o, c) => {
    if (!o.spec.accessModes?.length) c.add("spec.accessModes", "Required value: at least 1 access mode is required");
    accessModes(o.spec.accessModes, c);
    if (!o.spec.resources?.requests?.storage) c.add("spec.resources[storage]", "Required value");
  },
  PersistentVolume: (o, c) => {
    if (!o.spec.capacity?.storage) c.add("spec.capacity", "Required value");
    if (!o.spec.accessModes?.length) c.add("spec.accessModes", "Required value");
    accessModes(o.spec.accessModes, c);
    if (!Object.keys(o.spec).some((k) => ["hostPath", "local", "nfs", "csi", "iscsi"].includes(k))) c.add("spec", "Required value: must specify a volume type");
  },
  Ingress: (o, c) => {
    if (!o.spec.rules?.length && !o.spec.defaultBackend) c.wrong("spec", "", "either `defaultBackend` or `rules` must be specified");
    (o.spec.rules ?? []).forEach((r: Loose, i: number) => {
      if (r.host && !isSubdomain(r.host.replace(/^\*\./, ""))) c.wrong(`spec.rules[${i}].host`, r.host, SUBDOMAIN);
      (r.http?.paths ?? []).forEach((p: Loose, k: number) => {
        if (p.pathType !== "ImplementationSpecific" && !p.path?.startsWith("/")) c.wrong(`spec.rules[${i}].http.paths[${k}].path`, p.path ?? "", "must be an absolute path");
        const { service } = p.backend ?? {};
        if (service && !service.port) c.add(`spec.rules[${i}].http.paths[${k}].backend`, "Required value: port name or number is required");
      });
    });
  },
  HorizontalPodAutoscaler: (o, c) => {
    if (o.spec.maxReplicas < 1) c.wrong("spec.maxReplicas", o.spec.maxReplicas, "must be greater than 0");
    else if (o.spec.maxReplicas < o.spec.minReplicas) c.wrong("spec.maxReplicas", o.spec.maxReplicas, "must be greater than or equal to `minReplicas`");
    if (o.spec.minReplicas < 1) c.wrong("spec.minReplicas", o.spec.minReplicas, "must be greater than or equal to 1");
  },
  PodDisruptionBudget: (o, c) => {
    if (o.spec.minAvailable !== undefined && o.spec.maxUnavailable !== undefined) c.wrong("spec", "", "minAvailable and maxUnavailable cannot be both set");
  },
};

const MODES = ["ReadWriteOnce", "ReadOnlyMany", "ReadWriteMany", "ReadWriteOncePod"];
const accessModes = (modes: string[] | undefined, c: Checker) => {
  for (const m of modes ?? []) if (!MODES.includes(m)) c.add("spec.accessModes", `Unsupported value: "${m}": supported values: ${["ReadOnlyMany", "ReadWriteMany", "ReadWriteOnce", "ReadWriteOncePod"].map((x) => `"${x}"`).join(", ")}`);
};

/** Everything that is wrong with an object. */
export const validate = (o: KObject): FieldError[] => {
  const c = new Checker();
  const { name } = o.metadata;
  if (!name) c.add("metadata.name", "Required value: name or generateName is required");
  else {
    const bad = nameProblem(o.kind, name);
    if (bad) c.wrong("metadata.name", name, bad);
  }
  c.labels(o.metadata.labels, "metadata.labels");
  if (o.spec === undefined && typeNamed(o.kind)?.fields.has("spec") && Object.hasOwn(BY_KIND, o.kind)) o.spec = {};
  if (Object.hasOwn(BY_KIND, o.kind)) BY_KIND[o.kind](o, c);
  c.fields(o, o.kind);
  return c.errors;
};

const POD_UPDATES = "Forbidden: pod updates may not change fields other than `spec.containers[*].image`,`spec.initContainers[*].image`,`spec.activeDeadlineSeconds`,`spec.tolerations` (only additions to existing tolerations),`spec.terminationGracePeriodSeconds` (allow it to be set to 1 if it was previously negative)";

/** The part of a pod that can never change once it exists. */
const fixed = (spec: PodSpec) => ({
  ...spec,
  containers: spec.containers.map((c) => ({ ...c, image: "" })),
  initContainers: spec.initContainers?.map((c) => ({ ...c, image: "" })),
  activeDeadlineSeconds: 0, tolerations: 0, terminationGracePeriodSeconds: 0, ephemeralContainers: 0,
});

/** What an update changes that cannot be changed. */
export const validateUpdate = (old: KObject, next: KObject): FieldError[] => {
  const errors: FieldError[] = [];
  const immutable = (path: string, shown: string) => errors.push({ path, problem: `Invalid value: ${shown}: field is immutable` });
  const a = old.spec ?? {};
  const b = next.spec ?? {};
  switch (old.kind) {
    case "Pod":
      if (!same(fixed(a), fixed(b))) errors.push({ path: "spec", problem: POD_UPDATES });
      break;
    case "Deployment":
    case "ReplicaSet":
    case "DaemonSet":
      if (!same(a.selector, b.selector)) immutable("spec.selector", goSelector(b.selector));
      break;
    case "StatefulSet": {
      const rest = (s: Loose) => ({ ...s, replicas: 0, ordinals: 0, template: 0, updateStrategy: 0, revisionHistoryLimit: 0, persistentVolumeClaimRetentionPolicy: 0, minReadySeconds: 0 });
      if (!same(rest(a), rest(b))) errors.push({ path: "spec", problem: "Forbidden: updates to statefulset spec for fields other than 'replicas', 'ordinals', 'template', 'updateStrategy', 'persistentVolumeClaimRetentionPolicy' and 'minReadySeconds' are forbidden" });
      break;
    }
    case "Job":
      if (!same(a.template, b.template)) immutable("spec.template", "core.PodTemplateSpec{...}");
      if (!same(a.selector, b.selector)) immutable("spec.selector", goSelector(b.selector));
      if (a.completions !== b.completions && b.completionMode !== "Indexed") immutable("spec.completions", String(b.completions));
      break;
    case "Service":
      if (a.clusterIP && b.clusterIP && a.clusterIP !== b.clusterIP && b.type !== "ExternalName") immutable("spec.clusterIP", `"${b.clusterIP}"`);
      break;
    case "PersistentVolumeClaim":
      if (!same({ ...a, resources: 0, volumeName: 0 }, { ...b, resources: 0, volumeName: 0 })) errors.push({ path: "spec", problem: "Forbidden: spec is immutable after creation except resources.requests and volumeAttributesClassName for bound claims" });
      else if (amount(b.resources?.requests?.storage) < amount(a.resources?.requests?.storage)) errors.push({ path: "spec.resources.requests.storage", problem: "Forbidden: field can not be less than previous value" });
      break;
    case "ConfigMap":
    case "Secret":
      if (old.immutable && !same(old.data, next.data)) errors.push({ path: "data", problem: "Forbidden: field is immutable when `immutable` is set" });
      if (old.kind === "Secret" && old.type !== next.type) immutable("type", `"${next.type}"`);
      break;
    case "StorageClass":
      if (!same([old.provisioner, old.parameters], [next.provisioner, next.parameters])) errors.push({ path: "parameters", problem: "Forbidden: updates to parameters are forbidden." });
      break;
    case "RoleBinding":
    case "ClusterRoleBinding":
      if (!same(old.roleRef, next.roleRef)) errors.push({ path: "roleRef", problem: "Invalid value: rbac.RoleRef{...}: cannot change roleRef" });
      break;
  }
  return errors;
};

/** Read what a client sent: fields that do not exist, and values of the wrong type, are errors. */
export const decode = (o: KObject, strict = true): string[] => {
  const r: Resource = resourceOf(o.kind);
  const version = `${o.kind} in version "${r.version}" cannot be handled as a ${o.kind}`;
  const { unknown, mismatch } = checkFields(r, o);
  if (mismatch) throw new ApiError("BadRequest", `${version}: ${mismatch}`);
  if (o.kind === "Secret") {
    for (const v of Object.values(o.data ?? {})) if (decode64(String(v)) === null) throw new ApiError("BadRequest", `${version}: illegal base64 data at input byte ${Math.max(0, String(v).search(/[^A-Za-z0-9+/=]/))}`);
  }
  if (unknown.length > 0 && strict) throw new ApiError("BadRequest", `${version}: strict decoding error: ${unknown.map((u) => `unknown field "${u}"`).join(", ")}`);
  return unknown;
};
