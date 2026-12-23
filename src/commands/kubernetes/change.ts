/** The commands that change objects that exist: scale, set, label, annotate, patch, edit, rollout, cordon and taint. */
import { chosenEditor, openEditor } from "@/commands/linux/editors";
import { hasScreen } from "@/lib/screen/frame";
import { update } from "@/lib/k8s/api";
import { CAUSE, newReplicaSet, plainTemplate, replicaSetsOf, revisionOf } from "@/lib/k8s/controllers/deployment";
import { revisionsOf } from "@/lib/k8s/controllers/workload";
import { ApiError } from "@/lib/k8s/errors";
import { jsonPatch, mergePatch, strategic } from "@/lib/k8s/merge";
import { fullName, resourceOf } from "@/lib/k8s/resources";
import type { Container, Deployment, KObject, Labels, Loose, PodSpec } from "@/lib/k8s/types";
import { copy, same, stamp } from "@/lib/k8s/util";
import { decode } from "@/lib/k8s/validate";
import type { Running } from "@/lib/process";
import { Context, fail, KubectlError, notSimulated } from "./context";
import { templateText } from "./describe";
import { dryRun } from "./files";
import { align } from "./format";
import { nameOf, report, yamlOf } from "./output";
import { parseObjects, targets } from "./select";

const LOOK = 200;

/** Send a changed object, and say what was done. Errors of the server do not stop the others. */
const send = (ctx: Context, o: KObject, edit: (draft: Loose) => void, done: string, same_?: string): void => {
  const draft = copy(o);
  edit(draft);
  const dry = dryRun(ctx);
  if (same(draft, o)) return same_ === undefined ? undefined : report(ctx, o, same_, dry);
  try {
    report(ctx, dry === "client" ? draft : update(ctx.cluster, draft, { dryRun: dry === "server" }), done, dry);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    ctx.err(e.text);
  }
};

// ---- scale --------------------------------------------------------------------------------

export function* scale(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  const count = flags.number("replicas");
  if (count === undefined || count < 0) return void fail("The --replicas=COUNT flag is required, and COUNT must be greater than or equal to 0\nSee 'kubectl scale -h' for help and examples");
  const current = flags.number("current-replicas") ?? -1;
  const list = targets(ctx, flags.args);
  if (!list.length && !ctx.failed) fail("no objects passed to scale");
  for (const o of list) {
    if (!["Deployment", "ReplicaSet", "StatefulSet", "ReplicationController"].includes(o.kind)) throw new ApiError("NotFound", "the server could not find the requested resource");
    if (current >= 0 && o.spec.replicas !== current) {
      ctx.err(`error: Expected replicas to be ${current}, was ${o.spec.replicas}`);
      continue;
    }
    send(ctx, o, (d) => void (d.spec.replicas = count), "scaled", "scaled");
  }
}

// ---- set ------------------------------------------------------------------------------------

/** Where an object says what its pods are like. */
const podSpecOf = (o: Loose): PodSpec | undefined => (o.kind === "Pod" ? o.spec : o.kind === "CronJob" ? o.spec.jobTemplate.spec.template.spec : o.spec?.template?.spec);

/** The words "KEY=value" and "KEY-" at the end, and what comes before them. */
const splitPairs = (args: string[]) => {
  const at = args.findIndex((a) => a.includes("=") || a.endsWith("-"));
  return at < 0 ? { names: args, pairs: [] } : { names: args.slice(0, at), pairs: args.slice(at) };
};

const fits = (pattern: string, name: string) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(name);

export function* setImage(ctx: Context): Running<number | void> {
  const at = ctx.flags.args.findIndex((a) => a.includes("="));
  const [names, pairs] = at < 0 ? [ctx.flags.args, []] : [ctx.flags.args.slice(0, at), ctx.flags.args.slice(at)];
  if (!pairs.length) return void fail("at least one image update is required");
  const images = pairs.map((p) => p.split(/=(.*)/s) as [string, string]);
  for (const o of targets(ctx, names, "one or more resources must be specified as <resource> <name> or <resource>/<name>")) {
    const spec = podSpecOf(o);
    if (!spec) throw new KubectlError(`the object is not a pod or does not have a pod template: ${o.kind}`);
    const all = [...spec.containers, ...(spec.initContainers ?? [])];
    const lost = images.find(([name]) => name !== "*" && !all.some((c) => c.name === name));
    if (lost) {
      ctx.err(`error: unable to find container named "${lost[0]}"`);
      continue;
    }
    send(ctx, o, (d) => {
      const target = podSpecOf(d)!;
      for (const c of [...target.containers, ...(target.initContainers ?? [])]) for (const [name, image] of images) if (name === "*" || name === c.name) c.image = image;
    }, "image updated");
  }
}

const chosen = (ctx: Context, spec: PodSpec): Container[] => {
  const pattern = ctx.flags.get("containers") ?? "*";
  const found = [...spec.containers, ...(spec.initContainers ?? [])].filter((c) => fits(pattern, c.name));
  if (!found.length) fail(`unable to find container named ${pattern}`);
  return found;
};

export function* setEnv(ctx: Context): Running<number | void> {
  const { flags, cluster } = ctx;
  const { names, pairs } = splitPairs(flags.args);
  const all = [...pairs, ...flags.all("env")];
  const list = targets(ctx, names, "one or more resources must be specified as <resource> <name> or <resource>/<name>");
  const from = flags.get("from");
  const added: Loose[] = [];
  if (from) {
    const [type, name] = from.split("/");
    const kind = /^(cm|configmaps?)$/.test(type) ? "ConfigMap" : /^secrets?$/.test(type) ? "Secret" : fail(`unsupported resource specified in --from: ${type}`);
    const source = cluster.get(kind, ctx.namespace, name);
    const keys = flags.isSet("keys") ? flags.list("keys") : Object.keys(source.data ?? {}).sort();
    for (const key of keys) added.push({ name: `${flags.get("prefix") ?? ""}${key.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}`, valueFrom: { [kind === "ConfigMap" ? "configMapKeyRef" : "secretKeyRef"]: { key, name } } });
  }
  for (const p of all.filter((x) => !x.endsWith("-") || x.includes("="))) {
    const [, name, value] = p.match(/^([^=]+)=(.*)$/s) ?? fail(`environment variables must be of the form KEY=VALUE`);
    added.push({ name, value });
  }
  const gone = all.filter((p) => p.endsWith("-") && !p.includes("=")).map((p) => p.slice(0, -1));
  if (!flags.has("list") && !added.length && !gone.length) fail("at least one environment variable must be provided");
  for (const o of list) {
    const spec = podSpecOf(o);
    if (!spec) throw new KubectlError(`the object is not a pod or does not have a pod template: ${o.kind}`);
    if (flags.has("list")) {
      for (const c of chosen(ctx, spec)) {
        ctx.out(`# ${o.kind} ${o.metadata.name}, container ${c.name}`);
        for (const e of c.env ?? []) {
          const { configMapKeyRef: m, secretKeyRef: s, fieldRef: f } = e.valueFrom ?? {};
          ctx.out(m ? `# ${e.name} from configmap ${m.name}, key ${m.key}` : s ? `# ${e.name} from secret ${s.name}, key ${s.key}` : f ? `# ${e.name} from field path ${f.fieldPath}` : `${e.name}=${e.value ?? ""}`);
        }
      }
      continue;
    }
    send(ctx, o, (d) => {
      for (const c of chosen(ctx, podSpecOf(d)!)) {
        c.env ??= [];
        for (const e of added) {
          const at = c.env.findIndex((x) => x.name === e.name);
          if (at < 0) c.env.push(copy(e));
          else if (flags.isSet("overwrite") && !flags.has("overwrite")) fail(`'${e.name}' already has a value (${c.env[at].value}), and --overwrite is false`);
          else c.env[at] = copy(e);
        }
        c.env = c.env.filter((e) => !gone.includes(e.name));
        if (!c.env.length) delete c.env;
      }
    }, "env updated");
  }
}

export function* setResources(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  if (!flags.isSet("limits") && !flags.isSet("requests")) fail("you must specify an update to requests or limits (in the form of --requests/--limits)");
  const read = (name: string) =>
    flags.isSet(name) ? Object.fromEntries(flags.list(name).map((p) => {
      const [k, v] = p.split("=");
      return v ? [k, v] : fail(`invalid argument syntax ${p}, expected <resource>=<value>`);
    })) : undefined;
  const [limits, requests] = [read("limits"), read("requests")];
  for (const o of targets(ctx, flags.args, "one or more resources must be specified as <resource> <name> or <resource>/<name>")) {
    send(ctx, o, (d) => {
      for (const c of chosen(ctx, podSpecOf(d) ?? fail(`the object is not a pod or does not have a pod template: ${o.kind}`))) {
        const now: Loose = (c.resources = { ...c.resources });
        for (const [what, list] of [["limits", limits], ["requests", requests]] as const) {
          for (const [k, v] of Object.entries(list ?? {})) {
            now[what] = { ...now[what], [k]: v };
            if (v === "0") delete now[what][k];
          }
        }
      }
    }, "resource requirements updated");
  }
}

// ---- label and annotate -------------------------------------------------------------------------

const tag = (field: "labels" | "annotations", one: string, done: string) =>
  function* (ctx: Context): Running<number | void> {
    const { flags } = ctx;
    const { names, pairs } = splitPairs(flags.args);
    if (!pairs.length && !flags.has("list")) return void fail(`at least one ${one} update is required`);
    const added = Object.fromEntries(pairs.filter((p) => p.includes("=")).map((p) => p.split(/=(.*)/s).slice(0, 2)));
    const gone = pairs.filter((p) => !p.includes("=")).map((p) => p.slice(0, -1));
    const both = gone.find((k) => k in added);
    if (both) fail(`can not both modify and remove ${one === "label" ? "a label" : "an annotation"} in the same command`);
    const list = targets(ctx, names, `one or more resources must be specified as <resource> <name> or <resource>/<name>`);
    for (const o of list) {
      const now: Labels = o.metadata[field] ?? {};
      if (flags.has("list")) {
        ctx.out(Object.entries(now).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n"));
        continue;
      }
      const clash = Object.keys(added).filter((k) => k in now && now[k] !== added[k]);
      if (clash.length && !flags.has("overwrite")) {
        ctx.err(field === "labels" ? `error: '${clash[0]}' already has a value (${now[clash[0]]}), and --overwrite is false` : `error: --overwrite is false but found the following declared annotation(s): ${clash.map((k) => `'${k}' already has a value (${now[k]})`).join(", ")}`);
        continue;
      }
      for (const k of gone.filter((g) => !(g in now))) ctx.out(`${one} "${k}" not found.`);
      const removed = gone.some((k) => k in now);
      send(ctx, o, (d) => {
        d.metadata[field] = { ...now, ...added };
        for (const k of gone) delete d.metadata[field][k];
        if (!Object.keys(d.metadata[field]).length) delete d.metadata[field];
      }, field === "labels" && removed && !Object.keys(added).length ? "unlabeled" : done, field === "labels" ? "not labeled" : done);
    }
  };
export const label = tag("labels", "label", "labeled");
export const annotate = tag("annotations", "annotation", "annotated");

// ---- patch and edit ------------------------------------------------------------------------------

export function* patch(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  const type = flags.get("type") ?? "strategic";
  if (!["json", "merge", "strategic"].includes(type)) fail(`--type must be one of [json merge strategic], not "${type}"`);
  if (flags.isSet("subresource")) notSimulated("patch --subresource");
  let text = flags.get("patch");
  const file = flags.get("patch-file");
  if (file) {
    const got = ctx.session.readForRedirect(file);
    text = "error" in got ? fail(`unable to read patch file: open ${file}: ${got.error.toLowerCase()}`) : got.content;
  }
  if (!text) return void fail("must specify --patch or --patch-file containing the contents of the patch");
  let change: Loose;
  try {
    change = /^\s*[[{]/.test(text) ? JSON.parse(text) : parseObjects(text, "patch")[0];
  } catch (e) {
    return void fail(`unable to parse "${text}": ${e instanceof SyntaxError ? `yaml: ${/position|JSON/.test(e.message) ? "did not find expected ',' or '}'" : e.message}` : (e as Error).message}`);
  }
  for (const o of targets(ctx, flags.args)) {
    if (change === null || typeof change !== "object" || Array.isArray(change) !== (type === "json")) throw new ApiError("BadRequest", type === "json" ? "json: cannot unmarshal object into Go value of type jsonpatch.Patch" : "json: cannot unmarshal array into Go value of type map[string]interface {}");
    const dry = dryRun(ctx);
    const next = type === "json" ? jsonPatch(o, change) : type === "merge" ? mergePatch(o, change) : strategic(o, change);
    const bad = decode(next, false);
    if (bad.length) ctx.warn(`Warning: ${bad.map((b) => `unknown field "${b}"`).join(", ")}`);
    const clean = bad.length ? pruned(next, bad) : next;
    if (same(clean, o)) report(ctx, o, "patched (no change)", dry);
    else report(ctx, dry === "client" ? clean : update(ctx.cluster, clean, { dryRun: dry === "server" }), "patched", dry);
  }
}

/** Without the fields the server does not know: it drops them. */
const pruned = (o: Loose, paths: string[]): Loose => {
  const result = copy(o);
  for (const path of paths) {
    const keys = path.match(/[^.[\]]+/g)!;
    const last = keys.pop()!;
    const parent = keys.reduce((x, k) => x?.[k], result);
    if (parent) delete parent[last];
  }
  return result;
};

const EDIT_HEAD = `# Please edit the object below. Lines beginning with a '#' will be ignored,
# and an empty file will abort the edit. If an error occurs while saving this file will be
# reopened with the relevant failures.
#
`;

export function* edit(ctx: Context): Running<number | void> {
  const { session, io, flags } = ctx;
  if (io.in !== null || !hasScreen(io)) return void fail("unable to launch the editor \"vi\"");
  for (const o of targets(ctx, flags.args)) {
    const path = `/tmp/kubectl-edit-${Math.floor(Math.random() * 1e9)}.yaml`;
    const asked = session.envVars.KUBE_EDITOR ?? session.envVars.EDITOR ?? "vi";
    const original = yamlOf(o);
    let content = EDIT_HEAD + original;
    let failed = false;
    try {
      for (;;) {
        if (!session.createFile(path, content)) return void fail(session.problem);
        yield* openEditor(session, chosenEditor(session, asked === "vi" ? "vim" : asked), path);
        const got = session.readForRedirect(path);
        const text = "error" in got ? "" : got.content;
        const plain = text.split("\n").filter((l) => !l.startsWith("#")).join("\n");
        if (plain.trim() === "" || plain.trim() === original.trim() || text === content) {
          if (failed && text === content) {
            ctx.err(`error: Edit cancelled, no valid changes were saved.`);
            return 1;
          }
          ctx.warn(plain.trim() === "" ? "Edit cancelled, saved file was empty." : "Edit cancelled, no changes made.");
          break;
        }
        let problem: string;
        try {
          const [next] = parseObjects(plain, path);
          if (next?.kind !== o.kind || next.metadata?.name !== o.metadata.name) throw new KubectlError(`At least one of apiVersion, kind and name was changed`);
          decode(next);
          update(ctx.cluster, next);
          ctx.out(`${nameOf(o)} edited`);
          break;
        } catch (e) {
          if (!(e instanceof ApiError || e instanceof KubectlError)) throw e;
          problem = e.message;
        }
        failed = true;
        const why = problem.replace(/^The \w+ "[^"]*" is invalid: \n?/, "").replace(/^\* /, "");
        content = `${EDIT_HEAD}# ${fullName(resourceOf(o.kind))} "${o.metadata.name}" was not valid:\n${why.split("\n").map((l) => `# * ${l.replace(/^\* /, "")}`).join("\n")}\n#\n${plain}`;
      }
    } finally {
      session.vfs.remove(path);
    }
  }
}

// ---- rollout -----------------------------------------------------------------------------------------

const rolled = (ctx: Context, kinds = ["Deployment", "DaemonSet", "StatefulSet"]): KObject[] => {
  const list = targets(ctx, ctx.flags.args, "required resource not specified");
  const wrong = list.find((o) => !kinds.includes(o.kind));
  if (wrong) throw new KubectlError(`no ${{ "rollout status": "status viewer", "rollout history": "history viewer", "rollout undo": "rollbacker" }[ctx.flags.command] ?? "kind"} has been implemented for "${wrong.kind}"`);
  return list;
};

/** How a rollout is going. `done` when there is nothing more to wait for. */
const progress = (o: KObject): { text: string; done: boolean } => {
  const { name, generation } = o.metadata;
  const s = o.status ?? {};
  if (o.kind === "Deployment") {
    if ((s.observedGeneration ?? 0) < generation!) return { text: "Waiting for deployment spec update to be observed...", done: false };
    if (s.conditions?.some((c: Loose) => c.reason === "ProgressDeadlineExceeded")) throw new KubectlError(`deployment "${name}" exceeded its progress deadline`);
    const [wanted, updated, total, available] = [o.spec.replicas, s.updatedReplicas ?? 0, s.replicas ?? 0, s.availableReplicas ?? 0];
    if (updated < wanted) return { text: `Waiting for deployment "${name}" rollout to finish: ${updated} out of ${wanted} new replicas have been updated...`, done: false };
    if (total > updated) return { text: `Waiting for deployment "${name}" rollout to finish: ${total - updated} old replicas are pending termination...`, done: false };
    if (available < updated) return { text: `Waiting for deployment "${name}" rollout to finish: ${available} of ${updated} updated replicas are available...`, done: false };
    return { text: `deployment "${name}" successfully rolled out`, done: true };
  }
  if (o.kind === "DaemonSet") {
    const [wanted, updated, available] = [s.desiredNumberScheduled ?? 0, s.updatedNumberScheduled ?? 0, s.numberAvailable ?? 0];
    if (updated < wanted) return { text: `Waiting for daemon set "${name}" rollout to finish: ${updated} out of ${wanted} new pods have been updated...`, done: false };
    if (available < wanted) return { text: `Waiting for daemon set "${name}" rollout to finish: ${available} of ${wanted} updated pods are available...`, done: false };
    return { text: `daemon set "${name}" successfully rolled out`, done: true };
  }
  const [wanted, ready, updated] = [o.spec.replicas, s.readyReplicas ?? 0, s.updatedReplicas ?? 0];
  if (ready < wanted) return { text: `Waiting for ${wanted - ready} pods to be ready...`, done: false };
  if (s.updateRevision !== s.currentRevision) return { text: `waiting for statefulset rolling update to complete ${updated} pods at revision ${s.updateRevision}...`, done: false };
  return { text: `statefulset rolling update complete ${s.currentReplicas ?? wanted} pods at revision ${s.currentRevision}...`, done: true };
};

export function* rolloutStatus(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  const limit = flags.duration("timeout") ? Date.now() + flags.duration("timeout")! : Infinity;
  for (const o of rolled(ctx)) {
    let last = "";
    for (;;) {
      const now = ctx.cluster.get(o.kind, o.metadata.namespace, o.metadata.name);
      const { text, done } = progress(now);
      if (text !== last) ctx.out(text);
      last = text;
      if (done || (flags.isSet("watch") && !flags.has("watch"))) break;
      if (Date.now() > limit) return void fail("timed out waiting for the condition");
      yield { wait: LOOK };
    }
  }
}

/** The versions an object went through: number, template, and why. */
const versions = (ctx: Context, o: KObject): { revision: number; template: Loose; cause?: string }[] =>
  o.kind === "Deployment"
    ? replicaSetsOf(ctx.cluster, o as Deployment).map((rs) => ({ revision: revisionOf(rs), template: plainTemplate(rs), cause: rs.metadata.annotations?.[CAUSE] }))
    : revisionsOf(ctx.cluster, o).map((r) => ({ revision: r.revision, template: r.data.spec.template, cause: r.metadata.annotations?.[CAUSE] }));

export function* rolloutHistory(ctx: Context): Running<number | void> {
  const wanted = ctx.flags.number("revision") ?? 0;
  for (const o of rolled(ctx)) {
    const all = versions(ctx, o);
    if (wanted) {
      const found = all.find((v) => v.revision === wanted) ?? fail(`unable to find the specified revision`);
      ctx.out(align(`${nameOf(o)} with revision #${wanted}\n${templateText({ ...found.template, metadata: { ...found.template.metadata, ...(found.cause ? { annotations: { ...found.template.metadata?.annotations, [CAUSE]: found.cause } } : {}) } })}`));
    } else ctx.out(`${nameOf(o)} \n${all.length ? align(`REVISION\tCHANGE-CAUSE\n${all.map((v) => `${v.revision}\t${v.cause ?? "<none>"}`).join("\n")}\n`) : "No rollout history found."}\n`);
  }
}

export function* rolloutUndo(ctx: Context): Running<number | void> {
  const to = ctx.flags.number("to-revision") ?? 0;
  for (const o of rolled(ctx)) {
    if (o.spec.paused) throw new KubectlError(`you cannot rollback a paused deployment; resume it first with 'kubectl rollout resume' and try again`);
    const all = versions(ctx, o);
    const current = o.kind === "Deployment" ? newReplicaSet(replicaSetsOf(ctx.cluster, o as Deployment), o as Deployment) : undefined;
    const now = current ? revisionOf(current) : all[all.length - 1]?.revision;
    const found = to ? all.find((v) => v.revision === to) : all.filter((v) => v.revision !== now).pop();
    if (!found) throw new KubectlError(to ? `unable to find specified revision ${to} in history` : `no rollout history found for ${o.kind.toLowerCase()} "${o.metadata.name}"`);
    if (found.revision === now) {
      ctx.out(`${nameOf(o)} skipped rollback (current template already matches revision ${found.revision})`);
      continue;
    }
    send(ctx, o, (d) => {
      d.spec.template = copy(found.template);
      if (found.cause) d.metadata.annotations = { ...d.metadata.annotations, [CAUSE]: found.cause };
    }, "rolled back", `skipped rollback (current template already matches revision ${found.revision})`);
  }
}

export function* rolloutRestart(ctx: Context): Running<number | void> {
  for (const o of rolled(ctx)) {
    if (o.spec.paused) {
      ctx.err(`error: ${fullName(resourceOf(o.kind))} "${o.metadata.name}" can't restart paused deployment (run rollout resume first)`);
      continue;
    }
    send(ctx, o, (d) => void (d.spec.template.metadata = { ...d.spec.template.metadata, annotations: { ...d.spec.template.metadata?.annotations, "kubectl.kubernetes.io/restartedAt": stamp(ctx.now()) } }), "restarted", "restarted");
  }
}

const pausing = (paused: boolean) =>
  function* (ctx: Context): Running<number | void> {
    for (const o of targets(ctx, ctx.flags.args, "required resource not specified")) {
      if (o.kind !== "Deployment") throw new KubectlError(`${fullName(resourceOf(o.kind))} "${o.metadata.name}" ${paused ? "pausing" : "resuming"} is not supported`);
      if (!!o.spec.paused === paused) {
        ctx.err(`error: ${fullName(resourceOf(o.kind))} "${o.metadata.name}" is ${paused ? "already" : "not"} paused`);
        continue;
      }
      send(ctx, o, (d) => {
        if (paused) d.spec.paused = true;
        else delete d.spec.paused;
      }, paused ? "paused" : "resumed");
    }
  };
export const rolloutPause = pausing(true);
export const rolloutResume = pausing(false);

// ---- nodes --------------------------------------------------------------------------------------------

const cordoning = (on: boolean) =>
  function* (ctx: Context): Running<number | void> {
    if (!ctx.flags.args.length) return void fail(`you must provide one or more nodes to ${on ? "cordon" : "uncordon"}\nSee 'kubectl ${on ? "cordon" : "uncordon"} -h' for help and examples`);
    for (const name of ctx.flags.args) {
      const node = ctx.cluster.get("Node", undefined, name.replace(/^nodes?\//, ""));
      const word = on ? "cordoned" : "uncordoned";
      send(ctx, node, (d) => {
        if (on) d.spec.unschedulable = true;
        else delete d.spec.unschedulable;
      }, word, `already ${word}`);
    }
  };
export const cordon = cordoning(true);
export const uncordon = cordoning(false);

export function* taint(ctx: Context): Running<number | void> {
  const [type, ...rest] = ctx.flags.args;
  if (!type || !/^(no|nodes?)$/.test(type)) return void fail(type ? `invalid resource type ${type}, only node(s) is supported` : "one or more resources must be specified as <resource> <name>");
  const names = rest.filter((w) => !/[=:]|-$/.test(w));
  const specs = rest.filter((w) => /[=:]|-$/.test(w) && !ctx.cluster.find("Node", undefined, w));
  if (!specs.length) return void fail("at least one taint update is required");
  const EFFECTS = ["NoSchedule", "PreferNoSchedule", "NoExecute"];
  const changes = specs.map((s) => {
    const [, key, value, effect, minus] = s.match(/^([^=:]+?)(?:=([^:]*))?(?::(\w+))?(-?)$/) ?? fail(`invalid taint spec: ${s}`);
    if ((effect && !EFFECTS.includes(effect)) || (!minus && !effect)) fail(effect ? `invalid taint effect: ${effect}, unsupported taint effect` : `invalid taint spec: ${s}`);
    return { key, value: value || undefined, effect, gone: !!minus };
  });
  const nodes = ctx.flags.has("all") ? ctx.cluster.list("Node") : names.map((n) => ctx.cluster.get("Node", undefined, n));
  for (const node of nodes) {
    const now: Loose[] = node.spec.taints ?? [];
    for (const c of changes) {
      const old = now.some((t) => t.key === c.key && (!c.effect || t.effect === c.effect));
      if (c.gone && !old) throw new KubectlError(`taint "${c.key}${c.effect ? `:${c.effect}` : ""}" not found`);
      if (!c.gone && old && !ctx.flags.has("overwrite")) throw new KubectlError(`node ${node.metadata.name} already has ${c.key} taint(s) with same effect(s) and --overwrite is false`);
    }
    send(ctx, node, (d) => {
      let taints = now.filter((t) => !changes.some((c) => c.key === t.key && (!c.effect || c.effect === t.effect)));
      taints = [...taints, ...changes.filter((c) => !c.gone).map(({ key, value, effect }) => ({ effect, key, ...(value ? { value } : {}) }))];
      if (taints.length) d.spec.taints = taints;
      else delete d.spec.taints;
    }, changes.every((c) => c.gone) ? "untainted" : "tainted");
  }
}

