/** The commands that only tell something: explain, api-resources, version, cluster-info, config, top, wait and auth. */
import { podUsage } from "@/lib/k8s/metrics";
import { ApiError } from "@/lib/k8s/errors";
import { apiVersionOf, findResource, Resource, RESOURCES } from "@/lib/k8s/resources";
import { Field, headerOf, itemType, Type, typeNamed } from "@/lib/k8s/schema";
import { VERSION } from "@/lib/k8s/system";
import type { KObject, Loose, Pod } from "@/lib/k8s/types";
import { amount } from "@/lib/k8s/util";
import type { Running } from "@/lib/process";
import { configPath, Context, fail, KubectlError, writeConfig } from "./context";
import { tableOf } from "./format";
import { valuesAt } from "./jsonpath";
import { isTable, jsonOf, nameOf, printObjects, yamlOf } from "./output";
import { groupsOf, may, Rule, rulesFor } from "@/lib/k8s/rbac";
import { filterOf, findObjects, readFiles, readTargets, resourceText } from "./select";
import { ageOf } from "./tables";

const LOOK = 200;

// ---- explain ------------------------------------------------------------------------------

/** Lines of at most this many characters, as kubectl folds them. */
const fold = (text: string, indent: string, width = 80): string => {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + word.length + 1 > width - indent.length) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return [...lines, line].map((l) => indent + l).join("\n");
};

const fieldLine = (f: Field, indent: string) => `${indent}${f.name}\t<${f.type}>${f.required ? " -required-" : ""}\n`;
const fieldText = (f: Field) => `${fieldLine(f, "  ")}${f.values ? `  enum: ${f.values.join(", ")}\n` : ""}${fold(f.description, "    ")}\n\n`;
const byName = (t: Type) => [...t.fields.values()].sort((a, b) => (a.name < b.name ? -1 : 1));

const tree = (t: Type, indent = "  ", above: string[] = []): string =>
  byName(t).map((f) => {
    const inside = typeNamed(itemType(f.type));
    return fieldLine(f, indent) + (f.values ? `${indent}enum: ${f.values.join(", ")}\n` : "") + (inside && !above.includes(inside.name) ? tree(inside, `${indent}  `, [...above, inside.name]) : "");
  }).join("");

export function* explain(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  if (flags.args.length === 0) return void fail("You must specify the type of resource to explain. Use \"kubectl api-resources\" for a complete list of supported resources.");
  if (flags.args.length > 1) return void fail("We accept only this format: explain RESOURCE");
  const [word, ...path] = flags.args[0].replace(/\.$/, "").split(".");
  const resource = findResource(word) ?? fail(`the server doesn't have a resource type "${word}"`);
  let type = typeNamed(resource.kind);
  if (!type) return void fail(`couldn't find resource for "${apiVersionOf(resource)}, Kind=${resource.kind}"`);
  let field: Field | undefined;
  for (const name of path) {
    field = type?.fields.get(name) ?? fail(`field "${name}" does not exist`);
    type = typeNamed(itemType(field.type));
  }
  const text = field ? field.description : type!.description;
  const more = type && field && type.description !== text ? `${fold(type.description, "    ")}\n` : "";
  const fields = type?.fields.size ? `FIELDS:\n${flags.has("recursive") ? tree(type) : byName(type).map(fieldText).join("").replace(/\n$/, "")}` : "";
  ctx.out(`${headerOf(resource)}\n${field ? `FIELD: ${field.name} <${field.type}>\n${field.values ? `ENUM:\n${field.values.map((v) => `    ${v}\n`).join("")}` : ""}\n` : ""}DESCRIPTION:\n${fold(text, "    ")}\n${more}    \n${fields}`);
}

// ---- What the server is ----------------------------------------------------------------------

export function* apiResources(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  const output = flags.get("output");
  if (output && !["wide", "name"].includes(output)) fail(`--output ${output} is not available`);
  const verbs = flags.list("verbs");
  let list: Resource[] = RESOURCES.filter((r) => (!flags.isSet("api-group") || r.group === flags.get("api-group")) && (!flags.isSet("namespaced") || r.namespaced === (flags.get("namespaced") !== "false")) && verbs.every((v) => r.verbs.split(",").includes(v)));
  const sort = flags.get("sort-by");
  if (sort) list = [...list].sort((a, b) => (sort === "kind" ? (a.kind < b.kind ? -1 : 1) : a.plural < b.plural ? -1 : 1));
  if (output === "name") return ctx.out(list.map((r) => (r.group ? `${r.plural}.${r.group}` : r.plural)).join("\n"));
  const wide = output === "wide";
  ctx.out(tableOf(flags.has("no-headers") ? null : ["NAME", "SHORTNAMES", "APIVERSION", "NAMESPACED", "KIND", ...(wide ? ["VERBS", "CATEGORIES"] : [])], list.map((r) => [r.plural, r.short.join(","), apiVersionOf(r), String(r.namespaced), r.kind, ...(wide ? [r.verbs, r.all ? "all" : ""] : [])])));
}

export function* apiVersions(ctx: Context): Running<number | void> {
  ctx.out([...new Set(["autoscaling/v1", ...RESOURCES.map(apiVersionOf)])].sort().join("\n"));
}

export function* version(ctx: Context): Running<number | void> {
  const output = ctx.flags.get("output");
  const client = ctx.flags.has("client");
  if (output) {
    const info = { buildDate: "2024-08-13T07:37:34Z", compiler: "gc", gitCommit: "9edcffcde5595e8a5b1a35f88c421764e575afce", gitTreeState: "clean", gitVersion: VERSION, goVersion: "go1.22.5", major: "1", minor: "31", platform: "linux/amd64" };
    const all = { clientVersion: info, kustomizeVersion: "v5.4.2", ...(client ? {} : { serverVersion: info }) };
    if (output !== "json" && output !== "yaml") fail("--output must be 'yaml' or 'json'");
    return ctx.raw(output === "json" ? jsonOf(all).replace(/^( +)/gm, (s) => " ".repeat(s.length / 2)) : yamlOf(all));
  }
  ctx.out(`Client Version: ${VERSION}\nKustomize Version: v5.4.2`);
  if (!client) {
    ctx.connect();
    ctx.out(`Server Version: ${VERSION}`);
  }
}

export function* clusterInfo(ctx: Context): Running<number | void> {
  if (ctx.flags.args[0] === "dump") throw new KubectlError("", "(cluster-info dump is part of the real kubectl, but this playground does not simulate it: try kubectl get all -A)", true);
  const server = "https://127.0.0.1:36443";
  ctx.out(`Kubernetes control plane is running at ${server}\nCoreDNS is running at ${server}/api/v1/namespaces/kube-system/services/kube-dns:dns/proxy\n\nTo further debug and diagnose cluster problems, use 'kubectl cluster-info dump'.`);
}

// ---- config ------------------------------------------------------------------------------------

export const config: Record<string, (ctx: Context) => Running<number | void>> = {
  *"config view"(ctx) {
    const c = JSON.parse(JSON.stringify(ctx.config)) as typeof ctx.config;
    if (ctx.flags.has("minify")) {
      const now = c.contexts?.find((x) => x.name === c["current-context"]) ?? fail("current-context must exist in order to minify");
      c.contexts = [now];
      c.clusters = c.clusters?.filter((x) => x.name === now.context.cluster);
      c.users = c.users?.filter((x) => x.name === now.context.user);
    }
    if (!ctx.flags.has("raw")) {
      for (const { cluster } of c.clusters ?? []) if (cluster["certificate-authority-data"]) cluster["certificate-authority-data"] = "DATA+OMITTED";
      for (const { user } of c.users ?? []) for (const k of ["client-certificate-data", "client-key-data"]) if (user[k]) user[k] = "DATA+OMITTED";
    }
    const output = ctx.flags.get("output");
    if (!output || output === "yaml") return ctx.raw(yamlOf({ apiVersion: "v1", clusters: null, contexts: null, "current-context": "", kind: "Config", preferences: {}, users: null, ...c }));
    printObjects(ctx, output, [c as unknown as KObject], true);
  },
  *"config get-contexts"(ctx) {
    const { config: c, flags } = ctx;
    const list = (c.contexts ?? []).filter((x) => !flags.args.length || flags.args.includes(x.name));
    const lost = flags.args.find((a) => !list.some((x) => x.name === a));
    if (lost) ctx.err(`error: context ${lost} not found`);
    if (flags.get("output") === "name") return ctx.out(list.map((x) => x.name).join("\n"));
    if (!lost) ctx.out(tableOf(flags.has("no-headers") ? null : ["CURRENT", "NAME", "CLUSTER", "AUTHINFO", "NAMESPACE"], list.map((x) => [x.name === c["current-context"] ? "*" : "", x.name, x.context.cluster, x.context.user, x.context.namespace ?? ""])));
  },
  *"config current-context"(ctx) {
    ctx.out(ctx.config["current-context"] || fail("current-context is not set"));
  },
  *"config use-context"(ctx) {
    const [name] = ctx.flags.args;
    if (ctx.flags.args.length !== 1) return void fail("Unexpected args: " + `[${ctx.flags.args.join(" ")}]`);
    if (!ctx.config.contexts?.some((x) => x.name === name)) return void fail(`no context exists with the name: "${name}"`);
    writeConfig(ctx.session, { ...ctx.config, "current-context": name });
    ctx.out(`Switched to context "${name}".`);
  },
  *"config set-context"(ctx) {
    const { flags, config: c } = ctx;
    const name = flags.has("current") ? c["current-context"] || fail("no current context is set") : flags.args[0];
    if (!name) return void fail("you must specify a non-empty context name or --current");
    if (flags.has("current") && flags.args.length) return void fail("you cannot specify both a context name and --current");
    const old = c.contexts?.find((x) => x.name === name);
    const context = { ...(old?.context ?? { cluster: "", user: "" }), ...(flags.isSet("namespace") ? { namespace: flags.get("namespace") || undefined } : {}) };
    if (!context.namespace) delete context.namespace;
    writeConfig(ctx.session, { ...c, contexts: old ? c.contexts!.map((x) => (x === old ? { ...x, context } : x)) : [...(c.contexts ?? []), { name, context }] });
    ctx.out(`Context "${name}" ${old ? "modified" : "created"}.`);
  },
  *"config delete-context"(ctx) {
    const [name] = ctx.flags.args;
    if (!ctx.config.contexts?.some((x) => x.name === name)) return void fail(`cannot delete context ${name}, not in ${configPath(ctx.session)}`);
    if (ctx.config["current-context"] === name) ctx.warn("warning: this removed your active context, use \"kubectl config use-context\" to select a different one");
    writeConfig(ctx.session, { ...ctx.config, contexts: ctx.config.contexts.filter((x) => x.name !== name) });
    ctx.out(`deleted context ${name} from ${configPath(ctx.session)}`);
  },
  *"config rename-context"(ctx) {
    const [from, to] = ctx.flags.args;
    const { contexts } = ctx.config;
    if (!contexts?.some((x) => x.name === from)) return void fail(`cannot rename the context "${from}", it's not in ${configPath(ctx.session)}`);
    if (contexts.some((x) => x.name === to)) return void fail(`cannot rename the context "${from}", the context "${to}" already exists in ${configPath(ctx.session)}`);
    writeConfig(ctx.session, { ...ctx.config, contexts: contexts.map((x) => (x.name === from ? { ...x, name: to } : x)), ...(ctx.config["current-context"] === from ? { "current-context": to } : {}) });
    ctx.out(`Context "${from}" renamed to "${to}".`);
  },
  *"config get-clusters"(ctx) {
    ctx.out(["NAME", ...(ctx.config.clusters ?? []).map((x) => x.name)].join("\n"));
  },
  *"config get-users"(ctx) {
    ctx.out(["NAME", ...(ctx.config.users ?? []).map((x) => x.name)].join("\n"));
  },
};

// ---- top ------------------------------------------------------------------------------------------

/** The metrics server asks the nodes from time to time: what just started has no numbers yet. */
const FIRST_LOOK = 15_000;
const cores = (n: number) => `${Math.max(1, Math.ceil(n * 1000))}m`;
const mebibytes = (n: number) => `${Math.floor(n / 1024 ** 2)}Mi`;

export function* topPod(ctx: Context): Running<number | void> {
  const { flags, cluster } = ctx;
  const everywhere = flags.has("all-namespaces");
  const [name] = flags.args;
  const sort = flags.get("sort-by");
  if (sort && !["cpu", "memory"].includes(sort)) fail('--sort-by accepts only cpu or memory');
  const pods = (name ? [cluster.get<Pod>("Pod", ctx.namespace, name)] : cluster.list<Pod>("Pod", everywhere ? undefined : ctx.namespace).filter(filterOf(ctx))).filter((p) => p.status?.phase === "Running" || name);
  const measured = pods.filter((p) => p.status?.phase === "Running" && ctx.now() - Date.parse(p.status.startTime!) > FIRST_LOOK);
  if (name && !measured.length) return void fail(`Metrics not available for pod ${ctx.namespace}/${name}, age: ${ageOf(pods[0].metadata.creationTimestamp, ctx.now())}`);
  if (!pods.length) return ctx.warn(everywhere ? "No resources found" : `No resources found in ${ctx.namespace} namespace.`);
  if (!measured.length) return void fail("metrics not available yet");
  const rows = measured.map((pod) => ({ pod, parts: podUsage(cluster, pod) })).map((r) => ({ ...r, cpu: r.parts.reduce((n, p) => n + p.cpu, 0), memory: r.parts.reduce((n, p) => n + p.memory, 0) }));
  const key = (p: Pod) => `${p.metadata.namespace}/${p.metadata.name}`;
  rows.sort((a, b) => (sort === "cpu" ? b.cpu - a.cpu : sort === "memory" ? b.memory - a.memory : key(a.pod) < key(b.pod) ? -1 : 1));
  const place = (p: Pod) => (everywhere ? [p.metadata.namespace!] : []);
  const each = flags.has("containers");
  const table = rows.flatMap(({ pod, parts, cpu, memory }) => (each ? parts.map((c) => [...place(pod), pod.metadata.name, c.name, cores(c.cpu), mebibytes(c.memory)]) : [[...place(pod), pod.metadata.name, cores(cpu), mebibytes(memory)]]));
  if (flags.has("sum")) {
    const empty = Array.from({ length: (everywhere ? 1 : 0) + (each ? 1 : 0) }, () => "");
    table.push([...empty, "", "________", "________"], [...empty, "", cores(rows.reduce((n, r) => n + r.cpu, 0)), mebibytes(rows.reduce((n, r) => n + r.memory, 0))]);
  }
  ctx.out(tableOf(flags.has("no-headers") ? null : [...(everywhere ? ["NAMESPACE"] : []), ...(each ? ["POD", "NAME"] : ["NAME"]), "CPU(cores)", "MEMORY(bytes)"], table));
}

export function* topNode(ctx: Context): Running<number | void> {
  const { flags, cluster } = ctx;
  const [name] = flags.args;
  const nodes = name ? [cluster.get("Node", undefined, name)] : cluster.list("Node").filter(filterOf(ctx));
  const rows = nodes.map((node) => {
    const all = cluster.list<Pod>("Pod").filter((p) => p.spec!.nodeName === node.metadata.name && p.status?.phase === "Running").flatMap((p) => podUsage(cluster, p));
    // The system under them needs its part too.
    const cpu = all.reduce((n, p) => n + p.cpu, 0) + 0.06;
    const memory = all.reduce((n, p) => n + p.memory, 0) + 412 * 1024 ** 2;
    return [node.metadata.name, cores(cpu), `${Math.floor((cpu / amount(node.status.allocatable.cpu)) * 100)}%`, mebibytes(memory), `${Math.floor((memory / amount(node.status.allocatable.memory)) * 100)}%`];
  });
  ctx.out(tableOf(flags.has("no-headers") ? null : ["NAME", "CPU(cores)", "CPU%", "MEMORY(bytes)", "MEMORY%"], rows));
}

// ---- wait -------------------------------------------------------------------------------------------

export function* wait(ctx: Context): Running<number | void> {
  const { flags, cluster } = ctx;
  const goal = flags.get("for");
  if (!goal) return void fail("--for is required");
  const [, condition, value = "true"] = goal.match(/^condition=([^=]+)(?:=(.+))?$/i) ?? [];
  const path = goal.match(/^jsonpath=(\{.*\}|[^=]+)(?:=(.*))?$/s);
  if (!condition && !path && goal !== "delete" && goal !== "create") fail(`unrecognized condition: "${goal}"`);
  const limit = flags.duration("timeout") ?? 30_000;
  const until = Date.now() + (limit < 0 ? 7 * 86_400_000 : limit);
  const met = (o: KObject | undefined): boolean => {
    if (goal === "delete") return !o;
    if (!o) return false;
    if (goal === "create") return true;
    if (condition) return (o.status?.conditions as Loose[] | undefined)?.some((c) => c.type.toLowerCase() === condition.toLowerCase() && c.status.toLowerCase() === value.toLowerCase()) ?? false;
    const found = valuesAt(path![1], o);
    const wanted = path![2]?.replace(/^(["'])(.*)\1$/s, "$2");
    return found.length > 0 && (wanted === undefined ? found[0] !== "" : String(found[0]) === wanted);
  };
  let list: { kind: string; namespace?: string; name: string; uid?: string }[];
  const about = (o: KObject) => ({ kind: o.kind, namespace: o.metadata.namespace, name: o.metadata.name, uid: o.metadata.uid });
  if (flags.isSet("filename")) list = readFiles(ctx, "wait").map((m) => about(cluster.find(m.object.kind, m.object.metadata.namespace, m.object.metadata.name) ?? m.object));
  else {
    if (!flags.args.length) return void fail("arguments in resource/name form must have a single resource and name");
    const { wanted } = readTargets(flags.args);
    if (goal === "create" && wanted.every((w) => w.name)) list = wanted.map((w) => ({ kind: w.resource.kind, namespace: w.resource.namespaced ? ctx.namespace : undefined, name: w.name! }));
    else {
      if (wanted.some((w) => !w.name) && !flags.has("all") && !flags.get("selector")) fail("resource(s) were provided, but no name was specified");
      list = findObjects(ctx, flags.args).objects.map(about);
    }
  }
  if (!list.length) return ctx.failed ? undefined : void fail("no matching resources found");
  for (const w of list) {
    for (;;) {
      const now = cluster.find(w.kind, w.namespace, w.name);
      const same = now && w.uid && now.metadata.uid !== w.uid ? undefined : now;
      if (!same && goal !== "delete" && goal !== "create") {
        ctx.err(new ApiError("NotFound", `${resourceText(w.kind)} "${w.name}" not found`).text);
        break;
      }
      if (met(same)) {
        const o = same ?? ({ kind: w.kind, metadata: { name: w.name } } as KObject);
        const output = flags.get("output");
        if (!isTable(output) && same) printObjects(ctx, output!, [same], true);
        else ctx.out(`${nameOf(o)} condition met`);
        break;
      }
      if (Date.now() >= until) {
        ctx.err(`error: timed out waiting for the condition on ${resourceText(w.kind).split(".")[0]}/${w.name}`);
        break;
      }
      yield { wait: LOOK };
    }
  }
}

// ---- auth ----------------------------------------------------------------------------------------------

const VERBS = ["get", "list", "watch", "create", "update", "patch", "delete", "deletecollection", "*", "use", "bind", "impersonate", "escalate", "approve"];

/** [get list], [] : a list as Go prints it. */
const words = (list: string[] | undefined) => `[${(list ?? []).join(" ")}]`;
/** One row for each resource of each rule. */
export const ruleRows = (rules: Rule[]): string[][] =>
  rules.flatMap((r) => [...(r.apiGroups ?? []).flatMap((g) => (r.resources ?? []).map((name) => [g ? `${name}.${g}` : name, "[]", words(r.resourceNames), words(r.verbs)])), ...(r.nonResourceURLs?.length ? r.nonResourceURLs.map((u) => ["", `[${u}]`, "[]", words(r.verbs)]) : [])]);
export const RULE_HEADER = ["Resources", "Non-Resource URLs", "Resource Names", "Verbs"];

export function* canI(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  if (flags.has("list")) return ctx.out(tableOf(flags.has("no-headers") ? null : RULE_HEADER, ruleRows(rulesFor(ctx.cluster, ctx.user, ctx.namespace)).sort((a, b) => Number(!a[0]) - Number(!b[0]))));
  const [verb, what, named] = flags.args;
  if (!verb || !what || flags.args.length > 3) return void fail("you must specify two arguments: verb resource or verb resource/resourceName.\nSee 'kubectl auth can-i -h' for help and examples.");
  if (!VERBS.includes(verb)) ctx.warn(`Warning: verb '${verb}' is not a known verb`);
  const [type, name = named] = what.split("/");
  const r = what.startsWith("/") || what === "*" ? undefined : findResource(type);
  if (!what.startsWith("/") && what !== "*") {
    if (!r) ctx.warn(`Warning: the server doesn't have a resource type '${type}'`);
    else if (!r.namespaced && !flags.has("all-namespaces")) ctx.warn(`Warning: resource '${r.plural}' is not namespace scoped${r.group ? ` in group '${r.group}'` : ""}\n`);
  }
  const under = flags.get("subresource");
  const yes = may(ctx.cluster, ctx.user, what.startsWith("/") ? { verb, path: what } : { verb, group: r?.group ?? (what === "*" ? "*" : ""), resource: `${r?.plural ?? type}${under ? `/${under}` : ""}`, name, namespace: flags.has("all-namespaces") ? undefined : ctx.namespace });
  if (!flags.has("quiet")) ctx.out(yes ? "yes" : "no");
  return yes ? 0 : 1;
}

export function* whoami(ctx: Context): Running<number | void> {
  ctx.out(tableOf(["ATTRIBUTE", "VALUE"], [["Username", ctx.user], ["Groups", words(groupsOf(ctx.user))]]));
}

