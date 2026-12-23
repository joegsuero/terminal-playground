/** The commands that write a manifest for you: create KIND, run and expose. */
import { create } from "@/lib/k8s/api";
import { jobFrom } from "@/lib/k8s/controllers/job";
import { encode64 } from "@/lib/k8s/defaults";
import { mergePatch } from "@/lib/k8s/merge";
import { findResource, fullName, resourceOf } from "@/lib/k8s/resources";
import type { Container, KObject, Labels, Loose, Pod } from "@/lib/k8s/types";
import { parseSelector } from "@/lib/k8s/util";
import type { Running } from "@/lib/process";
import { Context, fail, KubectlError } from "./context";
import { createFiles, createObject, deleteObjects } from "./files";
import { attachTo, waitForStart } from "./live";
import { report, typeMeta } from "./output";
import { subcommands } from "./usage";
import { findObjects, parseObjects } from "./select";

/** The one name a command needs. */
const oneName = (ctx: Context, what = "NAME"): string => {
  const { args, command } = ctx.flags;
  if (args.length !== 1) fail(`exactly one ${what} is required, got ${args.length}\nSee 'kubectl ${command} -h' for help and examples`);
  return args[0];
};
const required = (ctx: Context, name: string): string => ctx.flags.get(name) || fail(`required flag(s) "${name}" not set`);

const NEVER: Loose = { creationTimestamp: null };
const containerNames = (images: string[]) =>
  images.map((image) => {
    // docker.io/library/nginx:1.25 -> nginx
    const name = image.split("/").pop()!.split(/[:@]/)[0].toLowerCase().replace(/[^a-z0-9-]/g, "-");
    return images.length > 1 && images.filter((i) => i.split("/").pop()!.split(/[:@]/)[0] === image.split("/").pop()!.split(/[:@]/)[0]).length > 1 ? `${name}-${Math.random().toString(36).slice(2, 7)}` : name;
  });

const deployment = (ctx: Context): Loose => {
  const { flags } = ctx;
  const name = oneName(ctx);
  const images = flags.list("image");
  if (images.length === 0) required(ctx, "image");
  const command = flags.rest;
  if (command && images.length > 1) fail("cannot specify multiple --image options and command");
  const port = flags.number("port");
  const names = containerNames(images);
  const labels = { app: name };
  return {
    ...typeMeta("Deployment"), metadata: { ...NEVER, labels, name },
    spec: {
      replicas: flags.number("replicas") ?? 1, selector: { matchLabels: labels }, strategy: {},
      template: { metadata: { ...NEVER, labels }, spec: { containers: images.map((image, i) => ({ ...(command?.length ? { command } : {}), image, name: names[i], ...(port && port > 0 ? { ports: [{ containerPort: port }] } : {}), resources: {} })) } },
    },
    status: {},
  };
};

const podTemplate = (ctx: Context, name: string, restartPolicy: string): Loose => ({ metadata: { ...NEVER }, spec: { containers: [{ ...(ctx.flags.rest?.length ? { command: ctx.flags.rest } : {}), image: required(ctx, "image"), name, resources: {} }], restartPolicy } });

const job = (ctx: Context): Loose => {
  const name = oneName(ctx);
  const from = ctx.flags.get("from");
  if (!from) return { ...typeMeta("Job"), metadata: { ...NEVER, name }, spec: { template: podTemplate(ctx, name, "Never") }, status: {} };
  if (ctx.flags.get("image")) fail("either --image or --from must be specified");
  const { objects } = findObjects(ctx, [from], { missing: (e) => { throw e; } });
  if (objects[0]?.kind !== "CronJob") fail(`unknown object type ${objects[0]?.kind}`);
  return jobFrom(objects[0], name, { "cronjob.kubernetes.io/instantiate": "manual" });
};

const cronJob = (ctx: Context): Loose => {
  const name = oneName(ctx);
  const schedule = required(ctx, "schedule");
  return { ...typeMeta("CronJob"), metadata: { ...NEVER, name }, spec: { jobTemplate: { metadata: { ...NEVER, name }, spec: { template: podTemplate(ctx, name, ctx.flags.get("restart") || "OnFailure") } }, schedule }, status: {} };
};

/** The keys and values of --from-literal, --from-file and --from-env-file. */
const dataOf = (ctx: Context): Labels => {
  const { flags, session } = ctx;
  const data: Labels = {};
  const add = (key: string, value: string) => {
    if (key in data) fail(`cannot add key ${key}, another key by that name already exists in Data`);
    data[key] = value;
  };
  if (flags.isSet("from-env-file") && (flags.isSet("from-literal") || flags.isSet("from-file"))) fail("from-env-file cannot be combined with from-file or from-literal");
  for (const l of flags.all("from-literal")) {
    const [, key, value] = l.match(/^([^=]+)=(.*)$/s) ?? fail(`invalid literal source ${l}, expected key=value`);
    add(key, value);
  }
  const read = (path: string) => {
    const got = session.readForRedirect(path);
    return "error" in got ? fail(`error reading ${path}: ${got.error.toLowerCase()}`) : got.content;
  };
  for (const f of flags.all("from-file")) {
    const [key, path] = f.includes("=") ? f.split(/=(.*)/s) : ["", f];
    if (!session.pathExists(path)) fail(`error reading ${path}: no such file or directory`);
    if (session.isDirectory(path)) {
      if (key) fail("cannot give a key name for a directory path");
      for (const item of session.getDirectory(path)) if (item.type === "file") add(item.name, read(`${path.replace(/\/$/, "")}/${item.name}`));
    } else add(key || path.split("/").pop()!, read(path));
  }
  for (const f of flags.all("from-env-file")) {
    for (const line of read(f).split("\n").map((l) => l.trimStart()).filter((l) => l && !l.startsWith("#"))) {
      const [key, value = session.envVars[line] ?? ""] = line.split(/=(.*)/s);
      add(key, value);
    }
  }
  return data;
};

const sorted = (map: Labels) => Object.fromEntries(Object.entries(map).sort(([a], [b]) => (a < b ? -1 : 1)));

const tcpPorts = (ctx: Context, nodePort?: number) =>
  ctx.flags.list("tcp").map((spec) => {
    const [port, target = port] = spec.split(":");
    if (!/^\d+$/.test(port)) fail(`unable to parse TCP port, "${spec}"`);
    return { name: spec.replace(":", "-"), ...(nodePort ? { nodePort } : {}), port: Number(port), protocol: "TCP", targetPort: /^\d+$/.test(target) ? Number(target) : target };
  });

const service = (type: string) => (ctx: Context): Loose => {
  const name = oneName(ctx);
  const labels = { app: name };
  const clusterIP = ctx.flags.get("clusterip");
  const ports = tcpPorts(ctx, ctx.flags.number("node-port"));
  if (!ports.length && clusterIP !== "None" && type !== "ExternalName") fail("at least one tcp port specifier must be provided");
  return { ...typeMeta("Service"), metadata: { ...NEVER, labels, name }, spec: { ...(clusterIP ? { clusterIP } : {}), ...(type === "ExternalName" ? { externalName: required(ctx, "external-name") } : {}), ...(ports.length ? { ports } : {}), selector: labels, type }, status: { loadBalancer: {} } };
};

/** "shop.local/api/*=api:8080,tls=cert" */
const ingressRule = (text: string) => {
  const [, host, path, name, port, tls, secret] = text.match(/^([^/=]*)(\/[^=]*)=([a-z0-9-]+):([a-z0-9-]+)(?:,(tls)(?:=([\w.-]+))?)?$/) ?? fail(`rule ${text} is invalid and should be in format host/path=svcname:svcport[,tls[=secret]]`);
  const prefix = path.endsWith("*");
  return { host, tls, secret, path: { backend: backend(name, port), path: prefix ? path.slice(0, -1) || "/" : path, pathType: prefix ? "Prefix" : "Exact" } };
};
const backend = (name: string, port: string) => ({ service: { name, port: /^\d+$/.test(port) ? { number: Number(port) } : { name: port } } });

const ingress = (ctx: Context): Loose => {
  const { flags } = ctx;
  const name = oneName(ctx);
  const rules = flags.all("rule").map(ingressRule);
  const fallback = flags.get("default-backend");
  if (!rules.length && !fallback) fail("not enough information provided: every ingress has to either specify a default-backend (which catches all traffic) or a list of rules (which catch specific paths)");
  const [, to, port] = fallback?.match(/^([a-z0-9-]+):([a-z0-9-]+)$/) ?? (fallback ? fail(`default-backend should be in format servicename:serviceport`) : []);
  const annotations = Object.fromEntries(flags.all("annotation").map((a) => (a.includes("=") ? a.split(/=(.*)/s).slice(0, 2) : fail(`annotation ${a} is invalid and should be in format key=[value]`))));
  const hosts = [...new Set(rules.map((r) => r.host))];
  const secrets = [...new Set(rules.filter((r) => r.tls).map((r) => r.secret))];
  return {
    ...typeMeta("Ingress"), metadata: { ...NEVER, name, ...(Object.keys(annotations).length ? { annotations } : {}) },
    spec: {
      ...(fallback ? { defaultBackend: backend(to!, port!) } : {}), ...(flags.get("class") ? { ingressClassName: flags.get("class") } : {}),
      ...(rules.length ? { rules: hosts.map((host) => ({ ...(host ? { host } : {}), http: { paths: rules.filter((r) => r.host === host).map((r) => r.path) } })) } : {}),
      ...(secrets.length ? { tls: secrets.map((s) => ({ hosts: [...new Set(rules.filter((r) => r.tls && r.secret === s).map((r) => r.host))].filter(Boolean), ...(s ? { secretName: s } : {}) })) } : {}),
    },
    status: { loadBalancer: {} },
  };
};

const RBAC = "rbac.authorization.k8s.io";
/** --verb=get,list --resource=pods,deployments.apps : one rule for each API group. */
const role = (kind: "Role" | "ClusterRole") => (ctx: Context): Loose => {
  const { flags } = ctx;
  const name = oneName(ctx);
  const verbs = [...new Set(flags.list("verb"))];
  const urls = kind === "ClusterRole" ? flags.list("non-resource-url") : [];
  if (!verbs.length) fail("at least one verb must be specified");
  const asked = flags.list("resource");
  if (!asked.length && !urls.length) fail("at least one resource must be specified");
  const groups = new Map<string, string[]>();
  for (const word of asked) {
    const [type, under] = word.split("/");
    const r = findResource(type) ?? fail(`the server doesn't have a resource type "${type}"`);
    groups.set(r.group, [...(groups.get(r.group) ?? []), under ? `${r.plural}/${under}` : r.plural]);
  }
  const names = flags.list("resource-name");
  return { ...typeMeta(kind), metadata: { ...NEVER, name }, rules: [...[...groups].map(([group, resources]) => ({ apiGroups: [group], ...(names.length ? { resourceNames: names } : {}), resources, verbs })), ...(urls.length ? [{ nonResourceURLs: urls, verbs }] : [])] };
};

const roleBinding = (kind: "RoleBinding" | "ClusterRoleBinding") => (ctx: Context): Loose => {
  const { flags } = ctx;
  const name = oneName(ctx);
  const [cluster, own] = [flags.get("clusterrole"), kind === "RoleBinding" ? flags.get("role") : undefined];
  if (!cluster === !own) fail(kind === "RoleBinding" ? "exactly one of clusterrole or role must be specified" : 'required flag(s) "clusterrole" not set');
  return {
    ...typeMeta(kind), metadata: { ...NEVER, name }, roleRef: { apiGroup: RBAC, kind: own ? "Role" : "ClusterRole", name: own ?? cluster },
    subjects: [
      ...flags.list("user").map((n) => ({ apiGroup: RBAC, kind: "User", name: n })), ...flags.list("group").map((n) => ({ apiGroup: RBAC, kind: "Group", name: n })),
      ...flags.list("serviceaccount").map((s) => {
        const [namespace, n, ...more] = s.split(":");
        return n && namespace && !more.length ? { kind: "ServiceAccount", name: n, namespace } : fail(`serviceaccount must be <namespace>:<name>`);
      }),
    ],
  };
};

const secret = (ctx: Context, type: string, data: Labels): Loose => ({ ...typeMeta("Secret"), data: sorted(Object.fromEntries(Object.entries(data).map(([k, v]) => [k, encode64(v)]))), metadata: { ...NEVER, name: oneName(ctx) }, type });

/** A certificate and its key, in files that look like what they should be. */
const tlsSecret = (ctx: Context): Loose => {
  const read = (flag: "cert" | "key") => {
    const path = ctx.flags.get(flag);
    if (!path) return fail("key and cert must be specified");
    const got = ctx.session.readForRedirect(path);
    return "error" in got ? fail(`open ${path}: ${got.error.toLowerCase()}`) : got.content;
  };
  const [crt, key] = [read("cert"), read("key")];
  if (!/-----BEGIN CERTIFICATE-----[^]+-----END CERTIFICATE-----/.test(crt)) fail("tls: failed to find any PEM data in certificate input");
  if (!/-----BEGIN (\w+ )*PRIVATE KEY-----[^]+-----END (\w+ )*PRIVATE KEY-----/.test(key)) fail("tls: failed to find any PEM data in key input");
  return secret(ctx, "kubernetes.io/tls", { "tls.crt": crt, "tls.key": key });
};

const registrySecret = (ctx: Context): Loose => {
  const { flags } = ctx;
  if (flags.isSet("from-file")) return secret(ctx, "kubernetes.io/dockerconfigjson", dataOf(ctx));
  const [username, password] = [required(ctx, "docker-username"), required(ctx, "docker-password")];
  const email = flags.get("docker-email");
  return secret(ctx, "kubernetes.io/dockerconfigjson", { ".dockerconfigjson": JSON.stringify({ auths: { [flags.get("docker-server") ?? "https://index.docker.io/v1/"]: { username, password, ...(email ? { email } : {}), auth: encode64(`${username}:${password}`) } } }) });
};

const quota = (ctx: Context): Loose => {
  const pairs = ctx.flags.list("hard").map((p) => p.match(/^([^=]+)=(.+)$/)?.slice(1) ?? fail(`Invalid argument syntax ${p}, expected <resource>=<value>`));
  return { ...typeMeta("ResourceQuota"), metadata: { ...NEVER, name: oneName(ctx) }, spec: pairs.length ? { hard: sorted(Object.fromEntries(pairs)) } : {}, status: {} };
};

const budget = (ctx: Context): Loose => {
  const { flags } = ctx;
  const name = oneName(ctx);
  const [min, max] = [flags.get("min-available"), flags.get("max-unavailable")];
  if (!flags.get("selector")) fail("a selector must be specified");
  if (!min === !max) fail(min ? "min-available and max-unavailable cannot be both specified" : "one of min-available or max-unavailable must be specified");
  const value = (text: string) => (/^\d+$/.test(text) ? Number(text) : text);
  return { ...typeMeta("PodDisruptionBudget"), metadata: { ...NEVER, name }, spec: { ...(min ? { minAvailable: value(min) } : { maxUnavailable: value(max!) }), selector: { matchLabels: readLabels(flags.get("selector")!) } }, status: { currentHealthy: 0, desiredHealthy: 0, disruptionsAllowed: 0, expectedPods: 0 } };
};

const priorityClass = (ctx: Context): Loose => ({ ...typeMeta("PriorityClass"), ...(ctx.flags.get("description") ? { description: ctx.flags.get("description") } : {}), globalDefault: ctx.flags.has("global-default"), metadata: { ...NEVER, name: oneName(ctx) }, preemptionPolicy: "PreemptLowerPriority", value: ctx.flags.number("value") ?? 0 });

const GENERATORS: Record<string, (ctx: Context) => Loose> = {
  deployment, job, cronjob: cronJob, ingress, quota, priorityclass: priorityClass, poddisruptionbudget: budget,
  role: role("Role"), clusterrole: role("ClusterRole"), rolebinding: roleBinding("RoleBinding"), clusterrolebinding: roleBinding("ClusterRoleBinding"),
  "secret tls": tlsSecret, "secret docker-registry": registrySecret,
  namespace: (ctx) => ({ ...typeMeta("Namespace"), metadata: { ...NEVER, name: oneName(ctx) }, spec: {}, status: {} }),
  serviceaccount: (ctx) => ({ ...typeMeta("ServiceAccount"), metadata: { ...NEVER, name: oneName(ctx) } }),
  configmap: (ctx) => {
    const name = oneName(ctx);
    const data = dataOf(ctx);
    return { ...typeMeta("ConfigMap"), ...(Object.keys(data).length ? { data: sorted(data) } : {}), metadata: { ...NEVER, name } };
  },
  "secret generic": (ctx) => {
    const name = oneName(ctx);
    const data = dataOf(ctx);
    return { ...typeMeta("Secret"), ...(Object.keys(data).length ? { data: sorted(Object.fromEntries(Object.entries(data).map(([k, v]) => [k, encode64(v)]))) } : {}), metadata: { ...NEVER, name }, ...(ctx.flags.get("type") ? { type: ctx.flags.get("type") } : {}) };
  },
  "service clusterip": service("ClusterIP"), "service nodeport": service("NodePort"), "service loadbalancer": service("LoadBalancer"), "service externalname": service("ExternalName"),
};

/** Without a file, nor something to create, or with something that is not known. */
export const unknownCreate = (words: string[]): never => fail(words.length ? `Unexpected args: [${words.join(" ")}]\nSee 'kubectl create -h' for help and examples` : `must specify one of -f and -k\n\nAvailable Commands: ${subcommands("create").join(", ")}\nSee 'kubectl create -h' for help and examples`);

/** The namespace goes in the object only when it was asked for, as the real one does with --dry-run. */
const place = (ctx: Context, o: Loose): KObject => {
  if (resourceOf(o.kind).namespaced && (ctx.flags.get("dry-run") === undefined || ctx.named)) o.metadata.namespace = ctx.namespace;
  return o as KObject;
};

export function* createKind(ctx: Context): Running<number | void> {
  const kind = ctx.flags.command.replace(/^create ?/, "");
  if (!kind) return yield* createFiles(ctx);
  const make = GENERATORS[kind];
  if (!make) return unknownCreate(ctx.flags.args);
  let o = make(ctx);
  o = place(ctx, o);
  // An annotation is not left behind when it was never there.
  const { creationTimestamp: _, ...metadata } = o.metadata;
  createObject(ctx, ctx.flags.get("dry-run") === undefined ? { ...o, metadata } : o);
}

// ---- run -----------------------------------------------------------------------------------

const readLabels = (text: string): Labels =>
  Object.fromEntries(text.split(",").map((p) => {
    const [, key, value] = p.match(/^([^=]+)=(.*)$/) ?? fail(`unexpected label spec: ${p}`);
    return [key, value];
  }));

const overridden = (o: Loose, text: string | undefined): Loose => {
  if (!text) return o;
  try {
    return mergePatch(o, parseObjects(text, "--overrides")[0]);
  } catch {
    return fail(`Invalid JSON Patch`);
  }
};

export function* run(ctx: Context): Running<number | void> {
  const { flags, cluster } = ctx;
  if (flags.args.length === 0) return void fail("NAME is required for run\nSee 'kubectl run -h' for help and examples");
  const [name, ...more] = flags.args;
  const words = [...more, ...(flags.rest ?? [])];
  const image = required(ctx, "image");
  const restart = flags.get("restart") ?? "Always";
  if (!["Always", "OnFailure", "Never"].includes(restart)) fail(`invalid restart policy: ${restart}\nSee 'kubectl run -h' for help and examples`);
  const [stdin, tty] = [flags.has("stdin"), flags.has("tty")];
  if (tty && !stdin) fail("-i/--stdin is required for containers with -t/--tty=true");
  const attach = flags.isSet("attach") ? flags.has("attach") : stdin || tty;
  if (flags.has("rm") && !attach) fail("--rm should only be used for attached containers");
  if (flags.has("rm") && flags.get("dry-run") !== undefined && flags.get("dry-run") !== "none") fail("--rm should only be used for attached containers");
  const env = flags.all("env").map((e) => {
    const [, key, value] = e.match(/^([^=]+)=(.*)$/s) ?? fail(`invalid env: ${e}`);
    return { name: key, value };
  });
  const port = flags.number("port");
  if (flags.has("expose") && !port) fail("--port must be set when exposing a service");
  const labels = flags.isSet("labels") ? readLabels(flags.all("labels").join(",")) : { run: name };
  const container: Loose = {
    ...(words.length ? { [flags.has("command") ? "command" : "args"]: words } : {}), ...(env.length ? { env } : {}), image, ...(flags.get("image-pull-policy") ? { imagePullPolicy: flags.get("image-pull-policy") } : {}), name,
    ...(port ? { ports: [{ containerPort: port }] } : {}), resources: {}, ...(flags.has("privileged") ? { securityContext: { privileged: true } } : {}), ...(stdin ? { stdin: true, stdinOnce: true } : {}), ...(tty ? { tty: true } : {}),
  };
  const annotations = flags.isSet("annotations") ? readLabels(flags.all("annotations").join(",")) : undefined;
  let pod: Loose = { ...typeMeta("Pod"), metadata: { ...NEVER, labels, name, ...(annotations ? { annotations } : {}) }, spec: { containers: [container], dnsPolicy: "ClusterFirst", restartPolicy: restart }, status: {} };
  pod = place(ctx, overridden(pod, flags.get("overrides")));
  const dry = flags.get("dry-run") !== undefined && flags.get("dry-run") !== "none";
  if (flags.has("expose") && !dry) {
    create(cluster, { ...typeMeta("Service"), metadata: { name, namespace: ctx.namespace }, spec: { ports: [{ port, protocol: "TCP", targetPort: port }], selector: labels } } as KObject);
    ctx.out(`service/${name} created`);
  }
  if (!attach || dry) return void createObject(ctx, dry ? pod : { ...pod, metadata: { ...pod.metadata, creationTimestamp: undefined } } as KObject);
  if (tty && ctx.io.in) ctx.warn("Unable to use a TTY - input is not a terminal or the right kind of file");
  delete pod.metadata.creationTimestamp;
  const made = create(cluster, pod as Pod);
  let code: number;
  let ended = false;
  try {
    if (!(yield* waitForStart(ctx, made))) return 1;
    code = yield* attachTo(ctx, made, made.spec!.containers[0] as Container, { keyboard: stdin && !ctx.io.in, hint: tty && !flags.has("quiet") });
    if (!flags.has("rm") && stdin && restart !== "Never") ctx.out(`Session ended, resume using 'kubectl attach ${name} -c ${name}${stdin ? " -i" : ""}${tty ? " -t" : ""}' command when the pod is running`);
    ended = true;
    if (code !== 0 && restart === "Never") ctx.err(`pod ${ctx.namespace}/${name} terminated (Error)`);
  } finally {
    // After Ctrl+C there is no more waiting.
    if (flags.has("rm") && ended) yield* deleteObjects(ctx, [made], { wait: true });
    else if (flags.has("rm")) deleteObjects(ctx, [made], { wait: false }).next();
  }
  return code;
}

// ---- expose ---------------------------------------------------------------------------------

export function* expose(ctx: Context): Running<number | void> {
  const { flags, cluster } = ctx;
  if (flags.args.length === 0) return void fail("You must provide one or more resources by argument or filename.");
  const { objects } = findObjects(ctx, flags.args);
  for (const o of objects) {
    if (!["Pod", "Service", "ReplicaSet", "Deployment", "ReplicationController"].includes(o.kind)) throw new KubectlError(`cannot expose a ${o.kind}.${fullName(resourceOf(o.kind)).split(".").slice(1).join(".")}`);
    let selector: Labels | undefined;
    if (flags.get("selector")) selector = Object.fromEntries((parseSelector(flags.get("selector")!) ?? []).map((r) => [r.key, r.values?.[0] ?? ""]));
    else selector = o.kind === "Pod" ? o.metadata.labels : o.kind === "Service" ? o.spec.selector : o.spec.selector?.matchLabels;
    if (!selector || !Object.keys(selector).length) throw new KubectlError(`couldn't retrieve selectors via --selector flag or introspection: ${o.kind === "Pod" ? "the pod has no labels and cannot be exposed" : "invalid label selector"}\nSee 'kubectl expose -h' for help and examples`);
    const own = o.kind === "Service" ? (o.spec.ports as Loose[]).map((p) => ({ port: p.port, protocol: p.protocol })) : ((o.kind === "Pod" ? o.spec : o.spec.template.spec).containers as Container[]).flatMap((c) => (c.ports ?? []).map((p) => ({ port: p.containerPort, protocol: p.protocol })));
    const given = flags.list("port").map((p) => (/^\d+$/.test(p) ? { port: Number(p), protocol: undefined } : fail(`strconv.Atoi: parsing "${p}": invalid syntax`)));
    const ports = given.length ? given : own;
    if (!ports.length) throw new KubectlError("couldn't find port via --port flag or introspection\nSee 'kubectl expose -h' for help and examples");
    const target = flags.get("target-port");
    const type = flags.get("type");
    if (type && !["ClusterIP", "NodePort", "LoadBalancer", "ExternalName"].includes(type)) fail(`invalid service type: ${type}`);
    const labels = flags.isSet("labels") ? readLabels(flags.get("labels")!) : o.metadata.labels;
    const made: Loose = {
      ...typeMeta("Service"), metadata: { ...NEVER, ...(labels && Object.keys(labels).length ? { labels } : {}), name: flags.get("name") || o.metadata.name },
      spec: { ...(flags.get("cluster-ip") ? { clusterIP: flags.get("cluster-ip") } : {}), ports: ports.map((p, i) => ({ ...(ports.length > 1 ? { name: `port-${i + 1}` } : {}), port: p.port, protocol: flags.get("protocol") ?? p.protocol ?? "TCP", targetPort: target ? (/^\d+$/.test(target) ? Number(target) : target) : p.port })), selector, ...(type ? { type } : {}) },
      status: { loadBalancer: {} },
    };
    place(ctx, made);
    const dry = flags.get("dry-run");
    if (dry && dry !== "none") createObject(ctx, made as KObject);
    else {
      const result = create(cluster, { ...made, metadata: { ...made.metadata, creationTimestamp: undefined } } as KObject);
      report(ctx, result, "exposed");
    }
  }
}

// ---- autoscale --------------------------------------------------------------------------------

export function* autoscale(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  const max = flags.number("max") ?? -1;
  if (max < 1) return void fail("--max=MAXPODS is required and must be at least 1, max: -1".replace("-1", String(max)));
  const min = flags.number("min") ?? -1;
  if (min > max) return void fail(`--max=MAXPODS must be larger or equal to --min=MINPODS, max: ${max}, min: ${min}`);
  if (flags.args.length === 0) return void fail("You must provide one or more resources by argument or filename.");
  const percent = flags.number("cpu-percent") ?? -1;
  for (const o of findObjects(ctx, flags.args).objects) {
    if (!["Deployment", "ReplicaSet", "StatefulSet"].includes(o.kind)) throw new KubectlError(`cannot autoscale a ${o.kind}: no matches for kind "${o.kind}" in group "autoscaling"`);
    const name = flags.get("name") || o.metadata.name;
    const hpa = place(ctx, { apiVersion: "autoscaling/v1", kind: "HorizontalPodAutoscaler", metadata: { ...NEVER, name }, spec: { maxReplicas: max, ...(min > 0 ? { minReplicas: min } : {}), scaleTargetRef: { apiVersion: o.apiVersion, kind: o.kind, name: o.metadata.name }, ...(percent > 0 ? { targetCPUUtilizationPercentage: percent } : {}) }, status: { currentReplicas: 0, desiredReplicas: 0 } });
    const dry = flags.get("dry-run");
    if (dry && dry !== "none") createObject(ctx, hpa);
    else report(ctx, create(ctx.cluster, { ...hpa, metadata: { ...hpa.metadata, creationTimestamp: undefined } }), "autoscaled");
  }
}
