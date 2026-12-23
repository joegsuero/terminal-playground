/** The kinds of objects the API server knows, and the names kubectl accepts for them. */
import type { KObject } from "./types";

export interface Resource {
  kind: string;
  /** "pods": what goes in the URL. */
  plural: string;
  singular: string;
  short: string[];
  /** "" for the core group. */
  group: string;
  version: string;
  namespaced: boolean;
  /** It is part of `kubectl get all`. */
  all?: boolean;
  /** Not simulated: it is listed, but there is never one. */
  verbs: string;
}

const ALL_VERBS = "create,delete,deletecollection,get,list,patch,update,watch";

/** kind, plural, short names, namespaced, verbs. In the order `kubectl api-resources` prints them. */
const TABLE: [group: string, version: string, kinds: [kind: string, plural: string, short: string, namespaced: boolean, verbs?: string][]][] = [
  ["", "v1", [
    ["Binding", "bindings", "", true, "create"],
    ["ComponentStatus", "componentstatuses", "cs", false, "get,list"],
    ["ConfigMap", "configmaps", "cm", true],
    ["Endpoints", "endpoints", "ep", true],
    ["Event", "events", "ev", true],
    ["LimitRange", "limitranges", "limits", true],
    ["Namespace", "namespaces", "ns", false, "create,delete,get,list,patch,update,watch"],
    ["Node", "nodes", "no", false],
    ["PersistentVolumeClaim", "persistentvolumeclaims", "pvc", true],
    ["PersistentVolume", "persistentvolumes", "pv", false],
    ["Pod", "pods", "po", true],
    ["PodTemplate", "podtemplates", "", true],
    ["ReplicationController", "replicationcontrollers", "rc", true],
    ["ResourceQuota", "resourcequotas", "quota", true],
    ["Secret", "secrets", "", true],
    ["ServiceAccount", "serviceaccounts", "sa", true],
    ["Service", "services", "svc", true],
  ]],
  ["admissionregistration.k8s.io", "v1", [
    ["MutatingWebhookConfiguration", "mutatingwebhookconfigurations", "", false],
    ["ValidatingAdmissionPolicy", "validatingadmissionpolicies", "", false],
    ["ValidatingAdmissionPolicyBinding", "validatingadmissionpolicybindings", "", false],
    ["ValidatingWebhookConfiguration", "validatingwebhookconfigurations", "", false],
  ]],
  ["apiextensions.k8s.io", "v1", [["CustomResourceDefinition", "customresourcedefinitions", "crd,crds", false]]],
  ["apiregistration.k8s.io", "v1", [["APIService", "apiservices", "", false]]],
  ["apps", "v1", [
    ["ControllerRevision", "controllerrevisions", "", true],
    ["DaemonSet", "daemonsets", "ds", true],
    ["Deployment", "deployments", "deploy", true],
    ["ReplicaSet", "replicasets", "rs", true],
    ["StatefulSet", "statefulsets", "sts", true],
  ]],
  ["authentication.k8s.io", "v1", [["SelfSubjectReview", "selfsubjectreviews", "", false, "create"], ["TokenReview", "tokenreviews", "", false, "create"]]],
  ["authorization.k8s.io", "v1", [
    ["LocalSubjectAccessReview", "localsubjectaccessreviews", "", true, "create"],
    ["SelfSubjectAccessReview", "selfsubjectaccessreviews", "", false, "create"],
    ["SelfSubjectRulesReview", "selfsubjectrulesreviews", "", false, "create"],
    ["SubjectAccessReview", "subjectaccessreviews", "", false, "create"],
  ]],
  ["autoscaling", "v2", [["HorizontalPodAutoscaler", "horizontalpodautoscalers", "hpa", true]]],
  ["batch", "v1", [["CronJob", "cronjobs", "cj", true], ["Job", "jobs", "", true]]],
  ["certificates.k8s.io", "v1", [["CertificateSigningRequest", "certificatesigningrequests", "csr", false]]],
  ["coordination.k8s.io", "v1", [["Lease", "leases", "", true]]],
  ["discovery.k8s.io", "v1", [["EndpointSlice", "endpointslices", "", true]]],
  ["flowcontrol.apiserver.k8s.io", "v1", [["FlowSchema", "flowschemas", "", false], ["PriorityLevelConfiguration", "prioritylevelconfigurations", "", false]]],
  ["metrics.k8s.io", "v1beta1", [["NodeMetrics", "nodes", "", false, "get,list"], ["PodMetrics", "pods", "", true, "get,list"]]],
  ["networking.k8s.io", "v1", [
    ["IngressClass", "ingressclasses", "", false],
    ["Ingress", "ingresses", "ing", true],
    ["NetworkPolicy", "networkpolicies", "netpol", true],
  ]],
  ["node.k8s.io", "v1", [["RuntimeClass", "runtimeclasses", "", false]]],
  ["policy", "v1", [["PodDisruptionBudget", "poddisruptionbudgets", "pdb", true]]],
  ["rbac.authorization.k8s.io", "v1", [
    ["ClusterRoleBinding", "clusterrolebindings", "", false],
    ["ClusterRole", "clusterroles", "", false],
    ["RoleBinding", "rolebindings", "", true],
    ["Role", "roles", "", true],
  ]],
  ["scheduling.k8s.io", "v1", [["PriorityClass", "priorityclasses", "pc", false]]],
  ["storage.k8s.io", "v1", [
    ["CSIDriver", "csidrivers", "", false],
    ["CSINode", "csinodes", "", false],
    ["CSIStorageCapacity", "csistoragecapacities", "", true],
    ["StorageClass", "storageclasses", "sc", false],
    ["VolumeAttachment", "volumeattachments", "", false],
  ]],
];

/** What `kubectl get all` lists, in its order. */
const IN_ALL = ["Pod", "ReplicationController", "Service", "DaemonSet", "Deployment", "ReplicaSet", "StatefulSet", "HorizontalPodAutoscaler", "CronJob", "Job"];

export const RESOURCES: Resource[] = TABLE.flatMap(([group, version, kinds]) =>
  kinds.map(([kind, plural, short, namespaced, verbs = ALL_VERBS]) => ({
    kind, plural, singular: kind.toLowerCase(), short: short.split(",").filter(Boolean), group, version, namespaced, verbs, all: IN_ALL.includes(kind),
  }))
);
const BY_KIND = new Map(RESOURCES.map((r) => [r.kind, r]));

/** Older versions still in use in manifests. They are kept as the current one. */
const ALSO: Record<string, string[]> = { HorizontalPodAutoscaler: ["autoscaling/v1"] };

export const allKinds = () => IN_ALL.map(resourceOf);

export const resourceOf = (kind: string): Resource => {
  const found = BY_KIND.get(kind);
  if (!found) throw new Error(`unknown kind ${kind}`);
  return found;
};

export const apiVersionOf = (r: Resource) => (r.group ? `${r.group}/${r.version}` : r.version);
/** "deployments.apps", as messages name it. */
export const fullName = (r: Resource) => (r.group ? `${r.plural}.${r.group}` : r.plural);
/** "deployment.apps", as `kubectl create` prints it. */
export const shownKind = (r: Resource) => (r.group ? `${r.singular}.${r.group}` : r.singular);

/** pods, pod, po, Pod, deployments.apps, deployments.v1.apps -> the resource. */
export const findResource = (name: string): Resource | undefined => {
  const [word, ...rest] = name.toLowerCase().split(".");
  const named = RESOURCES.filter((r) => r.plural === word || r.singular === word || r.short.includes(word));
  if (rest.length === 0) return named[0];
  return named.find((r) => rest.join(".") === r.group || rest.join(".") === `${r.version}.${r.group}`.replace(/\.$/, ""));
};

/** The resource a manifest asks for, or undefined when there is no such thing. */
export const resourceFor = (apiVersion: string, kind: string): Resource | undefined => {
  const r = BY_KIND.get(kind);
  return r && (apiVersionOf(r) === apiVersion || ALSO[kind]?.includes(apiVersion)) ? r : undefined;
};

export const isNamespaced = (o: KObject) => resourceOf(o.kind).namespaced;
