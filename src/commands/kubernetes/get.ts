/** `kubectl get`, with its watch, and `kubectl events`. */
import type { KObject } from "@/lib/k8s/types";
import type { Running } from "@/lib/process";
import { Context, fail, KubectlError } from "./context";
import { tableOf } from "./format";
import { valuesAt } from "./jsonpath";
import { isTable, printObjects } from "./output";
import { filterOf, findObjects, Found, readFiles, readTargets } from "./select";
import { headerFor, lastSeen, rowFor, TableOptions } from "./tables";

/** How often a watch looks for what is new. */
const LOOK = 200;

const NOTHING = `You must specify the type of resource to get. Use "kubectl api-resources" for a complete list of supported resources.

error: Required resource not specified.
Use "kubectl explain <resource>" for a detailed description of that resource (e.g. kubectl explain pods).
See 'kubectl get -h' for help and examples`;

/** 9 comes before 10, also inside names: --sort-by=.metadata.name is by letters, but amounts and dates are by value. */
const compare = (a: unknown, b: unknown): number => {
  if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? -1 : 1;
  return typeof a === "number" && typeof b === "number" ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
};

const sortBy = (items: KObject[], path: string): KObject[] => {
  if (items.length && items.every((o) => valuesAt(path, o)[0] === undefined)) fail(`couldn't find any field with path "${path.startsWith("{") ? path : `{${path.startsWith(".") ? path : `.${path}`}}`}" in the list of objects`);
  return [...items].sort((a, b) => compare(valuesAt(path, a)[0], valuesAt(path, b)[0]));
};

const nothingFound = (ctx: Context, found: Found) => {
  if (ctx.flags.has("ignore-not-found")) return;
  ctx.warn(ctx.flags.has("all-namespaces") || found.kinds.every((k) => !k.namespaced) ? "No resources found" : `No resources found in ${ctx.namespace} namespace.`);
};

export function* get(ctx: Context): Running<number | void> {
  const { flags, cluster } = ctx;
  const output = flags.get("output");
  if (flags.args.length === 0 && !flags.isSet("filename")) throw new KubectlError(NOTHING, undefined, true);
  const { version } = cluster;
  let found: Found;
  if (flags.isSet("filename")) {
    const objects = readFiles(ctx, "get").flatMap(({ object: o }) => {
      const live = cluster.find(o.kind, o.metadata.namespace, o.metadata.name);
      if (!live) ctx.err(`Error from server (NotFound): ${o.kind.toLowerCase()}s "${o.metadata.name}" not found`);
      return live ? [live] : [];
    });
    found = { objects, single: objects.length === 1, kinds: [] };
  } else found = findObjects(ctx, flags.args, { missing: (e) => void (flags.has("ignore-not-found") || ctx.err(e.text)) });
  let { objects } = found;
  const sort = flags.get("sort-by");
  if (sort) objects = sortBy(objects, sort);
  const header = !flags.has("no-headers");
  const watch = flags.has("watch") || flags.has("watch-only");
  if (watch && flags.args.length && new Set(readTargets(flags.args).wanted.map((w) => w.resource.kind)).size > 1) throw new KubectlError("you may only specify a single resource type");

  if (!isTable(output)) {
    if (!flags.has("watch-only") && (objects.length > 0 || !found.single)) printObjects(ctx, output!, objects, found.single, { header });
    if (!watch) return;
  }

  const kinds = [...new Set(objects.map((o) => o.kind))];
  const several = kinds.length > 1 || (flags.args[0]?.split(",").length ?? 0) > 1 || flags.args[0] === "all" || flags.args.some((a) => a.includes("/")) && new Set(flags.args.map((a) => a.split("/")[0])).size > 1;
  const options: TableOptions = { wide: output === "wide", namespaces: flags.has("all-namespaces"), kinds: several || flags.has("show-kind"), labels: flags.has("show-labels"), columns: flags.list("label-columns") };
  const row = (o: KObject) => rowFor(o, { ...options, namespaces: options.namespaces && o.metadata.namespace !== undefined }, ctx.now(), cluster);
  const widths: number[] = [];
  if (isTable(output) && !flags.has("watch-only")) {
    if (objects.length === 0 && !ctx.failed && !watch) nothingFound(ctx, found);
    kinds.forEach((kind, i) => {
      const some = objects.filter((o) => o.kind === kind);
      if (i > 0) ctx.out("");
      ctx.out(tableOf(header ? headerFor(kind, { ...options, namespaces: options.namespaces && some[0].metadata.namespace !== undefined }) : null, some.map(row), widths));
      if (!watch) widths.length = 0;
    });
  }
  if (!watch || ctx.failed) return;

  const kind = readTargets(flags.args).wanted[0].resource;
  const names = readTargets(flags.args).wanted.map((w) => w.name).filter((n) => n !== undefined);
  const fits = filterOf(ctx);
  const mine = (o: KObject) => o.kind === kind.kind && fits(o) && (!names.length || names.includes(o.metadata.name)) && (flags.has("all-namespaces") || !kind.namespaced || o.metadata.namespace === ctx.namespace);
  let headed = objects.length > 0 || !header;
  let seen = version;
  for (;;) {
    yield { wait: LOOK };
    for (const change of cluster.since(seen)) {
      seen = change.version;
      if (!mine(change.object)) continue;
      if (!isTable(output)) printObjects(ctx, output!, [change.object], true);
      else {
        ctx.out(tableOf(headed ? null : headerFor(kind.kind, options), [row(change.object)], widths));
        headed = true;
      }
    }
  }
}

/** Events, the oldest first. */
export function* events(ctx: Context): Running<number | void> {
  const { flags, cluster } = ctx;
  const everywhere = flags.has("all-namespaces");
  const types = flags.list("types").map((t) => t.toLowerCase());
  const [about] = flags.get("for") ? readTargets([flags.get("for")!]).wanted : [];
  if (about && !about.name) fail("--for must be in resource/name form");
  const mine = (o: KObject) => o.kind === "Event" && (everywhere || o.metadata.namespace === ctx.namespace) && (!types.length || types.includes(o.type.toLowerCase())) && (!about || (o.involvedObject.kind === about.resource.kind && o.involvedObject.name === about.name));
  const { version } = cluster;
  const list = cluster.list("Event").filter(mine).sort((a, b) => (a.lastTimestamp < b.lastTimestamp ? -1 : a.lastTimestamp > b.lastTimestamp ? 1 : Number(a.metadata.resourceVersion) - Number(b.metadata.resourceVersion)));
  const output = flags.get("output");
  if (output) return printObjects(ctx, output, list, false);
  const row = (e: KObject) => [...(everywhere ? [e.metadata.namespace!] : []), lastSeen(e, ctx.now()), e.type, e.reason, `${e.involvedObject.kind}/${e.involvedObject.name}`, e.message.trim()];
  const widths: number[] = [];
  const head = flags.has("no-headers") ? null : [...(everywhere ? ["NAMESPACE"] : []), "LAST SEEN", "TYPE", "REASON", "OBJECT", "MESSAGE"];
  if (list.length === 0 && !flags.has("watch")) return ctx.warn(everywhere ? "No events found." : `No events found in ${ctx.namespace} namespace.`);
  ctx.out(tableOf(head, list.map(row), widths));
  if (!flags.has("watch")) return;
  let seen = version;
  for (;;) {
    yield { wait: LOOK };
    for (const change of cluster.since(seen)) {
      seen = change.version;
      if (change.type !== "DELETED" && mine(change.object)) ctx.out(tableOf(null, [row(change.object)], widths));
    }
  }
}

