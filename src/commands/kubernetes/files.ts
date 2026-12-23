/** What works with manifests: create -f, apply, replace, diff and delete. */
import { diffLines } from "@/commands/linux/diff";
import { create, remove, update } from "@/lib/k8s/api";
import { ApiError } from "@/lib/k8s/errors";
import { threeWay } from "@/lib/k8s/merge";
import { apiVersionOf, fullName, resourceOf, shownKind } from "@/lib/k8s/resources";
import type { KObject, Loose } from "@/lib/k8s/types";
import { copy, same } from "@/lib/k8s/util";
import { decode } from "@/lib/k8s/validate";
import type { Running } from "@/lib/process";
import { Context, fail, KubectlError, notSimulated } from "./context";
import { nameOf, report, sorted, yamlOf } from "./output";
import { findObjects, Manifest, readFiles, readTargets } from "./select";

export const LAST_APPLIED = "kubectl.kubernetes.io/last-applied-configuration";
const LOOK = 200;

/** What --dry-run asks for. */
export const dryRun = (ctx: Context): "client" | "server" | undefined => {
  const value = ctx.flags.get("dry-run");
  if (value === undefined || value === "none" || value === "false") return undefined;
  if (value === "" || value === "true") {
    ctx.warn(`W${new Date().toISOString().slice(5, 10).replace("-", "")} ${new Date().toISOString().slice(11, 23)}000    4242 helpers.go:731] --dry-run is deprecated and can be replaced with --dry-run=client.`);
    return "client";
  }
  return value === "client" || value === "server" ? value : fail(`Invalid dry-run value (${value}). Must be "none", "server", or "client".`);
};

const strict = (ctx: Context) => !/^(false|ignore|warn)$/.test(ctx.flags.get("validate") ?? "");

/** An object that was taken from a cluster, with what the server wrote in it. */
const checkNew = (o: KObject, source?: string): void => {
  if (o.metadata.resourceVersion) throw new ApiError("Invalid", `Error from server: ${source ? `error when creating "${source}": ` : ""}resourceVersion should not be set on objects to be created`);
};

/** An error of the server about one file, with what was being done. */
export const tell = (ctx: Context, e: unknown, doing: string, source: string): void => {
  if (!(e instanceof ApiError)) throw e;
  ctx.err(e.reason === "Invalid" ? e.text : `Error from server (${e.reason}): error when ${doing} "${source}": ${e.message}`);
};

/** What the manifest said, for the next `apply` to know what was taken out of it. */
const lastApplied = (o: KObject): string => {
  const { [LAST_APPLIED]: _, ...annotations } = o.metadata.annotations ?? {};
  return `${JSON.stringify(sorted({ ...o, metadata: { ...o.metadata, annotations } }))}\n`;
};
const annotated = (o: KObject): KObject => ({ ...o, metadata: { ...o.metadata, annotations: { ...o.metadata.annotations, [LAST_APPLIED]: lastApplied(o) } } });

const live = (ctx: Context, o: KObject) => (o.metadata.name ? ctx.cluster.find(o.kind, o.metadata.namespace, o.metadata.name) : undefined);

/** Only the fields that are not the same: what goes in the patch. */
const changed = (wanted: Loose, now: Loose): Loose =>
  Object.fromEntries(Object.entries(wanted).filter(([k, v]) => !same(v, now?.[k])).map(([k, v]) => [k, v && typeof v === "object" && !Array.isArray(v) && now?.[k] ? changed(v, now[k]) : v]));

export const createObject = (ctx: Context, o: KObject, source?: string): KObject | undefined => {
  const dry = dryRun(ctx);
  try {
    decode(o, strict(ctx));
    const r = resourceOf(o.kind);
    if (dry !== "client") {
      ctx.checkAccess("create", r, r.namespaced ? o.metadata.namespace ?? ctx.namespace : undefined);
      checkNew(o, source);
    }
    const made = ctx.flags.has("save-config") ? annotated(o) : o;
    const result = dry === "client" ? made : create(ctx.cluster, made, { dryRun: dry === "server" });
    report(ctx, result, "created", dry);
    return result;
  } catch (e) {
    if (source) tell(ctx, e, "creating", source);
    else throw e;
  }
};

export function* createFiles(ctx: Context): Running<number | void> {
  if (ctx.flags.has("edit")) notSimulated("create --edit");
  for (const { object, source } of readFiles(ctx, "create")) createObject(ctx, object, source);
}

const applyOne = (ctx: Context, { object: o, source }: Manifest): void => {
  const dry = dryRun(ctx);
  if (!o.metadata.name) throw new KubectlError(`from ${o.metadata.generateName ?? ""}: cannot use generate name with apply`);
  const now = live(ctx, o);
  const wanted = annotated(o);
  if (!now) {
    try {
      decode(o, strict(ctx));
      if (dry !== "client") checkNew(o, source);
      report(ctx, dry === "client" ? wanted : create(ctx.cluster, wanted, { dryRun: dry === "server" }), "created", dry);
    } catch (e) {
      tell(ctx, e, "creating", source);
    }
    return;
  }
  const before = now.metadata.annotations?.[LAST_APPLIED];
  if (!before) ctx.warn(`Warning: resource ${fullName(resourceOf(o.kind)).split(".")[0]}/${o.metadata.name} is missing the ${LAST_APPLIED} annotation which is required by kubectl apply. kubectl apply should only be used on resources created declaratively by either kubectl create --save-config or kubectl apply. The missing annotation will be patched automatically.`);
  try {
    let bad: string[] = [];
    try {
      bad = decode(o, false);
    } catch (e) {
      return tell(ctx, e, "patching", source);
    }
    if (bad.length && strict(ctx)) throw new ApiError("Invalid", `The request is invalid: patch: Invalid value: "${JSON.stringify(sorted(changed(wanted, now))).replace(/[\\"]/g, "\\$&")}": strict decoding error: ${bad.map((b) => `unknown field "${b}"`).join(", ")}`);
    // A Secret keeps what stringData said as data.
    const base = o.kind === "Secret" && o.stringData ? { ...now, stringData: {} } : now;
    const merged = threeWay(before ? JSON.parse(before) : undefined, wanted, base) as KObject;
    merged.apiVersion = now.apiVersion;
    if (same(merged, now) || same(update(ctx.cluster, merged, { dryRun: true }), now)) return report(ctx, now, "unchanged", dry);
    report(ctx, dry === "client" ? merged : update(ctx.cluster, merged, { dryRun: dry === "server" }), "configured", dry);
  } catch (e) {
    tell(ctx, e, "applying patch to", source);
  }
};

export function* apply(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  for (const f of ["prune", "server-side"]) if (flags.has(f)) notSimulated(`apply --${f}`);
  if (flags.args.length) fail(`Unexpected args: [${flags.args.join(" ")}]\nSee 'kubectl apply -h' for help and examples`);
  for (const m of readFiles(ctx, "apply")) applyOne(ctx, m);
}

export function* replace(ctx: Context): Running<number | void> {
  const files = readFiles(ctx, "replace");
  const dry = dryRun(ctx);
  if (ctx.flags.has("force")) {
    const old = files.map((m) => live(ctx, m.object)).filter((o) => o !== undefined);
    yield* deleteObjects(ctx, old, { grace: ctx.flags.number("grace-period") ?? 0, wait: true });
    for (const { object, source } of files) {
      try {
        decode(object, strict(ctx));
        report(ctx, create(ctx.cluster, object), "replaced");
      } catch (e) {
        tell(ctx, e, "replacing", source);
      }
    }
    return;
  }
  for (const { object: o, source } of files) {
    try {
      decode(o, strict(ctx));
      const now = ctx.cluster.get(o.kind, o.metadata.namespace, o.metadata.name);
      // The address of a service is not in most manifests.
      if (o.kind === "Service") o.spec = { clusterIP: now.spec.clusterIP, ...o.spec };
      report(ctx, dry === "client" ? o : update(ctx.cluster, ctx.flags.has("save-config") ? annotated(o) : o, { dryRun: dry === "server" }), "replaced", dry);
    } catch (e) {
      tell(ctx, e, "replacing", source);
    }
  }
}

export function* diff(ctx: Context): Running<number | void> {
  let different = false;
  for (const { object: o, source } of readFiles(ctx, "diff")) {
    try {
      decode(o);
      const now = live(ctx, o);
      const before = now?.metadata.annotations?.[LAST_APPLIED];
      const next = now ? update(ctx.cluster, threeWay(before ? JSON.parse(before) : undefined, annotated(o), now) as KObject, { dryRun: true }) : create(ctx.cluster, o, { dryRun: true });
      const show = (x: KObject | undefined) => {
        if (!x) return "";
        const clean = copy(x);
        delete clean.metadata.annotations?.[LAST_APPLIED];
        if (clean.metadata.annotations && !Object.keys(clean.metadata.annotations).length) delete clean.metadata.annotations;
        if (now && x !== now && !same(now.spec, x.spec) && clean.metadata.generation) clean.metadata.generation++;
        return yamlOf(clean);
      };
      const [a, b] = [show(now), show(next)];
      if (a === b) continue;
      different = true;
      const file = `${apiVersionOf(resourceOf(o.kind)).replace("/", ".")}.${o.kind}.${o.metadata.namespace ?? ""}.${o.metadata.name}`;
      const [from, to] = [`/tmp/LIVE-2026/${file}`, `/tmp/MERGED-2026/${file}`];
      ctx.out(`diff -u -N ${from} ${to}\n--- ${from}\n+++ ${to}`);
      ctx.raw(diffLines(a, b));
    } catch (e) {
      tell(ctx, e, "patching", source);
    }
  }
  return ctx.failed ? 2 : different ? 1 : 0;
}

// ---- delete ----------------------------------------------------------------------------

interface DeleteOptions {
  grace?: number;
  wait: boolean;
  orphan?: boolean;
  force?: boolean;
  dry?: string;
  timeout?: number;
  short?: boolean;
}

/** Delete them, say so, and wait until they are gone. */
export function* deleteObjects(ctx: Context, objects: KObject[], o: DeleteOptions): Running<void> {
  const done: KObject[] = [];
  for (const object of objects) {
    const kind = shownKind(resourceOf(object.kind));
    if (!o.dry) {
      try {
        remove(ctx.cluster, object, { grace: o.grace, orphan: o.orphan });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        ctx.err(e.text);
        continue;
      }
    }
    done.push(object);
    if (o.short) ctx.out(nameOf(object));
    else ctx.out(`${kind} "${object.metadata.name}" ${o.force ? "force " : ""}deleted${o.dry ? ` (${o.dry === "server" ? "server " : ""}dry run)` : ""}`);
  }
  if (!o.wait || o.dry) return;
  const limit = o.timeout ? Date.now() + o.timeout : Infinity;
  for (const object of done) {
    while (ctx.cluster.find(object.kind, object.metadata.namespace, object.metadata.name)?.metadata.uid === object.metadata.uid) {
      if (Date.now() > limit) throw new KubectlError(`timed out waiting for the condition on ${fullName(resourceOf(object.kind)).split(".")[0]}/${object.metadata.name}`);
      yield { wait: LOOK };
    }
  }
}

export function* del(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  let grace = flags.number("grace-period");
  const force = flags.has("force");
  if (grace !== undefined && grace < 0) grace = undefined;
  if (flags.has("now")) {
    if (grace !== undefined) fail("--now and --grace-period cannot be specified together");
    grace = 1;
  }
  if (force && grace) fail("--force and --grace-period greater than 0 cannot be specified together");
  if (!force && grace === 0) grace = 1;
  if (force) grace = 0;
  const cascade = flags.get("cascade") ?? "background";
  if (!["background", "orphan", "foreground", "true", "false", ""].includes(cascade)) fail(`invalid cascade value (${cascade}). Must be "background", "foreground", or "orphan"`);

  let objects: KObject[];
  if (flags.isSet("filename") || flags.isSet("kustomize")) {
    if (flags.args.length) fail("when paths, URLs, or stdin is provided as input, you may not specify resource arguments as well");
    objects = readFiles(ctx, "delete").flatMap(({ object: o, source }) => {
      const now = live(ctx, o);
      if (!now && !flags.has("ignore-not-found")) ctx.err(`Error from server (NotFound): error when deleting "${source}": ${fullName(resourceOf(o.kind))} "${o.metadata.name}" not found`);
      return now ? [now] : [];
    });
  } else {
    if (flags.args.length === 0) return void fail("You must provide one or more resources by argument or filename.\nExample resource specifications include:\n   '-f rsrc.yaml'\n   '--filename=rsrc.json'\n   '<resource> <name>'\n   '<resource>'");
    const { wanted } = readTargets(flags.args);
    const named = wanted.some((w) => w.name);
    if (flags.has("all") && named) fail("name cannot be provided when --all is specified");
    if (flags.has("all") && flags.get("selector")) fail("setting 'all' parameter but found a non empty selector");
    if (!named && !flags.has("all") && !flags.get("selector") && !flags.get("field-selector")) fail("resource(s) were provided, but no name was specified");
    objects = findObjects(ctx, flags.args, { missing: (e) => void (flags.has("ignore-not-found") || ctx.err(e.text)) }).objects;
    if (objects.length === 0) return ctx.failed || named ? undefined : ctx.warn("No resources found");
  }
  if (flags.has("interactive")) {
    ctx.out(`You are about to delete the following ${objects.length} resource(s):\n${objects.map(nameOf).join("\n")}`);
    const answer = yield { ask: { prompt: "Do you want to continue? (y/n): " } };
    if (!/^y(es)?$/i.test(answer?.trim() ?? "")) return ctx.out("deletion is cancelled");
  }
  if (force) ctx.warn("Warning: Immediate deletion does not wait for confirmation that the running resource has been terminated. The resource may continue to run on the cluster indefinitely.");
  yield* deleteObjects(ctx, objects, { grace, force, orphan: cascade === "orphan" || cascade === "false", wait: !flags.isSet("wait") || flags.has("wait"), dry: dryRun(ctx), timeout: flags.duration("timeout"), short: flags.get("output") === "name" });
}

