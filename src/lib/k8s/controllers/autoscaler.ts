/** HorizontalPodAutoscaler: more pods when they work hard, fewer some time after they stop. */
import { update } from "../api";
import type { Cluster } from "../Cluster";
import { podUsage } from "../metrics";
import type { Condition, KObject, Loose, Pod } from "../types";
import { amount, matches, stamp } from "../util";
import { isActive, isReady } from "./workload";

const COMPONENT = "horizontal-pod-autoscaler";
const PERIOD = 15_000;
/** Near enough to the goal to leave it. */
const TOLERANCE = 0.1;
/** Fewer pods only when none of the last minutes needed more. */
const STEADY = 300_000;

/** When each one was looked at, and how many pods it wanted lately. */
const memory = new WeakMap<Cluster, Map<string, { due: number; wanted: { at: number; count: number }[] }>>();

const measure = (cluster: Cluster, pods: Pod[], resource: string): { used: number; asked: number } | string => {
  let [used, asked] = [0, 0];
  for (const pod of pods) {
    for (const c of pod.spec!.containers) {
      const request = c.resources?.requests?.[resource];
      if (request === undefined) return `failed to get ${resource} utilization: missing request for ${resource} in container ${c.name} of Pod ${pod.metadata.name}`;
      asked += amount(request);
    }
    used += podUsage(cluster, pod).reduce((n, u) => n + u[resource as "cpu" | "memory"], 0);
  }
  return pods.length ? { used, asked } : `failed to get ${resource} utilization: did not receive metrics for targeted pods (pods might be unready)`;
};

const sync = (cluster: Cluster, hpa: KObject): void => {
  let all = memory.get(cluster);
  if (!all) memory.set(cluster, (all = new Map()));
  let mine = all.get(hpa.metadata.uid!);
  const now = cluster.now();
  if (!mine) all.set(hpa.metadata.uid!, (mine = { due: now, wanted: [] }));
  if (mine.due > now) return cluster.wakeAt(mine.due);
  mine.due = now + PERIOD;
  cluster.wakeAt(mine.due);

  const { scaleTargetRef: ref, minReplicas, maxReplicas, metrics } = hpa.spec;
  let conditions: Condition[] = hpa.status?.conditions ?? [];
  const set = (type: string, ok: boolean, reason: string, message: string) => (conditions = cluster.condition(conditions, { type, status: ok ? "True" : "False", reason, message }));
  const save = (status: Loose) => cluster.change(hpa, (h) => void (h.status = { ...h.status, ...status, conditions }));
  const target = cluster.find(ref.kind, hpa.metadata.namespace, ref.name);
  if (!target) {
    const message = `the HPA controller was unable to get the target's current scale: ${ref.kind.toLowerCase()}s.apps "${ref.name}" not found`;
    set("AbleToScale", false, "FailedGetScale", message);
    cluster.event(hpa, "Warning", "FailedGetScale", message.replace(/^.*scale: /, ""), COMPONENT);
    return void save({ currentReplicas: 0, desiredReplicas: 0 });
  }
  set("AbleToScale", true, "SucceededGetScale", "the HPA controller was able to get the target's current scale");
  const count = target.spec.replicas as number;
  const pods = cluster.list<Pod>("Pod", hpa.metadata.namespace).filter((p) => isActive(p) && isReady(p) && matches(target.spec.selector, p.metadata.labels) && now - Date.parse(p.status!.startTime!) > PERIOD);
  if (count === 0) {
    set("ScalingActive", false, "ScalingDisabled", "scaling is disabled since the replica count of the target is zero");
    return void save({ currentReplicas: 0, desiredReplicas: 0 });
  }
  let best = 0;
  let why = "";
  const current: Loose[] = [];
  for (const m of metrics as Loose[]) {
    const { name, target: goal } = m.resource ?? {};
    const found = m.type === "Resource" && (goal.averageUtilization !== undefined || goal.averageValue !== undefined) ? measure(cluster, pods, name) : `this playground only measures cpu and memory`;
    if (typeof found === "string") {
      set("ScalingActive", false, "FailedGetResourceMetric", `the HPA was unable to compute the replica count: ${found}`);
      cluster.event(hpa, "Warning", "FailedGetResourceMetric", found, COMPONENT);
      continue;
    }
    const each = found.used / pods.length;
    const percent = Math.floor((found.used / found.asked) * 100);
    const ratio = goal.averageUtilization !== undefined ? percent / goal.averageUtilization : each / amount(goal.averageValue);
    current.push({ type: "Resource", resource: { name, current: { averageValue: name === "cpu" ? `${Math.ceil(each * 1000)}m` : String(Math.round(each)), ...(goal.averageUtilization !== undefined ? { averageUtilization: percent } : {}) } } });
    const wanted = Math.abs(ratio - 1) <= TOLERANCE ? count : Math.ceil(pods.length * ratio);
    if (wanted > best) [best, why] = [wanted, goal.averageUtilization !== undefined ? `${name} resource utilization (percentage of request)` : `${name} resource`];
  }
  if (!current.length) return void save({ currentReplicas: count, desiredReplicas: count });
  set("ScalingActive", true, "ValidMetricFound", `the HPA was able to successfully calculate a replica count from ${why || "cpu resource utilization (percentage of request)"}`);
  mine.wanted = [...mine.wanted.filter((w) => w.at > now - STEADY), { at: now, count: best }];
  let next = best;
  if (best > count) next = Math.min(best, Math.max(count * 2, count + 4));
  else {
    next = Math.min(count, Math.max(...mine.wanted.map((w) => w.count)));
    if (next > best) set("AbleToScale", true, "ScaleDownStabilized", "recent recommendations were higher than current one, applying the highest recent recommendation");
  }
  const kept = Math.min(maxReplicas, Math.max(minReplicas, next));
  if (kept < next) set("ScalingLimited", true, "TooManyReplicas", "the desired replica count is more than the maximum replica count");
  else if (kept > next) set("ScalingLimited", true, "TooFewReplicas", "the desired replica count is less than the minimum replica count");
  else set("ScalingLimited", false, "DesiredWithinRange", "the desired count is within the acceptable range");
  if (kept !== count) {
    update(cluster, { ...target, spec: { ...target.spec, replicas: kept } });
    cluster.event(hpa, "Normal", "SuccessfulRescale", `New size: ${kept}; reason: ${kept > count ? `${why} above target` : "All metrics below target"}`, COMPONENT);
    set("AbleToScale", true, "SucceededRescale", `the HPA controller was able to update the target scale to ${kept}`);
  }
  save({ currentMetrics: current, currentReplicas: count, desiredReplicas: kept, ...(kept !== count ? { lastScaleTime: stamp(now) } : {}) });
};

export const autoscalers = (cluster: Cluster): void => cluster.list("HorizontalPodAutoscaler").forEach((h) => sync(cluster, h));
