/** Which objects a command is about: TYPE NAME, TYPE/NAME, labels, or the ones of a file. */
import { ApiError } from "@/lib/k8s/errors";
import { allKinds, apiVersionOf, findResource, Resource, resourceFor, resourceOf } from "@/lib/k8s/resources";
import type { KObject, Loose } from "@/lib/k8s/types";
import { matches, parseSelector } from "@/lib/k8s/util";
import { parseManifest, YamlError } from "@/lib/yaml";
import { Context, fail, KubectlError, notSimulated } from "./context";
import { valuesAt } from "./jsonpath";

export const resourceNamed = (word: string): Resource => findResource(word) ?? fail(`the server doesn't have a resource type "${word}"`);

/** A kind the playground lists but does nothing with. */
const IDLE = new Set(["NetworkPolicy", "Role", "ClusterRole", "RoleBinding", "ClusterRoleBinding", "CustomResourceDefinition", "PodDisruptionBudget", "ReplicationController", "PodTemplate", "IngressClass", "RuntimeClass", "CertificateSigningRequest", "MutatingWebhookConfiguration", "ValidatingWebhookConfiguration", "ValidatingAdmissionPolicy", "ValidatingAdmissionPolicyBinding", "APIService", "FlowSchema", "PriorityLevelConfiguration", "CSIDriver", "CSINode", "CSIStorageCapacity", "VolumeAttachment", "Lease", "StatefulSet", "Job", "CronJob", "Ingress", "HorizontalPodAutoscaler", "PersistentVolume", "PersistentVolumeClaim"]);
export const checkSimulated = (kind: string): void => void (IDLE.has(kind) && notSimulated(`The kind ${kind}`));

export interface Wanted {
  resource: Resource;
  /** All of them when there is none. */
  name?: string;
}

/** What the words of a command ask for. */
export const readTargets = (args: string[]): { wanted: Wanted[]; all: boolean } => {
  if (args[0]?.includes("/")) {
    return {
      all: false,
      wanted: args.map((a) => {
        const [type, name, ...more] = a.split("/");
        if (!name || more.length || !a.includes("/")) {
          if (!a.includes("/")) return fail("there is no need to specify a resource type as a separate argument when passing arguments in resource/name form (e.g. 'kubectl get resource/<resource_name>' instead of 'kubectl get resource resource/<resource_name>'");
          return fail(`arguments in resource/name form may not have more than one slash`);
        }
        return { resource: resourceNamed(type), name };
      }),
    };
  }
  const [types, ...names] = args;
  if (names.some((n) => n.includes("/"))) fail("there is no need to specify a resource type as a separate argument when passing arguments in resource/name form (e.g. 'kubectl get resource/<resource_name>' instead of 'kubectl get resource resource/<resource_name>'");
  const all = types.split(",").includes("all");
  const resources = types.split(",").filter(Boolean).flatMap((t) => (t === "all" ? allKinds() : [resourceNamed(t)]));
  return { all, wanted: resources.flatMap((resource): Wanted[] => (names.length ? names.map((name) => ({ resource, name })) : [{ resource }])) };
};

const byName = (a: KObject, b: KObject) => {
  const key = (o: KObject) => `${o.metadata.namespace ?? ""}/${o.metadata.name}`;
  return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
};

/** The test --selector and --field-selector ask for. */
export const filterOf = (ctx: Context): ((o: KObject) => boolean) => {
  const text = ctx.flags.get("selector");
  const needs = text ? parseSelector(text) : [];
  if (!needs) return fail(`unable to parse requirement: found '${text!.replace(/^[^=!,\s]*/, "").slice(0, 1) || text}', expected: in, notin, =, ==, !=, gt, lt`);
  const fields = (ctx.flags.get("field-selector") ?? "").split(",").filter(Boolean).map((f) => {
    const [, path, op, value] = f.match(/^([^=!]+)(==|=|!=)(.*)$/) ?? fail(`invalid selector: '${f}'; can't understand '${f}'`);
    return { path, not: op === "!=", value };
  });
  return (o) => matches({ matchExpressions: needs }, o.metadata.labels) && fields.every((f) => (String(valuesAt(`.${f.path}`, o)[0] ?? "") === f.value) !== f.not);
};

export interface Found {
  objects: KObject[];
  /** Exactly one was named: it is printed without a list. */
  single: boolean;
  /** Kinds asked for without a name. */
  kinds: Resource[];
}

/** The objects a command names. The ones that are missing are told, and the rest go on. */
export const findObjects = (ctx: Context, args: string[], options: { missing?: (e: ApiError) => void; prefix?: boolean } = {}): Found => {
  const { wanted } = readTargets(args);
  const everywhere = ctx.flags.has("all-namespaces");
  const selector = ctx.flags.get("selector") || ctx.flags.get("field-selector");
  if (everywhere && wanted.some((w) => w.name && w.resource.namespaced)) fail("a resource cannot be retrieved by name across all namespaces");
  if (selector && wanted.some((w) => w.name)) fail("name cannot be provided when a selector is specified");
  const fits = filterOf(ctx);
  const objects: KObject[] = [];
  for (const { resource, name } of wanted) {
    const namespace = resource.namespaced ? ctx.namespace : undefined;
    if (!name) {
      objects.push(...ctx.cluster.list(resource.kind, everywhere ? undefined : namespace).filter(fits).sort(byName));
      continue;
    }
    try {
      objects.push(ctx.cluster.get(resource.kind, namespace, name));
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      const similar = options.prefix ? ctx.cluster.list(resource.kind, namespace).filter((o) => o.metadata.name.startsWith(name)) : [];
      if (similar.length) objects.push(...similar.sort(byName));
      else if (options.missing) options.missing(e);
      else ctx.err(e.text);
    }
  }
  return { objects, single: wanted.length === 1 && wanted[0].name !== undefined, kinds: wanted.filter((w) => !w.name).map((w) => w.resource) };
};

// ---- Files --------------------------------------------------------------------------------

export interface Manifest {
  /** The file it comes from. */
  source: string;
  object: KObject;
}

const EXTENSIONS = /\.(json|ya?ml)$/;

const filesAt = (ctx: Context, path: string, deep: boolean, top = true): string[] => {
  const { session } = ctx;
  if (!session.pathExists(path)) throw new KubectlError(`the path "${path}" does not exist`);
  if (!session.isDirectory(path)) return [path];
  const inside = [...session.getDirectory(path)].sort((a, b) => (a.name < b.name ? -1 : 1)).map((f) => ({ ...f, path: `${path.replace(/\/$/, "")}/${f.name}` }));
  const found = inside.flatMap((f) => (f.type === "directory" ? (deep ? filesAt(ctx, f.path, deep, false) : []) : EXTENSIONS.test(f.name) ? [f.path] : []));
  if (top && found.length === 0) throw new KubectlError(`error reading [${path}]: recognized file extensions are [.json .yaml .yml]`);
  return found;
};

/** The documents of a text, as objects. */
export const parseObjects = (text: string, source: string): Loose[] => {
  try {
    const all = /^\s*[{[]/.test(text) ? [JSON.parse(text)] : (parseManifest(text) as Loose[]);
    return all.flatMap((o) => (o?.kind === "List" || (Array.isArray(o?.items) && /List$/.test(o.kind ?? "")) ? o.items : [o]));
  } catch (e) {
    if (e instanceof YamlError) return fail(`error parsing ${source}: error converting YAML to JSON: ${e.message}`);
    if (e instanceof SyntaxError) return fail(`error parsing ${source}: error converting YAML to JSON: yaml: line 1: did not find expected node content`);
    throw e;
  }
};

/** Give an object its namespace, and say what is wrong with it before the server sees it. */
export const completeObject = (ctx: Context, o: Loose, source: string, validate = true): KObject => {
  const unset = o && typeof o === "object" && !Array.isArray(o) ? ["apiVersion", "kind"].filter((k) => !o[k]).map((k) => `${k} not set`) : ["invalid object to validate"];
  if (unset.length) throw new KubectlError(`error validating "${source}": error validating data: ${unset.length > 1 ? `[${unset.join(", ")}]` : unset[0]}; if you choose to ignore these errors, turn validation off with --validate=false`);
  const resource = resourceFor(o.apiVersion, o.kind);
  if (!resource) throw new KubectlError(`resource mapping not found for name: "${o.metadata?.name ?? ""}" namespace: "${o.metadata?.namespace ?? ""}" from "${source}": no matches for kind "${o.kind}" in version "${o.apiVersion}"\nensure CRDs are installed first`, similar(o.kind));
  if (validate) checkSimulated(resource.kind);
  o.metadata = { ...o.metadata };
  if (resource.namespaced) {
    if (ctx.named && o.metadata.namespace && o.metadata.namespace !== ctx.namespace) throw new KubectlError(`the namespace from the provided object "${o.metadata.namespace}" does not match the namespace "${ctx.namespace}". You must pass '--namespace=${o.metadata.namespace}' to perform this operation.`);
    o.metadata.namespace ??= ctx.namespace;
  }
  return o as KObject;
};

const similar = (kind: string): string | undefined => {
  const known = findResource(String(kind));
  return known ? `(${known.kind} is in version ${apiVersionOf(known)}${known.kind !== kind ? ", and its name is written that way" : ""})` : undefined;
};

/** Everything in the files given with -f. */
export const readFiles = (ctx: Context, command: string): Manifest[] => {
  if (ctx.flags.get("kustomize") !== undefined) notSimulated("Kustomize (-k)");
  const paths = ctx.flags.list("filename");
  if (paths.length === 0) return fail("must specify one of -f and -k");
  const all: Manifest[] = [];
  for (const path of paths) {
    if (path === "-") {
      const text = ctx.io.in?.rest() ?? "";
      for (const o of parseObjects(text, "STDIN")) all.push({ source: "STDIN", object: completeObject(ctx, o, "STDIN") });
      continue;
    }
    if (/^https?:\/\//.test(path)) throw new KubectlError(`unable to read URL "${path}", server reported 404 Not Found, status code=404`, "(this playground has no way out to the internet: write the manifest in a file)");
    for (const file of filesAt(ctx, path, ctx.flags.has("recursive"))) {
      const got = ctx.session.readForRedirect(file);
      if ("error" in got) return fail(`open ${file}: ${got.error.toLowerCase()}`);
      for (const o of parseObjects(got.content, file)) all.push({ source: file, object: completeObject(ctx, o, file) });
    }
  }
  const fits = filterOf(ctx);
  const kept = all.filter((m) => fits(m.object));
  if (kept.length === 0) fail(`no objects passed to ${command}`);
  return kept;
};

/** The objects a command works on, from files or from words. Complains when there is neither. */
export const targets = (ctx: Context, args: string[], none = "Required resource not specified."): KObject[] => {
  if (ctx.flags.isSet("filename") || ctx.flags.isSet("kustomize")) return readFiles(ctx, ctx.flags.command).flatMap(({ object, source }) => {
    const live = ctx.cluster.find(object.kind, object.metadata.namespace, object.metadata.name);
    if (live) return [live];
    ctx.err(`Error from server (NotFound): error when ${ctx.flags.command.includes("delete") ? "deleting" : "getting"} "${source}": ${resourceText(object.kind)} "${object.metadata.name}" not found`);
    return [];
  });
  if (args.length === 0) return fail(none);
  const found = findObjects(ctx, args);
  if (found.kinds.length && !ctx.flags.has("all") && !ctx.flags.get("selector") && !ctx.flags.get("field-selector") && ctx.flags.command !== "rollout restart") fail("resource(s) were provided, but no name was specified");
  return found.objects;
};

export const resourceText = (kind: string) => {
  const r = resourceOf(kind);
  return r.group ? `${r.plural}.${r.group}` : r.plural;
};
