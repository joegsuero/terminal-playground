/** The scheduler: it finds a node for each pod, or says why there is none. */
import type { Cluster } from "../Cluster";
import type { Loose, Node, Pod, Taint } from "../types";
import { amount, matches, requestsOf } from "../util";
import { claimProblem } from "./volumes";
import { isOver } from "./workload";

const COMPONENT = "default-scheduler";

const tolerates = (pod: Pod, taint: Taint) =>
  (pod.spec!.tolerations ?? []).some((t) => (!t.effect || t.effect === taint.effect) && (t.operator === "Exists" ? !t.key || t.key === taint.key : t.key === taint.key && (t.value ?? "") === (taint.value ?? "")));

/** What the pods of a node asked for, together. */
export const usedOn = (cluster: Cluster, node: string) => {
  const total: Record<string, number> = { cpu: 0, memory: 0, pods: 0 };
  for (const pod of cluster.list<Pod>("Pod").filter((p) => p.spec!.nodeName === node && !isOver(p))) {
    total.pods++;
    for (const [k, v] of Object.entries(requestsOf(pod.spec!))) total[k] = (total[k] ?? 0) + v;
  }
  return total;
};

/** Why a pod cannot go to a node, in the scheduler's words. `true` when making room could help. */
const obstacles = (cluster: Cluster, pod: Pod, node: Node): { why: string[]; room?: boolean } => {
  const { nodeSelector, affinity } = pod.spec!;
  if (node.spec?.unschedulable && !tolerates(pod, { key: "node.kubernetes.io/unschedulable", effect: "NoSchedule" })) return { why: ["node(s) were unschedulable"] };
  const taint = (node.spec?.taints ?? []).find((t) => t.effect !== "PreferNoSchedule" && !tolerates(pod, t));
  if (taint) return { why: [`node(s) had untolerated taint {${taint.key}: ${taint.value ?? ""}}`] };
  const labels = node.metadata.labels ?? {};
  const terms: Loose[] | undefined = affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms;
  if ((nodeSelector && !matches({ matchLabels: nodeSelector }, labels)) || (terms && !terms.some((t) => matches({ matchExpressions: t.matchExpressions }, labels) && (t.matchFields ?? []).every((f: Loose) => f.values.includes(node.metadata.name))))) return { why: ["node(s) didn't match Pod's node affinity/selector"] };
  const near = cluster.list<Pod>("Pod").filter((p) => p.spec!.nodeName && !isOver(p));
  const clash = (affinity?.podAntiAffinity?.requiredDuringSchedulingIgnoredDuringExecution as Loose[] | undefined)?.some((t) => near.some((p) => p.metadata.namespace === pod.metadata.namespace && p.spec!.nodeName === node.metadata.name && matches(t.labelSelector, p.metadata.labels)));
  if (clash) return { why: ["node(s) didn't match pod anti-affinity rules"], room: true };
  const lonely = (affinity?.podAffinity?.requiredDuringSchedulingIgnoredDuringExecution as Loose[] | undefined)?.some((t) => !matches(t.labelSelector, pod.metadata.labels) && !near.some((p) => p.metadata.namespace === pod.metadata.namespace && matches(t.labelSelector, p.metadata.labels)));
  if (lonely) return { why: ["node(s) didn't match pod affinity rules"] };
  const used = usedOn(cluster, node.metadata.name);
  const asked: Record<string, number> = { ...requestsOf(pod.spec!), pods: 1 };
  const short = Object.keys(asked).filter((k) => asked[k] > 0 && used[k] + asked[k] > amount(node.status!.allocatable[k]) || node.status!.allocatable[k] === undefined);
  return { why: short.map((k) => (k === "pods" ? "Too many pods" : `Insufficient ${k}`)), room: true };
};

const place = (cluster: Cluster, pod: Pod): void => {
  const nodes = cluster.list<Node>("Node");
  let problem = claimProblem(cluster, pod);
  // Its volumes are being made: it waits, with nothing to say.
  if (problem === "") return;
  let end = "preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling.";
  if (problem) problem = `0/${nodes.length} nodes are available: ${problem}`;
  else {
    const all = nodes.map((node) => ({ node, ...obstacles(cluster, pod, node) }));
    const free = all.filter((n) => n.why.length === 0).sort((a, b) => usedOn(cluster, a.node.metadata.name).cpu - usedOn(cluster, b.node.metadata.name).cpu)[0];
    if (free) {
      const { name } = free.node.metadata;
      cluster.change(pod, (p) => {
        p.spec!.nodeName = name;
        p.status!.conditions = cluster.condition(p.status!.conditions ?? [], { type: "PodScheduled", status: "True" });
      });
      return cluster.event(pod, "Normal", "Scheduled", `Successfully assigned ${pod.metadata.namespace}/${pod.metadata.name} to ${name}`, COMPONENT);
    }
    const counted = new Map<string, number>();
    for (const w of all.flatMap((n) => n.why)) counted.set(w, (counted.get(w) ?? 0) + 1);
    problem = `0/${nodes.length} nodes are available: ${[...counted].map(([w, n]) => `${n} ${w}`).sort().join(", ")}.`;
    if (all.some((n) => n.room)) end = `preemption: 0/${nodes.length} nodes are available: ${nodes.length} No preemption victims found for incoming pod.`;
  }
  const message = `${problem} ${end.replace("0/1 nodes", `0/${nodes.length} nodes`)}`;
  if (pod.status?.conditions?.some((c) => c.type === "PodScheduled" && c.message === message)) return;
  cluster.change(pod, (p) => void (p.status!.conditions = cluster.condition(p.status!.conditions ?? [], { type: "PodScheduled", status: "False", reason: "Unschedulable", message })));
  cluster.event(pod, "Warning", "FailedScheduling", message, COMPONENT);
};

export const scheduler = (cluster: Cluster): void => cluster.list<Pod>("Pod").filter((p) => !p.spec!.nodeName && !p.metadata.deletionTimestamp && !isOver(p)).forEach((p) => place(cluster, p));
