/**
 * What ingress-nginx does in a cluster made as the guide of kind says: it has
 * ports 80 and 443 of the node, which are those of this computer too, and
 * passes each request to the service that the rules of the Ingresses name.
 */
import { stamp } from "@/commands/docker/serve";
import { redirect, reply, Server, WebRequest, WebResponse } from "@/lib/web";
import type { Cluster } from "./Cluster";
import { endpointOf, reachAddress } from "./network";
import type { KObject, Loose, Service } from "./types";

export const INGRESS_IMAGE = "registry.k8s.io/ingress-nginx/controller:v1.11.1";
export const INGRESS_CLASS = "nginx";
const NAMESPACE = "ingress-nginx";
const COMPONENT = "nginx-ingress-controller";
const PREFIX = "nginx.ingress.kubernetes.io/";
/** How long until an Ingress has an address. */
const ADDRESS_AFTER = 5_000;

/** The pages nginx has for what goes wrong. */
const page = (status: number): WebResponse => {
  const made = reply(status, "text/html", "");
  const reason = status === 503 ? "Service Temporarily Unavailable" : status === 504 ? "Gateway Time-out" : made.reason;
  return { ...made, reason, body: `<html>\n<head><title>${status} ${reason}</title></head>\n<body>\n<center><h1>${status} ${reason}</h1></center>\n<hr><center>nginx</center>\n</body>\n</html>\n` };
};

/** The ones this controller looks after: of its class, or of none. */
const served = (cluster: Cluster) => cluster.list("Ingress").filter((i) => !i.metadata.deletionTimestamp && [INGRESS_CLASS, undefined].includes(i.spec.ingressClassName ?? i.metadata.annotations?.["kubernetes.io/ingress.class"]));

interface Location {
  ingress: KObject;
  /** "" for any. */
  host: string;
  path: string;
  type: string;
  backend: Loose;
}

export const locationsOf = (ingress: KObject): Location[] => [
  ...((ingress.spec.rules ?? []) as Loose[]).flatMap((r) => (r.http?.paths ?? []).map((p: Loose) => ({ ingress, host: (r.host ?? "").toLowerCase(), path: p.path || "/", type: p.pathType, backend: p.backend }))),
  ...(ingress.spec.defaultBackend ? [{ ingress, host: "", path: "/", type: "Prefix", backend: ingress.spec.defaultBackend }] : []),
];

const option = (l: Location, name: string): string | undefined => l.ingress.metadata.annotations?.[PREFIX + name];

/** What a path of the request leaves in the pattern of a location, or null when it is not for it. */
const fits = (l: Location, path: string): RegExpMatchArray | null => {
  if (option(l, "use-regex") === "true" || option(l, "rewrite-target") !== undefined) {
    try {
      return path.match(new RegExp(`^${l.path}`, "i"));
    } catch {
      return null;
    }
  }
  const start = l.path.replace(/(.)\/$/, "$1");
  const same = l.type === "Exact" ? path === l.path : start === "/" || path === start || path.startsWith(`${start}/`);
  return same ? [path] : null;
};

/** As nginx chooses: first the host, by its whole name before a pattern, and among its paths the longest. */
const choose = (all: Location[], host: string, path: string): { location: Location; found: RegExpMatchArray } | undefined => {
  const mine = [host, `*.${host.split(".").slice(1).join(".")}`, ""].map((h) => all.filter((l) => l.host === h)).find((list) => list.length > 0) ?? [];
  const order = (l: Location) => l.path.length + (l.type === "Exact" ? 0.5 : 0);
  return mine.sort((a, b) => order(b) - order(a)).flatMap((location) => {
    const found = fits(location, path);
    return found ? [{ location, found }] : [];
  })[0];
};

/** Take a request to one of the pods of the service. Returns its answer, and what the log says about it. */
const pass = (cluster: Cluster, l: Location, request: WebRequest, from: string): { answer: WebResponse; upstream: string; to?: string } => {
  const namespace = l.ingress.metadata.namespace!;
  const { name, port } = l.backend?.service ?? {};
  const upstream = `${namespace}-${name}-${port?.number ?? port?.name}`;
  const service = cluster.find<Service>("Service", namespace, name ?? "");
  const wanted = service?.spec!.ports?.find((p) => (port?.name ? p.name === port.name : p.port === port?.number));
  const target = service && wanted ? endpointOf(cluster, service, wanted.port, request.from) : "none";
  if (typeof target === "string") return { answer: page(503), upstream };
  const to = `${target.ip}:${target.port}`;
  const found = reachAddress(cluster, target.ip, target.port, from);
  if (typeof found === "string") return { answer: page(found === "timeout" ? 504 : 502), upstream, to };
  return { answer: found.server.answer({ ...request, from }) ?? page(502), upstream, to };
};

/** The two ports of the controller. @param log takes each line of its log. */
export const ingressServers = (cluster: Cluster, log: (text: string) => void): [port: number, server: Server][] => {
  const answer = (request: WebRequest, secure: boolean): WebResponse => {
    const controller = cluster.list("Pod", NAMESPACE)[0]?.status?.podIP ?? "";
    const host = request.host.replace(/:\d+$/, "").toLowerCase();
    const [path, query] = request.path.split(/(\?.*)/s);
    const all = served(cluster).flatMap(locationsOf);
    const chosen = choose(all, host, path);
    let result: ReturnType<typeof pass> = { answer: page(404), upstream: "upstream-default-backend" };
    if (chosen) {
      const { location, found } = chosen;
      const secured = (location.ingress.spec.tls as Loose[] | undefined)?.some((t) => !t.hosts?.length || t.hosts.includes(host));
      if ((secured && !secure && option(location, "ssl-redirect") !== "false") || (!secure && option(location, "force-ssl-redirect") === "true")) result = { answer: redirect(308, `https://${host}${request.path}`, page(308)), upstream: "" };
      else {
        const target = option(location, "rewrite-target");
        const rewritten = target === undefined ? path : target.replace(/\$(\d)/g, (_, n) => found[Number(n)] ?? "") || "/";
        result = pass(cluster, location, { ...request, path: rewritten + (query ?? "") }, controller);
      }
    }
    const { answer: given, upstream, to } = result;
    const size = given.body.length;
    log(`${request.from} - ${request.user?.split(":")[0] ?? "-"} [${stamp.access()}] "${request.method} ${request.path} HTTP/${secure ? "2.0" : "1.1"}" ${given.status} ${size} "-" "${request.agent}" ${70 + request.path.length + host.length} 0.00${to ? 2 : 0} [${upstream}] [] ${to ?? "-"} ${to ? size : "-"} ${to ? "0.002" : "-"} ${to ? given.status : "-"} ${Math.random().toString(16).slice(2, 18).padEnd(16, "0").repeat(2)}\n`);
    // The certificate it has when nobody gives it one.
    return secure ? { ...given, untrusted: "CN=Kubernetes Ingress Controller Fake Certificate,O=Acme Co" } : given;
  };
  return [[80, { answer: (r) => answer(r, false) }], [443, { answer: (r) => answer(r, true) }]];
};

/** The controller takes note of each Ingress, and says where it answers. */
export const ingresses = (cluster: Cluster): void => {
  const works = cluster.list("Pod", NAMESPACE).some((p) => p.metadata.labels?.["app.kubernetes.io/component"] === "controller" && p.status?.conditions?.some((c: Loose) => c.type === "Ready" && c.status === "True"));
  if (!works) return;
  for (const i of served(cluster)) {
    if (i.status?.loadBalancer?.ingress) continue;
    const say = () => cluster.event(i, "Normal", "Sync", "Scheduled for sync", COMPONENT);
    if (!cluster.list("Event", i.metadata.namespace).some((e) => e.involvedObject.uid === i.metadata.uid)) say();
    const due = Date.parse(i.metadata.creationTimestamp!) + ADDRESS_AFTER;
    if (due > cluster.now()) {
      cluster.wakeAt(due);
      continue;
    }
    cluster.change(i, (o) => void (o.status = { loadBalancer: { ingress: [{ hostname: "localhost" }] } }));
    say();
  }
};

/** Why the controller does not let an Ingress in: another one has the same host and path. */
export const ingressClash = (cluster: Cluster, o: KObject): string | undefined => {
  const others = served(cluster).filter((i) => i.metadata.uid !== o.metadata.uid && !(i.metadata.name === o.metadata.name && i.metadata.namespace === o.metadata.namespace)).flatMap(locationsOf);
  const mine = locationsOf(o).find((l) => others.some((x) => x.host === l.host && x.path === l.path));
  const other = mine && others.find((x) => x.host === mine.host && x.path === mine.path)!.ingress.metadata;
  return other && `admission webhook "validate.nginx.ingress.kubernetes.io" denied the request: host "${mine.host || "_"}" and path "${mine.path}" is already defined in ingress ${other.namespace}/${other.name}`;
};

/** Everything `kubectl apply` puts there. */
const LABELS = "app.kubernetes.io/instance: ingress-nginx, app.kubernetes.io/name: ingress-nginx, app.kubernetes.io/part-of: ingress-nginx, app.kubernetes.io/version: 1.11.1";
const SELECTOR = "app.kubernetes.io/component: controller, app.kubernetes.io/instance: ingress-nginx, app.kubernetes.io/name: ingress-nginx";
export const INGRESS_OBJECTS = `
{ apiVersion: v1, kind: Namespace, metadata: { name: ${NAMESPACE}, labels: { app.kubernetes.io/instance: ingress-nginx, app.kubernetes.io/name: ingress-nginx } } }
---
{ apiVersion: v1, kind: ServiceAccount, metadata: { name: ingress-nginx, namespace: ${NAMESPACE}, labels: { ${LABELS} } } }
---
{ apiVersion: networking.k8s.io/v1, kind: IngressClass, metadata: { name: ${INGRESS_CLASS}, labels: { app.kubernetes.io/component: controller, ${LABELS} } }, spec: { controller: k8s.io/ingress-nginx } }
---
apiVersion: v1
kind: Service
metadata: { name: ingress-nginx-controller, namespace: ${NAMESPACE}, labels: { app.kubernetes.io/component: controller, ${LABELS} } }
spec: { type: NodePort, selector: { ${SELECTOR} }, ports: [{ appProtocol: http, name: http, port: 80, targetPort: http }, { appProtocol: https, name: https, port: 443, targetPort: https }] }
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: ingress-nginx-controller, namespace: ${NAMESPACE}, labels: { app.kubernetes.io/component: controller, ${LABELS} } }
spec:
  minReadySeconds: 0
  selector: { matchLabels: { ${SELECTOR} } }
  strategy: { type: RollingUpdate, rollingUpdate: { maxUnavailable: 1 } }
  template:
    metadata: { labels: { app.kubernetes.io/component: controller, ${LABELS} } }
    spec:
      serviceAccountName: ingress-nginx
      nodeSelector: { ingress-ready: "true", kubernetes.io/os: linux }
      terminationGracePeriodSeconds: 0
      tolerations: [{ effect: NoSchedule, key: node-role.kubernetes.io/master, operator: Equal }, { effect: NoSchedule, key: node-role.kubernetes.io/control-plane, operator: Equal }]
      containers:
        - name: controller
          image: ${INGRESS_IMAGE}
          args: [/nginx-ingress-controller, --election-id=ingress-nginx-leader, --controller-class=k8s.io/ingress-nginx, --ingress-class=nginx, --configmap=$(POD_NAMESPACE)/ingress-nginx-controller, --watch-ingress-without-class=true, --publish-status-address=localhost]
          env: [{ name: POD_NAME, valueFrom: { fieldRef: { fieldPath: metadata.name } } }, { name: POD_NAMESPACE, valueFrom: { fieldRef: { fieldPath: metadata.namespace } } }]
          ports: [{ containerPort: 80, hostPort: 80, name: http }, { containerPort: 443, hostPort: 443, name: https }]
          livenessProbe: { failureThreshold: 5, httpGet: { path: /healthz, port: 10254 }, initialDelaySeconds: 10 }
          readinessProbe: { httpGet: { path: /healthz, port: 10254 }, initialDelaySeconds: 10 }
          resources: { requests: { cpu: 100m, memory: 90Mi } }
`;
