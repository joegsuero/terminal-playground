/** `kubectl drain`: empty a node before working on it. */
import { evict } from "@/lib/k8s/controllers/budget";
import { isOver } from "@/lib/k8s/controllers/workload";
import { remove } from "@/lib/k8s/api";
import { ApiError } from "@/lib/k8s/errors";
import type { KObject, Pod } from "@/lib/k8s/types";
import { matches, ownerOf, parseSelector } from "@/lib/k8s/util";
import type { Running } from "@/lib/process";
import { cordon } from "./change";
import { Context, fail } from "./context";
import { dryRun } from "./files";

const LOOK = 200;
/** How long until it tries again a pod that a budget holds. */
const AGAIN = 5_000;

const full = (p: Pod) => `${p.metadata.namespace}/${p.metadata.name}`;

/** Which pods go, and what has to be said, or has to be allowed, about the others. */
const sortOut = (ctx: Context, pods: Pod[]) => {
  const { flags } = ctx;
  const problems = new Map<string, string[]>();
  const warnings = new Map<string, string[]>();
  const add = (to: Map<string, string[]>, text: string, pod: Pod) => void to.set(text, [...(to.get(text) ?? []), full(pod)]);
  const going = pods.filter((p) => {
    const owner = ownerOf(p);
    if (owner?.kind === "DaemonSet") {
      if (flags.has("ignore-daemonsets")) add(warnings, "ignoring DaemonSet-managed Pods", p);
      else add(problems, "cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore)", p);
      return false;
    }
    // The node itself keeps the parts of the control plane.
    if (owner?.kind === "Node") return false;
    if (isOver(p)) return true;
    if (p.spec!.volumes?.some((v) => v.emptyDir)) {
      if (!flags.has("delete-emptydir-data")) add(problems, "cannot delete Pods with local storage (use --delete-emptydir-data to override)", p);
      else add(warnings, "deleting Pods with local storage", p);
    }
    if (!owner) {
      if (!flags.has("force")) add(problems, "cannot delete Pods that declare no controller (use --force to override)", p);
      else add(warnings, "deleting Pods that declare no controller", p);
    }
    return true;
  });
  const text = (map: Map<string, string[]>) => [...map].map(([what, names]) => `${what}: ${names.join(", ")}`);
  return { going, problems: text(problems), warnings: text(warnings) };
};

/** Take them away one after the other, and wait until they are gone. Returns what went wrong. */
function* empty(ctx: Context, pods: Pod[]): Running<string | null> {
  const { cluster, flags } = ctx;
  const given = flags.number("grace-period") ?? -1;
  const grace = given < 0 ? undefined : given;
  const patience = flags.duration("timeout") || Infinity;
  const until = Date.now() + patience;
  let left = pods.map((pod) => ({ pod, due: 0, going: false }));
  while (left.length > 0) {
    for (const item of left.filter((x) => !x.going && x.due <= Date.now())) {
      const { name, namespace } = item.pod.metadata;
      ctx.out(`evicting pod ${full(item.pod)}`);
      try {
        if (flags.has("disable-eviction")) remove(cluster, item.pod, { grace });
        else evict(cluster, item.pod, grace);
        item.going = true;
      } catch (e) {
        if (!(e instanceof ApiError) || e.reason !== "TooManyRequests") throw e;
        ctx.warn(`error when evicting pods/"${name}" -n "${namespace}" (will retry after 5s): ${e.message}`);
        item.due = Date.now() + AGAIN;
      }
    }
    left = left.filter(({ pod }) => {
      if (cluster.byUid("Pod", pod.metadata.uid!)) return true;
      ctx.out(`pod/${pod.metadata.name} ${flags.has("disable-eviction") ? "deleted" : "evicted"}`);
      return false;
    });
    if (left.length > 0 && Date.now() >= until) return `global timeout reached: ${flags.get("timeout")}`;
    if (left.length > 0) yield { wait: LOOK };
  }
  return null;
}

export function* drain(ctx: Context): Running<number | void> {
  const { flags, cluster } = ctx;
  if (!flags.args.length && !flags.get("selector")) return void fail("USAGE: drain NODE [flags]\nSee 'kubectl drain -h' for help and examples");
  const nodes: KObject[] = flags.args.length ? flags.args.map((n) => cluster.get("Node", undefined, n.replace(/^nodes?\//, ""))) : cluster.list("Node", undefined, { matchExpressions: parseSelector(flags.get("selector")!) ?? [] });
  const only = parseSelector(flags.get("pod-selector") ?? "") ?? [];
  flags.args.splice(0, flags.args.length, ...nodes.map((n) => n.metadata.name));
  yield* cordon(ctx);
  for (const { metadata: { name } } of nodes) {
    const pods = cluster.list<Pod>("Pod").filter((p) => p.spec!.nodeName === name && matches({ matchExpressions: only }, p.metadata.labels)).sort((a, b) => (full(a) < full(b) ? -1 : 1));
    const { going, problems, warnings } = sortOut(ctx, pods);
    if (warnings.length && !problems.length) ctx.warn(`Warning: ${warnings.join("; ")}`);
    if (dryRun(ctx)) {
      for (const p of problems.length ? [] : going) ctx.out(`evicting pod ${full(p)} (dry run)`);
      if (!problems.length) ctx.out(`node/${name} drained (dry run)`);
    }
    const trouble = problems.length ? problems : dryRun(ctx) ? null : yield* empty(ctx, going);
    if (trouble === null) {
      if (!dryRun(ctx)) ctx.out(`node/${name} drained`);
      continue;
    }
    const all = [trouble].flat();
    ctx.err(`error: unable to drain node "${name}" due to error: ${all.length > 1 ? `[${all.join(", ")}]` : all[0]}, continuing command...\nThere are pending nodes to be drained:\n ${name}\n${all.join("\n")}`);
  }
}
