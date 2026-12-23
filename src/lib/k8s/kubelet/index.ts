/**
 * The kubelet: it looks at the pods of its node and makes their containers do
 * what the pods say. What it remembers is in `cluster.runs`; what others see is
 * the status it writes in each pod.
 */
import { detailsOf } from "@/commands/docker/files";
import { cancelRestart, createProcess, forget, signalName } from "@/commands/docker/runtime";
import { newId } from "@/commands/docker/util";
import { Machine } from "@/lib/machine";
import { newFile } from "@/lib/vfs";
import type { DockerContainer, DockerImage } from "@/types/types";
import type { Cluster } from "../Cluster";
import { NodeEngine, POD_UID } from "../NodeEngine";
import { ContainerRun, newRun, PodRun } from "../run";
import { SYSTEM_IMAGES } from "../system";
import type { Condition, Container, ContainerState, ContainerStatus, Pod, PodStatus } from "../types";
import { amount, stamp } from "../util";
import { commandOf, ConfigError, environmentOf } from "./env";
import { badName, imageIdOf, imageOn, longName, pullImage, pullTime, sizeOf } from "./images";
import { hasStarted, isReadyNow, runProbes } from "./probes";
import { mountsOf, mountVolumes, refreshVolumes, removeVolumes } from "./volumes";

/** The first wait after a failure, and the longest one. */
const FIRST_WAIT = 10_000;
const LONGEST_WAIT = 300_000;
/** Running for this long without a problem forgives the ones before. */
const FORGIVEN = 600_000;
/** How long a pod takes to get its network, and to be cleaned up. */
const SANDBOX = 700;
const CLEANUP = 900;
/** A state is there for this long before the next one, so that it can be seen. */
const VISIBLE = 1_500;

/** In the order they are shown. */
const CONDITIONS = ["PodReadyToStartContainers", "Initialized", "Ready", "ContainersReady", "PodScheduled"];

const waitAfter = (times: number) => Math.min(FIRST_WAIT * 2 ** (times - 1), LONGEST_WAIT);
const longPhrase = (ms: number) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m${(ms % 60_000) / 1000}s` : `${ms / 1000}s`);
const seconds = (ms: number) => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(3)}s`);

const isSidecar = (c: Container) => c.restartPolicy === "Always";

/** What runs in a container is its own business: its record in the node's runtime. */
const recordOf = (engine: NodeEngine, id: string | undefined) => (id ? engine.containers.find((c) => c.id === id) : undefined);

class PodWorker {
  private readonly engine: NodeEngine;
  private readonly run: PodRun;
  private readonly uid: string;

  constructor(
    private readonly cluster: Cluster,
    private pod: Pod
  ) {
    this.uid = pod.metadata.uid!;
    this.engine = cluster.engineOf(pod.spec!.nodeName!);
    this.run = cluster.runs[this.uid] ??= { containers: {} };
  }

  private event(c: Container | null, type: "Normal" | "Warning", reason: string, message: string) {
    const init = c && this.pod.spec!.initContainers?.includes(c);
    this.cluster.event(this.pod, type, reason, message, "kubelet", c ? `spec.${init ? "initContainers" : "containers"}{${c.name}}` : undefined);
  }

  private runOf(c: Container): ContainerRun {
    return (this.run.containers[c.name] ??= newRun());
  }

  sync(): void {
    const { cluster, pod, run } = this;
    if (pod.metadata.deletionTimestamp) return this.terminate();
    if (pod.status?.phase === "Succeeded" || pod.status?.phase === "Failed") return;
    const now = cluster.now();
    if (!pod.status?.podIP) {
      run.due ??= now + SANDBOX;
      if (run.due <= now) {
        const problem = mountVolumes(cluster, this.engine, pod);
        if (problem) {
          this.event(null, "Warning", "FailedMount", problem);
          run.tries = (run.tries ?? 0) + 1;
          run.due = now + Math.min(1000 * 2 ** run.tries, 120_000);
        } else this.pod = { ...pod, status: { ...pod.status!, ...this.address() } };
      }
      cluster.wakeAt(run.due);
      if (!this.pod.status?.podIP) return this.report();
    } else refreshVolumes(cluster, this.engine, pod);
    const { initContainers = [], containers } = this.pod.spec!;
    for (const c of initContainers) {
      const r = this.advance(c, true);
      if (isSidecar(c) ? !hasStarted(c, r) : !(r.step === "done" && r.ended?.exitCode === 0)) return this.report();
    }
    // One after the other: an image that is being pulled holds the ones that follow.
    let held = false;
    for (const c of containers) {
      if (held && this.runOf(c).step === "new") continue;
      if (this.advance(c, false).step === "pulling") held = true;
    }
    // The sidecars go when the programs they help are done.
    if (containers.every((c) => this.runOf(c).step === "done")) for (const c of initContainers.filter(isSidecar)) this.end(c, this.runOf(c));
    this.report();
  }

  private address() {
    const node = this.cluster.find("Node", undefined, this.pod.spec!.nodeName!);
    const hostIP = node?.status.addresses.find((a: { type: string }) => a.type === "InternalIP")?.address ?? "172.18.0.2";
    const podIP = this.pod.spec!.hostNetwork ? hostIP : this.cluster.newAddress(this.pod.spec!.nodeName!);
    return { podIP, podIPs: [{ ip: podIP }] };
  }

  // ---- One container ------------------------------------------------------------------

  /** Take a container as far as it can go now. */
  private advance(c: Container, init: boolean): ContainerRun {
    const r = this.runOf(c);
    for (;;) {
      const { step, id } = r;
      this.step(c, r, init);
      if (r.step === step && r.id === id) break;
    }
    if (r.step !== "running" && r.step !== "done") this.cluster.wakeAt(r.due);
    return r;
  }

  private step(c: Container, r: ContainerRun, init: boolean): void {
    const now = this.cluster.now();
    // `kubectl set image` on the pod itself.
    if (r.image && r.image !== c.image && ["running", "pulling", "pullBackoff", "backoff"].includes(r.step)) {
      if (r.step === "running") {
        this.event(c, "Normal", "Killing", `Container ${c.name} definition changed, will be restarted`);
        this.end(c, r);
        this.next(r, 0);
      } else r.step = "new";
      r.pulls = 0;
      r.image = c.image;
      return;
    }
    switch (r.step) {
      case "new":
        r.image = c.image;
        return this.getImage(c, r);
      case "pulling":
        if (r.due <= now) this.pull(c, r);
        return;
      case "pullBackoff":
        if (r.due <= now) {
          r.settles = undefined;
          return void (r.step = "new");
        }
        if (r.settles === undefined) return;
        if (r.settles > now) return this.cluster.wakeAt(r.settles);
        r.settles = undefined;
        this.event(c, "Normal", "BackOff", `Back-off pulling image "${c.image}"`);
        this.event(c, "Warning", "Failed", "Error: ImagePullBackOff");
        r.waiting = { reason: "ImagePullBackOff", message: `Back-off pulling image "${c.image}"` };
        return;
      case "config":
        if (r.due <= now) r.step = "new";
        return;
      case "running":
        return this.watch(c, r, init);
      case "exited":
        // What is not started again is done at once.
        if (r.due <= now || !this.startsAgain(c, r, init)) this.afterEnd(c, r, init);
        return;
      case "backoff":
        if (r.due <= now) {
          r.waiting = undefined;
          r.step = "new";
        }
    }
  }

  private wait(r: ContainerRun, step: ContainerRun["step"], ms: number, reason?: string, message?: string) {
    r.step = step;
    r.due = this.cluster.now() + ms;
    if (reason) r.waiting = { reason, message };
  }

  private getImage(c: Container, r: ContainerRun): void {
    const { cluster, engine } = this;
    const bad = badName(c.image!);
    if (bad) {
      const message = `Failed to apply default image tag "${c.image}": couldn't parse image name "${c.image}": ${bad}`;
      this.event(c, "Warning", "InspectFailed", message);
      this.event(c, "Warning", "Failed", "Error: InvalidImageName");
      return this.wait(r, "config", LONGEST_WAIT, "InvalidImageName", message);
    }
    const here = imageOn(cluster, engine, c.image!);
    if (here && c.imagePullPolicy !== "Always") {
      this.event(c, "Normal", "Pulled", `Container image "${c.image}" already present on machine`);
      return this.start(c, r, here);
    }
    if (c.imagePullPolicy === "Never") {
      const message = `Container image "${c.image}" is not present with pull policy of Never`;
      this.event(c, "Warning", "ErrImageNeverPull", message);
      this.event(c, "Warning", "Failed", "Error: ErrImageNeverPull");
      return this.wait(r, "config", FIRST_WAIT, "ErrImageNeverPull", message);
    }
    this.event(c, "Normal", "Pulling", `Pulling image "${c.image}"`);
    this.wait(r, "pulling", pullTime(cluster, engine, c.image!));
    r.startedAt = cluster.now();
  }

  private pull(c: Container, r: ContainerRun): void {
    const got = pullImage(this.engine, this.cluster, c.image!);
    if ("problem" in got) {
      r.pulls++;
      this.event(c, "Warning", "Failed", `Failed to pull image "${c.image}": ${got.problem}`);
      this.event(c, "Warning", "Failed", "Error: ErrImagePull");
      this.wait(r, "pullBackoff", waitAfter(r.pulls), "ErrImagePull", got.problem);
      r.settles = this.cluster.now() + VISIBLE;
      return;
    }
    r.pulls = 0;
    const took = seconds(r.due - r.startedAt!);
    this.event(c, "Normal", "Pulled", `Successfully pulled image "${c.image}" in ${took} (${took} including waiting). Image size: ${sizeOf(got.image)} bytes.`);
    this.start(c, r, got.image);
  }

  /** Create the container and run it. */
  private start(c: Container, r: ContainerRun, image: DockerImage): void {
    const { cluster, engine, pod } = this;
    let env: Record<string, string>;
    try {
      env = environmentOf(cluster, pod, c);
      const { runAsNonRoot } = { ...pod.spec!.securityContext, ...c.securityContext };
      const user = this.userOf(c);
      if (runAsNonRoot && (user ?? (detailsOf(engine, image.id, c.image!).config.user || "0")) === "0") throw new ConfigError(`container has runAsNonRoot and image will run as root (pod: "${pod.metadata.name}_${pod.metadata.namespace}(${this.uid})", container: ${c.name})`);
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      this.event(c, "Warning", "Failed", `Error: ${e.message}`);
      return this.wait(r, "config", 5_000, "CreateContainerConfigError", e.message);
    }
    // Only the last one that ended is kept.
    if (r.previous) forget(engine, r.previous);
    r.previous = r.id;
    const argv = commandOf(engine, image, c, env);
    const id = (r.id = newId());
    const limit = c.resources?.limits ?? {};
    const record: DockerContainer = {
      id, name: `k8s_${c.name}_${pod.metadata.name}_${pod.metadata.namespace}_${this.uid}_${r.restarts}`, image: c.image!, imageId: image.id, status: "created", ports: [], created: new Date().toISOString(),
      argv, env: Object.entries(env).map(([k, v]) => `${k}=${v}`), workdir: c.workingDir, user: this.userOf(c), hostname: pod.spec!.hostNetwork ? pod.spec!.nodeName : pod.spec!.hostname ?? pod.metadata.name.slice(0, 63),
      tty: c.tty || undefined, stdin: c.stdin || undefined, mounts: mountsOf(cluster, engine, pod, c), networks: [], logs: [],
      labels: { [POD_UID]: this.uid, "io.kubernetes.container.name": c.name },
      host: { ...(limit.memory ? { Memory: amount(limit.memory) } : {}), ...(limit.cpu ? { NanoCpus: amount(limit.cpu) * 1e9 } : {}), ...(c.securityContext?.readOnlyRootFilesystem ? { ReadonlyRootfs: true } : {}) },
    };
    engine.setContainers([...engine.containers, record]);
    this.event(c, "Normal", "Created", `Created container ${c.name}`);
    Object.assign(r, { startedAt: cluster.now(), probes: {}, waiting: undefined, ended: undefined, step: "running" });
    const problem = launch(cluster, engine, pod, id);
    if (problem) {
      const message = `failed to create containerd task: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: ${problem}: unknown`;
      this.event(c, "Warning", "Failed", `Error: ${message}`);
      const at = stamp(cluster.now());
      r.ended = { exitCode: 128, reason: "StartError", message, startedAt: stamp(0), finishedAt: at, containerID: `containerd://${id}` };
      r.waiting = { reason: "RunContainerError", message };
      return this.wait(r, "exited", VISIBLE);
    }
    this.event(c, "Normal", "Started", `Started container ${c.name}`);
    engine.processes.get(id)?.step();
  }

  private userOf(c: Container): string | undefined {
    const { runAsUser, runAsGroup } = { ...this.pod.spec!.securityContext, ...c.securityContext };
    return runAsUser === undefined ? undefined : `${runAsUser}${runAsGroup === undefined ? "" : `:${runAsGroup}`}`;
  }

  private watch(c: Container, r: ContainerRun, init: boolean): void {
    if (!this.engine.processes.has(r.id!)) return this.noteEnd(r);
    if (init && !isSidecar(c)) return;
    const reason = runProbes(this.cluster, this.engine, this.pod, c, r, Object.hasOwn(SYSTEM_IMAGES, c.image!));
    if (!reason) return;
    this.event(c, "Normal", "Killing", reason);
    this.end(c, r);
  }

  /** Ask a program to end. Returns whether it did by itself: one that does not listen is killed when the grace period is over. */
  private end(c: Container, r: ContainerRun): boolean {
    const process = this.engine.processes.get(r.id ?? "");
    if (!process || r.step !== "running") return true;
    const image = recordOf(this.engine, r.id);
    const listened = process.stop(signalName(detailsOf(this.engine, image?.imageId, c.image!).config.stopSignal ?? "TERM") ?? "TERM");
    this.noteEnd(r);
    return listened;
  }

  /** It is not running any more: keep how it ended. */
  private noteEnd(r: ContainerRun): void {
    const { exitCode = 137, oomKilled } = recordOf(this.engine, r.id) ?? {};
    r.ended = { exitCode, reason: oomKilled ? "OOMKilled" : exitCode === 0 ? "Completed" : "Error", startedAt: stamp(r.startedAt!), finishedAt: stamp(this.cluster.now()), containerID: `containerd://${r.id}` };
    this.wait(r, "exited", VISIBLE);
  }

  /** The next start, `ms` from now. */
  private next(r: ContainerRun, ms: number): void {
    r.last = r.ended;
    r.restarts++;
    this.wait(r, "backoff", ms);
  }

  private startsAgain(c: Container, r: ContainerRun, init: boolean): boolean {
    const { restartPolicy = "Always" } = this.pod.spec!;
    const good = r.ended!.exitCode === 0;
    return isSidecar(c) || (init ? !good && restartPolicy !== "Never" : restartPolicy === "Always" || (restartPolicy === "OnFailure" && !good));
  }

  private afterEnd(c: Container, r: ContainerRun, init: boolean): void {
    r.waiting = undefined;
    if (!this.startsAgain(c, r, init)) return void (r.step = "done");
    if (this.cluster.now() - r.startedAt! > FORGIVEN) r.crashes = 0;
    // The first time it is started again at once.
    if (r.crashes++ === 0) return this.next(r, 0);
    const wait = waitAfter(r.crashes - 1);
    const where = `${this.pod.metadata.name}_${this.pod.metadata.namespace}(${this.uid})`;
    this.event(c, "Warning", "BackOff", `Back-off restarting failed container ${c.name} in pod ${where}`);
    this.next(r, wait);
    r.waiting = { reason: "CrashLoopBackOff", message: `back-off ${longPhrase(wait)} restarting failed container=${c.name} pod=${where}` };
  }

  // ---- The end of the pod ----------------------------------------------------------------

  private terminate(): void {
    const { cluster, pod, run, engine } = this;
    const now = cluster.now();
    if (run.endAt === undefined) {
      let deaf = false;
      let ran = false;
      for (const c of [...pod.spec!.containers, ...(pod.spec!.initContainers ?? [])]) {
        const r = run.containers[c.name];
        if (r?.step !== "running") continue;
        ran = true;
        this.event(c, "Normal", "Killing", `Stopping container ${c.name}`);
        if (!this.end(c, r)) deaf = true;
      }
      // One that does not listen gets the whole grace period before it is killed.
      run.endAt = deaf ? Date.parse(pod.metadata.deletionTimestamp!) + CLEANUP : now + (ran ? CLEANUP : 0);
    }
    if (run.endAt > now) {
      cluster.wakeAt(run.endAt);
      return this.report();
    }
    cleanUp(cluster, engine, this.uid);
    cluster.drop(pod);
  }

  // ---- What others see -------------------------------------------------------------------

  private statusOf(c: Container, init: boolean, blocked: boolean): ContainerStatus {
    const r = this.run.containers[c.name] ?? newRun();
    const terminated = r.ended && r.step !== "backoff" && r.step !== "new" ? { terminated: r.ended } : undefined;
    let state: ContainerState;
    if (r.step === "running") state = { running: { startedAt: stamp(r.startedAt!) } };
    else if (r.waiting) state = { waiting: { reason: r.waiting.reason, ...(r.waiting.message ? { message: r.waiting.message } : {}) } };
    else if (terminated) state = terminated;
    else state = { waiting: { reason: blocked || (init && r.step !== "new") ? "PodInitializing" : this.pod.spec!.initContainers?.length && !init ? "PodInitializing" : "ContainerCreating" } };
    const ready = init && !isSidecar(c) ? r.step === "done" && r.ended?.exitCode === 0 : isReadyNow(c, r);
    const got = r.id !== undefined;
    return { name: c.name, image: got ? longName(r.image ?? c.image!) : c.image!, imageID: got ? imageIdOf(r.image ?? c.image!) : "", ...(got ? { containerID: `containerd://${r.id}` } : {}), ready, started: hasStarted(c, r), restartCount: r.restarts, state, lastState: r.last ? { terminated: r.last } : {} };
  }

  private report(): void {
    const { cluster } = this;
    const { initContainers = [], containers, restartPolicy = "Always" } = this.pod.spec!;
    const done = (c: Container) => (isSidecar(c) ? hasStarted(c, this.runOf(c)) : this.runOf(c).step === "done" && this.runOf(c).ended?.exitCode === 0);
    const firstOpen = initContainers.findIndex((c) => !done(c));
    const over = containers.every((c) => this.run.containers[c.name]?.step === "done");
    const initialized = firstOpen === -1 || over;
    const inits = initContainers.map((c, i) => this.statusOf(c, true, i > firstOpen && firstOpen !== -1));
    const mains = containers.map((c) => this.statusOf(c, false, !initialized));

    let phase: PodStatus["phase"];
    const broken = initContainers.some((c) => !isSidecar(c) && this.run.containers[c.name]?.step === "done" && this.run.containers[c.name].ended?.exitCode !== 0);
    if (broken) phase = "Failed";
    else if (!initialized || mains.some((s) => s.state.waiting && !s.lastState.terminated)) phase = "Pending";
    else if (over && restartPolicy !== "Always") phase = mains.every((s) => s.state.terminated?.exitCode === 0) ? "Succeeded" : "Failed";
    else phase = "Running";

    const unready = [...inits.filter((s, i) => isSidecar(initContainers[i]) && !s.ready), ...mains.filter((s) => !s.ready)].map((s) => s.name);
    const ended = phase === "Succeeded" ? { reason: "PodCompleted" } : phase === "Failed" ? { reason: "PodFailed" } : null;
    const why = ended ?? { reason: "ContainersNotReady", message: `containers with unready status: [${unready.join(" ")}]` };
    const set = (list: Condition[], type: string, ok: boolean, no: { reason?: string; message?: string } = {}, yes: { reason?: string } = {}) => cluster.condition(list, { type, status: ok ? "True" : "False", ...(ok ? yes : no) });
    const running = this.pod.status!.podIP !== undefined;
    let conditions = this.pod.status!.conditions ?? [];
    conditions = set(conditions, "PodReadyToStartContainers", running && !ended);
    const pending = initContainers.filter((c) => !done(c)).map((c) => c.name);
    conditions = set(conditions, "Initialized", initialized, { reason: "ContainersNotInitialized", message: `containers with incomplete status: [${pending.join(" ")}]` }, ended?.reason === "PodCompleted" ? ended : {});
    conditions = set(conditions, "Ready", unready.length === 0 && !ended, why);
    conditions = set(conditions, "ContainersReady", unready.length === 0 && !ended, why);
    conditions = [...conditions].sort((a, b) => CONDITIONS.indexOf(a.type) - CONDITIONS.indexOf(b.type));
    const hostIP = this.pod.status!.hostIP ?? this.cluster.find("Node", undefined, this.pod.spec!.nodeName!)?.status.addresses[0].address;
    this.pod = cluster.change(this.pod, (p) => {
      const { podIP, podIPs } = this.pod.status!;
      p.status = { ...p.status!, ...(podIP ? { podIP, podIPs } : {}), phase, conditions, hostIP, hostIPs: [{ ip: hostIP! }], startTime: p.status!.startTime ?? stamp(cluster.now()), ...(inits.length ? { initContainerStatuses: inits } : {}), containerStatuses: mains };
    });
  }
}

/** The files Kubernetes writes in a container when it starts. */
const writeManaged = (cluster: Cluster, engine: NodeEngine, pod: Pod, id: string) => {
  const fs = engine.files.get(id);
  const { namespace } = pod.metadata;
  const name = recordOf(engine, id)!.hostname!;
  if (!fs?.isDir("/etc")) return;
  const more = (pod.spec!.hostAliases ?? []).map((h: { ip: string; hostnames: string[] }) => `${h.ip}\t${h.hostnames.join("\t")}\n`).join("");
  const full = pod.spec!.subdomain ? `${name}.${pod.spec!.subdomain}.${namespace}.svc.cluster.local\t${name}` : name;
  const file = (path: string, content: string) => fs.put(path, newFile("", content, "root"));
  file("/etc/hosts", `# Kubernetes-managed hosts file.\n127.0.0.1\tlocalhost\n::1\tlocalhost ip6-localhost ip6-loopback\nfe00::0\tip6-localnet\nfe00::0\tip6-mcastprefix\nfe00::1\tip6-allnodes\nfe00::2\tip6-allrouters\n${pod.status!.podIP}\t${full}\n${more ? `\n# Entries added by HostAliases.\n${more}` : ""}`);
  file("/etc/hostname", `${name}\n`);
  file("/etc/resolv.conf", pod.spec!.dnsPolicy === "Default" || pod.spec!.hostNetwork ? "nameserver 172.18.0.1\noptions ndots:0\n" : `search ${namespace}.svc.cluster.local svc.cluster.local cluster.local\nnameserver ${cluster.dns}\noptions ndots:5\n`);
};

/** Another line in the log of a program of the cluster. */
const note = (record: DockerContainer, text: string) => {
  const logs = (record.logs ??= []);
  logs.push({ at: Date.now(), text });
  if (logs.length > 500) logs.shift();
};

/** Make the main process of a container, ready for its first step. Returns why it cannot be. */
const launch = (cluster: Cluster, engine: NodeEngine, pod: Pod, id: string, muted = false): string | null => {
  const record = recordOf(engine, id)!;
  const machine = new Machine(true, undefined, cluster.portsOf(pod.metadata.uid!, id));
  const about = SYSTEM_IMAGES[record.image];
  // The programs of the cluster have their own words to say.
  if (about && !record.logs?.length) record.logs = about.log(pod).map((text, i) => ({ at: cluster.now() + i, text: `${text}\n`, err: true }));
  const process = createProcess(engine, record, { machine, muted: muted || !!about });
  if ("reason" in process) {
    engine.update(id, { status: "stopped", exitCode: 128 });
    return process.reason;
  }
  for (const [port, server] of about?.serves?.(cluster, (text) => note(record, text)) ?? []) machine.servers.set(port, server);
  writeManaged(cluster, engine, pod, id);
  engine.update(id, { status: "running", startedAt: record.startedAt ?? new Date().toISOString() });
  return null;
};

/** Take away everything a pod had on its node. */
const cleanUp = (cluster: Cluster, engine: NodeEngine, uid: string) => {
  for (const c of engine.containers.filter((x) => x.labels?.[POD_UID] === uid)) {
    cancelRestart(engine, c.id);
    forget(engine, c.id);
  }
  removeVolumes(engine, uid);
  delete cluster.runs[uid];
  cluster.ports.delete(uid);
  cluster.requests.delete(uid);
};

export const kubelets = (cluster: Cluster): void => {
  const pods = cluster.list<Pod>("Pod").filter((p) => p.spec!.nodeName);
  for (const pod of pods) new PodWorker(cluster, pod).sync();
  // Pods that were deleted at once (--force --grace-period=0) leave their containers behind.
  const known = new Set(pods.map((p) => p.metadata.uid!));
  for (const uid of Object.keys(cluster.runs)) if (!known.has(uid)) for (const engine of cluster.nodes.values()) cleanUp(cluster, engine, uid);
};

/** Bring back the programs that were running when the page was closed. */
export const wakeContainers = (cluster: Cluster): void => {
  for (const pod of cluster.list<Pod>("Pod")) {
    if (!pod.spec!.nodeName) continue;
    const engine = cluster.engineOf(pod.spec!.nodeName);
    for (const { id, step } of Object.values(cluster.runs[pod.metadata.uid!]?.containers ?? {})) {
      if (step !== "running" || !id || !recordOf(engine, id)) continue;
      const process = engine.processes.get(id);
      if (process) process.resume();
      else if (!launch(cluster, engine, pod, id, (recordOf(engine, id)!.logs?.length ?? 0) > 0)) engine.processes.get(id)?.step();
    }
  }
};

export const holdContainers = (cluster: Cluster): void => {
  for (const engine of cluster.nodes.values()) for (const p of engine.processes.values()) p.hold();
};
