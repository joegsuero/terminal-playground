/** Who may do what: roles, and the bindings that give them to someone. */
import type { Cluster } from "./Cluster";
import type { Resource } from "./resources";
import type { KObject, Loose } from "./types";

export interface Rule {
  apiGroups?: string[];
  resources?: string[];
  resourceNames?: string[];
  nonResourceURLs?: string[];
  verbs: string[];
}

/** What someone wants to do: with objects, or with a path of the API server. */
export interface Attempt {
  verb: string;
  group?: string;
  /** "pods", "pods/log". */
  resource?: string;
  name?: string;
  /** Nothing when it is about the whole cluster. */
  namespace?: string;
  path?: string;
}

/** The user of ~/.kube/config: the administrator of the cluster. */
export const ADMIN = "kubernetes-admin";

/** The groups a user is in: a service account is in those of its namespace. */
export const groupsOf = (user: string): string[] => {
  const [, namespace] = user.match(/^system:serviceaccount:([^:]+):[^:]+$/) ?? [];
  return [...(namespace ? ["system:serviceaccounts", `system:serviceaccounts:${namespace}`] : []), ...(user === ADMIN ? ["kubeadm:cluster-admins"] : []), "system:authenticated"];
};

const isFor = (binding: KObject, user: string): boolean =>
  ((binding.subjects ?? []) as Loose[]).some((s) =>
    s.kind === "ServiceAccount" ? user === `system:serviceaccount:${s.namespace ?? binding.metadata.namespace}:${s.name}` : s.kind === "Group" ? groupsOf(user).includes(s.name) : s.name === user
  );

/** What everyone who has signed in may do: ask about themselves, and what the server knows. */
const BASIC: Rule[] = [
  { apiGroups: ["authentication.k8s.io"], resources: ["selfsubjectreviews"], verbs: ["create"] },
  { apiGroups: ["authorization.k8s.io"], resources: ["selfsubjectaccessreviews", "selfsubjectrulesreviews"], verbs: ["create"] },
  { nonResourceURLs: ["/api/*", "/api", "/apis/*", "/apis", "/healthz", "/livez", "/openapi/*", "/openapi", "/readyz", "/version/", "/version"], verbs: ["get"] },
];

/** The rules that hold for someone in a namespace, or in the whole cluster when there is none. */
export const rulesFor = (cluster: Cluster, user: string, namespace?: string): Rule[] => {
  const bindings = [...cluster.list("ClusterRoleBinding"), ...(namespace ? cluster.list("RoleBinding", namespace) : [])];
  return [...BASIC, ...bindings.filter((b) => isFor(b, user)).flatMap((b): Rule[] => (b.roleRef.kind === "Role" ? cluster.find("Role", b.metadata.namespace, b.roleRef.name) : cluster.find("ClusterRole", undefined, b.roleRef.name))?.rules ?? [])];
};

const has = (list: string[] | undefined, word: string) => !!list && (list.includes("*") || list.includes(word));
const allows = (rule: Rule, a: Attempt): boolean => {
  if (!has(rule.verbs, a.verb)) return false;
  if (a.path !== undefined) return (rule.nonResourceURLs ?? []).some((u) => (u.endsWith("*") ? a.path!.startsWith(u.slice(0, -1)) : u === a.path));
  return has(rule.apiGroups, a.group ?? "") && (has(rule.resources, a.resource!) || has(rule.resources, `*/${a.resource!.split("/")[1]}`)) && (!rule.resourceNames?.length || rule.resourceNames.includes(a.name ?? ""));
};

export const may = (cluster: Cluster, user: string, attempt: Attempt): boolean => user === ADMIN || rulesFor(cluster, user, attempt.namespace).some((r) => allows(r, attempt));

/** The server's words when the answer is no. */
export const refusal = (user: string, verb: string, r: Resource, namespace?: string, name?: string): string =>
  `${r.group ? `${r.plural}.${r.group}` : r.plural}${name ? ` "${name}"` : ""} is forbidden: User "${user}" cannot ${verb} resource "${r.plural}" in API group "${r.group}" ${namespace ? `in the namespace "${namespace}"` : "at the cluster scope"}`;

/** The roles every cluster has for people. Like the real ones, but without the parts of Kubernetes that are not here. */
const READ = "[get, list, watch]";
const WRITE = "[create, delete, deletecollection, patch, update]";
const VIEWED = [
  ['""', "configmaps, endpoints, persistentvolumeclaims, pods, replicationcontrollers, serviceaccounts, services, bindings, events, limitranges, namespaces/status, pods/log, pods/status, resourcequotas, namespaces"],
  ["apps", "controllerrevisions, daemonsets, deployments, replicasets, statefulsets, daemonsets/status, deployments/scale, deployments/status, replicasets/scale, statefulsets/scale"],
  ["autoscaling", "horizontalpodautoscalers"], ["batch", "cronjobs, jobs"], ["networking.k8s.io", "ingresses, networkpolicies"], ["policy", "poddisruptionbudgets"],
];
const EDITED = [
  ['""', "pods, pods/attach, pods/exec, pods/portforward, pods/proxy, configmaps, events, persistentvolumeclaims, replicationcontrollers, secrets, serviceaccounts, services, services/proxy"],
  ["apps", "daemonsets, deployments, deployments/rollback, deployments/scale, replicasets, replicasets/scale, statefulsets, statefulsets/scale"], ...VIEWED.slice(2),
];
const rules = (list: string[][], verbs: string) => list.map(([group, resources]) => `{ apiGroups: [${group}], resources: [${resources}], verbs: ${verbs} }`).join(", ");
const VIEW = rules(VIEWED, READ);
const EDIT = `{ apiGroups: [""], resources: [pods/attach, pods/exec, pods/portforward, pods/proxy, secrets, services/proxy], verbs: ${READ} }, ${rules(EDITED, WRITE)}, ${VIEW}`;
const role = (name: string, text: string) => `
---
{ apiVersion: rbac.authorization.k8s.io/v1, kind: ClusterRole, metadata: { name: ${name}, annotations: { rbac.authorization.kubernetes.io/autoupdate: "true" }, labels: { kubernetes.io/bootstrapping: rbac-defaults } }, rules: [${text}] }`;
const binding = (name: string, group: string) => `
---
{ apiVersion: rbac.authorization.k8s.io/v1, kind: ClusterRoleBinding, metadata: { name: "${name}" }, roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: cluster-admin }, subjects: [{ apiGroup: rbac.authorization.k8s.io, kind: Group, name: "${group}" }] }`;
export const RBAC_OBJECTS =
  role("cluster-admin", `{ apiGroups: ["*"], resources: ["*"], verbs: ["*"] }, { nonResourceURLs: ["*"], verbs: ["*"] }`) + role("view", VIEW) + role("edit", EDIT) +
  role("admin", `{ apiGroups: [rbac.authorization.k8s.io], resources: [rolebindings, roles], verbs: [create, delete, deletecollection, get, list, patch, update, watch] }, ${EDIT}`) +
  binding("cluster-admin", "system:masters") + binding("kubeadm:cluster-admins", "kubeadm:cluster-admins");
