import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseUrl } from "@/lib/web";
import { parseManifest } from "@/lib/yaml";
import { create, remove, update } from "./api";
import type { Cluster } from "./Cluster";
import { containerNetwork, computerNetwork } from "./network";
import { closeCluster, loadCluster, newCluster, openCluster, serializeCluster } from "./system";
import type { Deployment, EventObject, Pod, ReplicaSet } from "./types";
import { duration, matches, parseSelector } from "./util";

let cluster: Cluster;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-03-01T10:00:00Z") });
  cluster = newCluster();
  openCluster(cluster);
});
afterEach(() => {
  closeCluster(cluster);
  vi.useRealTimers();
});

const apply = (yaml: string) => parseManifest(yaml).forEach((o) => create(cluster, o as never));
const pass = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);
const pod = (name: string) => cluster.get<Pod>("Pod", "default", name);
const pods = (app: string) => cluster.list<Pod>("Pod", "default", { matchLabels: { app } });
const state = (name: string) => pod(name).status!.containerStatuses![0];
const events = (reason: string) => cluster.list<EventObject>("Event", "default").filter((e) => e.reason === reason);
const single = (name: string, container: string, more = "") => apply(`{ apiVersion: v1, kind: Pod, metadata: { name: ${name}, labels: { app: ${name} } }, spec: { ${more} containers: [{ name: c, ${container} }] } }`);
const web = (image = "nginx:1.25", more = "", replicas = 3) => `
apiVersion: apps/v1
kind: Deployment
metadata: { name: web }
spec:
  replicas: ${replicas}
  selector: { matchLabels: { app: web } }
  template:
    metadata: { labels: { app: web } }
    spec: { containers: [{ name: nginx, image: "${image}", ports: [{ containerPort: 80, name: http }] ${more} }] }
`;
const service = "{ apiVersion: v1, kind: Service, metadata: { name: web }, spec: { selector: { app: web }, ports: [{ port: 80, targetPort: http }] } }";
const ask = (from: string, url: string) => containerNetwork(cluster, pod(from).metadata.uid!).request(parseUrl(url)!, "GET");

describe("a new cluster", () => {
  it("has its node and its own programs running, and nothing left to do", () => {
    expect(cluster.list<Pod>("Pod", "kube-system").every((p) => p.status!.phase === "Running" && p.status!.containerStatuses![0].ready)).toBe(true);
    expect(cluster.list("Node").map((n) => n.metadata.name)).toEqual(["kind-control-plane"]);
    const { version } = cluster;
    pass(600);
    expect(cluster.version).toBe(version);
  });

  it("starts its programs again when someone deletes them", () => {
    remove(cluster, cluster.get("Pod", "kube-system", "etcd-kind-control-plane"));
    pass(5);
    expect(cluster.get<Pod>("Pod", "kube-system", "etcd-kind-control-plane").status!.phase).toBe("Running");
  });
});

describe("pods", () => {
  it("go from Pending to Running, with an image that takes a moment", () => {
    single("a", "image: nginx");
    expect(pod("a").status!.phase).toBe("Pending");
    expect(state("a").state.waiting!.reason).toBe("ContainerCreating");
    pass(5);
    expect(pod("a").status!.phase).toBe("Running");
    expect(state("a")).toMatchObject({ ready: true, restartCount: 0, image: "docker.io/library/nginx:latest" });
    expect(["Scheduled", "Pulling", "Pulled", "Created", "Started"].every((r) => events(r).length === 1)).toBe(true);
  });

  it("whose program ends are started again, each time later", () => {
    single("a", 'image: "busybox:1.36", command: [sh, -c, "exit 3"]');
    pass(8);
    expect(state("a").state.waiting).toMatchObject({ reason: "CrashLoopBackOff", message: expect.stringContaining("back-off 10s restarting failed container=c") });
    expect(state("a").lastState.terminated).toMatchObject({ exitCode: 3, reason: "Error" });
    const starts = events("Started")[0].count;
    pass(12);
    expect(events("Started")[0].count).toBe(starts + 1);
    expect(state("a").state.waiting!.message).toContain("back-off 20s");
  });

  it("follow their restart policy", () => {
    single("good", 'image: "busybox:1.36", command: ["true"]', "restartPolicy: Never,");
    single("bad", 'image: "busybox:1.36", command: ["false"]', "restartPolicy: Never,");
    single("once", 'image: "busybox:1.36", command: ["true"]', "restartPolicy: OnFailure,");
    pass(8);
    expect(["good", "bad", "once"].map((n) => pod(n).status!.phase)).toEqual(["Succeeded", "Failed", "Succeeded"]);
  });

  it("wait for an image that is not there", () => {
    single("a", "image: nginxx");
    pass(3.5);
    expect(state("a").state.waiting!.reason).toBe("ErrImagePull");
    pass(2);
    expect(state("a").state.waiting).toEqual({ reason: "ImagePullBackOff", message: 'Back-off pulling image "nginxx"' });
    update(cluster, { ...pod("a"), spec: { ...pod("a").spec!, containers: [{ ...pod("a").spec!.containers[0], image: "nginx:1.25" }] } });
    pass(4);
    expect(pod("a").status!.phase).toBe("Running");
  });

  it("are ended when they use more memory than they may", () => {
    single("a", 'image: polinux/stress, args: [stress, --vm, "1", --vm-bytes, 250M], resources: { limits: { memory: 100Mi } }', "restartPolicy: Never,");
    pass(8);
    expect(state("a").state.terminated).toMatchObject({ reason: "OOMKilled", exitCode: 137 });
  });

  it("run their init containers first, one after the other", () => {
    apply(`
apiVersion: v1
kind: Pod
metadata: { name: a }
spec:
  volumes: [{ name: shared, emptyDir: {} }]
  initContainers: [{ name: one, image: "busybox:1.36", command: [sh, -c, "sleep 5; echo hello > /work/index.html"], volumeMounts: [{ name: shared, mountPath: /work }] }]
  containers: [{ name: nginx, image: "nginx:1.25", volumeMounts: [{ name: shared, mountPath: /usr/share/nginx/html }] }]
`);
    pass(5);
    expect(pod("a").status!.initContainerStatuses![0].state.running).toBeDefined();
    expect(state("a").state.waiting!.reason).toBe("PodInitializing");
    pass(10);
    expect(ask("a", "localhost")).toMatchObject({ status: 200, body: "hello\n" });
  });

  it("wait when no node has room, and go on when there is", () => {
    single("big", 'image: nginx, resources: { requests: { cpu: "2" } }');
    single("other", 'image: nginx, resources: { requests: { cpu: "2" } }');
    pass(5);
    expect(pod("other").status!.phase).toBe("Pending");
    expect(events("FailedScheduling")[0].message).toBe("0/1 nodes are available: 1 Insufficient cpu. preemption: 0/1 nodes are available: 1 No preemption victims found for incoming pod.");
    remove(cluster, pod("big"));
    pass(6);
    expect(pod("other").status!.phase).toBe("Running");
  });

  it("get their settings from ConfigMaps and Secrets, and wait for the ones that are missing", () => {
    single("a", 'image: "busybox:1.36", command: [sh, -c, "echo $COLOR $KEY $(POD) ; sleep 1000"], env: [{ name: COLOR, valueFrom: { configMapKeyRef: { name: conf, key: color } } }, { name: POD, valueFrom: { fieldRef: { fieldPath: metadata.name } } }], envFrom: [{ secretRef: { name: keys } }]');
    pass(5);
    expect(state("a").state.waiting).toEqual({ reason: "CreateContainerConfigError", message: 'secret "keys" not found' });
    apply("{ apiVersion: v1, kind: Secret, metadata: { name: keys }, stringData: { KEY: s3cret } }\n---\n{ apiVersion: v1, kind: ConfigMap, metadata: { name: conf }, data: { color: blue } }");
    pass(8);
    const { id } = cluster.runs[pod("a").metadata.uid!].containers.c;
    expect(cluster.engineOf("kind-control-plane").containers.find((c) => c.id === id)!.logs!.map((l) => l.text)).toEqual(["blue s3cret a\n"]);
  });

  it("see a ConfigMap as files, that follow it some time later", () => {
    apply("{ apiVersion: v1, kind: ConfigMap, metadata: { name: page }, data: { index.html: one } }");
    single("a", 'image: "nginx:1.25", volumeMounts: [{ name: v, mountPath: /usr/share/nginx/html }]', "volumes: [{ name: v, configMap: { name: page } }],");
    pass(5);
    expect(ask("a", "localhost")).toMatchObject({ body: "one" });
    update(cluster, { ...cluster.get("ConfigMap", "default", "page"), data: { "index.html": "two" } });
    pass(5);
    expect(ask("a", "localhost")).toMatchObject({ body: "one" });
    pass(20);
    expect(ask("a", "localhost")).toMatchObject({ body: "two" });
  });

  it("take the grace period to go when their program does not listen", () => {
    single("deaf", 'image: "busybox:1.36", command: [sleep, "1000"]');
    single("polite", 'image: "nginx:1.25"');
    pass(5);
    remove(cluster, pod("deaf"));
    remove(cluster, pod("polite"));
    pass(3);
    expect(cluster.find("Pod", "default", "polite")).toBeUndefined();
    expect(pod("deaf").metadata.deletionTimestamp).toBeDefined();
    pass(30);
    expect(cluster.find("Pod", "default", "deaf")).toBeUndefined();
    expect(Object.keys(cluster.runs)).toHaveLength(cluster.list("Pod").length);
  });
});

describe("probes", () => {
  it("keep a pod out of its service until it is ready", () => {
    apply(service);
    single("a", 'image: "nginx:1.25", ports: [{ containerPort: 80, name: http }], readinessProbe: { httpGet: { path: /ready, port: http }, periodSeconds: 2 }');
    cluster.change(pod("a"), (p) => void (p.metadata.labels!.app = "web"));
    pass(8);
    expect(state("a")).toMatchObject({ ready: false, started: true });
    expect(events("Unhealthy")[0]).toMatchObject({ message: "Readiness probe failed: HTTP probe failed with statuscode: 404", type: "Warning" });
    expect(cluster.get("Endpoints", "default", "web").subsets[0].notReadyAddresses).toHaveLength(1);
    expect(ask("a", "http://web")).toEqual({ error: "refused" });
  });

  it("start again what does not answer", () => {
    single("a", 'image: "nginx:1.25", livenessProbe: { tcpSocket: { port: 8080 }, periodSeconds: 3, failureThreshold: 2 }');
    pass(8);
    expect(state("a").restartCount).toBe(1);
    expect(events("Killing")[0].message).toBe("Container c failed liveness probe, will be restarted");
    expect(events("Unhealthy")[0].message).toMatch(/^Liveness probe failed: dial tcp 10\.244\.0\.\d+:8080: connect: connection refused$/);
  });

  it("run commands", () => {
    single("a", 'image: "busybox:1.36", command: [sh, -c, "touch /tmp/ok; sleep 10; rm /tmp/ok; sleep 1000"], livenessProbe: { exec: { command: [cat, /tmp/ok] }, periodSeconds: 2, failureThreshold: 1 }');
    pass(8);
    expect(state("a").restartCount).toBe(0);
    pass(10);
    expect(events("Unhealthy")[0].message).toBe("Liveness probe failed: cat: can't open '/tmp/ok': No such file or directory\n");
    expect(state("a").restartCount).toBe(1);
  });
});

describe("deployments", () => {
  const ready = () => cluster.get<Deployment>("Deployment", "default", "web").status!;
  const change = (image: string) => {
    const d = cluster.get<Deployment>("Deployment", "default", "web");
    update(cluster, { ...d, spec: { ...d.spec!, template: { ...d.spec!.template, spec: { containers: [{ ...d.spec!.template.spec.containers[0], image }] } } } });
  };

  it("replace a pod that is deleted", () => {
    apply(web());
    pass(5);
    const [first] = pods("web");
    remove(cluster, first);
    pass(5);
    expect(pods("web")).toHaveLength(3);
    expect(pods("web").some((p) => p.metadata.name === first.metadata.name)).toBe(false);
  });

  it("change version a few pods at a time, and never have less than they should", () => {
    apply(web());
    pass(5);
    change("nginx:1.24");
    for (let i = 0; i < 40; i++) {
      expect(ready().availableReplicas).toBeGreaterThanOrEqual(3);
      expect(pods("web").filter((p) => !p.metadata.deletionTimestamp).length).toBeLessThanOrEqual(4);
      pass(0.5);
    }
    expect(ready()).toMatchObject({ updatedReplicas: 3, replicas: 3 });
    expect(cluster.list<ReplicaSet>("ReplicaSet", "default").map((r) => r.spec!.replicas).sort()).toEqual([0, 3]);
    expect(events("ScalingReplicaSet").map((e) => e.message.replace(/web-\w+/, "RS"))).toContain("Scaled down replica set RS to 2 from 3");
  });

  it("stop at a version that does not work", () => {
    apply(web());
    pass(5);
    change("nginx:nope");
    pass(20);
    expect(ready()).toMatchObject({ availableReplicas: 3, updatedReplicas: 1, unavailableReplicas: 1 });
  });

  it("take their pods with them", () => {
    apply(web());
    pass(5);
    remove(cluster, cluster.get("Deployment", "default", "web"));
    pass(3);
    expect(cluster.list("ReplicaSet", "default")).toEqual([]);
    expect(pods("web")).toEqual([]);
  });
});

describe("the network", () => {
  beforeEach(() => {
    apply(`${web("nginx:1.25", "", 2)}---\n${service}`);
    single("client", 'image: "busybox:1.36", command: [sleep, "1000"]');
    pass(6);
  });

  it("finds services by all of their names, and shares the work among the pods", () => {
    for (const name of ["web", "web.default", "web.default.svc", "web.default.svc.cluster.local"]) expect(ask("client", name)).toMatchObject({ status: 200 });
    expect(ask("client", "web.other")).toEqual({ error: "dns" });
    const hits = pods("web").map((p) => cluster.requests.get(p.metadata.uid!)?.length);
    expect(hits).toEqual([2, 2]);
  });

  it("refuses what nobody listens to, and says nothing about ports a service does not have", () => {
    expect(ask("client", `${pods("web")[0].status!.podIP}:81`)).toEqual({ error: "refused" });
    expect(ask("client", "web:81")).toEqual({ error: "timeout" });
  });

  it("has names with the namespace of whoever asks", () => {
    apply("{ apiVersion: v1, kind: Namespace, metadata: { name: other } }\n---\n{ apiVersion: v1, kind: Pod, metadata: { name: far, namespace: other }, spec: { containers: [{ name: c, image: nginx }] } }");
    pass(5);
    const far = containerNetwork(cluster, cluster.get("Pod", "other", "far").metadata.uid!);
    expect(far.lookup("web")).toBeNull();
    expect(far.lookup("web.default")!.full).toBe("web.default.svc.cluster.local");
  });

  it("opens NodePorts on the node, and keeps the rest inside", () => {
    const s = cluster.get("Service", "default", "web");
    const { nodePort } = update(cluster, { ...s, spec: { ...s.spec, type: "NodePort" } }).spec.ports[0];
    const get = (url: string) => computerNetwork(cluster).request(parseUrl(url)!, "GET");
    expect(get(`172.18.0.2:${nodePort}`)).toMatchObject({ status: 200 });
    expect(get(s.spec.clusterIP)).toEqual({ error: "timeout" });
  });
});

describe("namespaces", () => {
  it("bring an account with them, and take everything when they go", () => {
    apply("{ apiVersion: v1, kind: Namespace, metadata: { name: dev } }\n---\n{ apiVersion: v1, kind: Pod, metadata: { name: a, namespace: dev }, spec: { containers: [{ name: c, image: nginx }] } }");
    pass(5);
    expect(cluster.find("ServiceAccount", "dev", "default")).toBeDefined();
    remove(cluster, cluster.get("Namespace", undefined, "dev"));
    expect(cluster.get("Namespace", undefined, "dev").status.phase).toBe("Terminating");
    pass(8);
    expect(cluster.find("Namespace", undefined, "dev")).toBeUndefined();
    expect(cluster.list("Pod", "dev")).toEqual([]);
  });
});

describe("saving", () => {
  it("goes on where it was", () => {
    apply(`${web("nginx:1.25", "", 1)}---\n${service}`);
    single("a", 'image: "busybox:1.36", command: [sh, -c, "echo once; sleep 1000"]');
    pass(6);
    const json = serializeCluster(cluster);
    closeCluster(cluster);
    pass(3600);
    cluster = loadCluster(json);
    openCluster(cluster);
    expect(ask("a", "web")).toMatchObject({ status: 200 });
    const { version } = cluster;
    pass(60);
    expect(cluster.version).toBe(version);
    expect(state("a").restartCount).toBe(0);
  });

  it("begins again when it cannot be read", () => {
    expect(loadCluster("{").list("Node")).toHaveLength(1);
    expect(loadCluster('{"version":1}').list("Node")).toHaveLength(1);
  });
});

describe("small tools", () => {
  it("write ages as kubectl does", () => {
    expect([5, 119, 130, 600, 3600 * 3, 3600 * 5 + 120, 3600 * 26, 86400 * 3 + 7200, 86400 * 10].map((s) => duration(s * 1000))).toEqual(["5s", "119s", "2m10s", "10m", "3h", "5h2m", "26h", "3d2h", "10d"]);
  });

  it("read selectors", () => {
    const fits = (text: string, labels: Record<string, string>) => matches({ matchExpressions: parseSelector(text)! }, labels);
    expect(fits("app=web,tier!=db", { app: "web" })).toBe(true);
    expect(fits("app in (a, b),!old", { app: "b" })).toBe(true);
    expect(fits("app notin (a,b)", { app: "b" })).toBe(false);
    expect(parseSelector("a=b=c")).toBeNull();
  });
});
