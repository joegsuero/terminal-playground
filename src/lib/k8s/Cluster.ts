/**
 * The simulated cluster: a store of objects, the clock, and the nodes that run
 * the containers. The controllers (controllers/index.ts) look at the objects
 * and change them until there is nothing left to do; then the cluster waits for
 * the next thing that takes time: an image that is being pulled, a probe, a
 * container that will be started again.
 *
 * Every pane shares one cluster. Timers only run while it is awake.
 */
import type { DockerEngine } from "@/lib/DockerEngine";
import type { ParsedUrl, WebResult } from "@/lib/web";
import { ApiError, notFound } from "./errors";
import { containerNetwork, PodPorts } from "./network";
import { NodeEngine, POD_UID } from "./NodeEngine";
import { fullName, resourceOf } from "./resources";
import type { PodRun } from "./run";
import type { Condition, EventObject, KObject, LabelSelector } from "./types";
import { copy, hex, matches, newUid, same, stamp } from "./util";

export interface Change {
  version: number;
  type: "ADDED" | "MODIFIED" | "DELETED";
  object: KObject;
}

/** A port of this computer that `kubectl port-forward` has. */
export interface Forward {
  request(url: ParsedUrl, method: string, data?: string): WebResult;
}

export interface ClusterData {
  /** The computer kubectl runs on, with its Docker. */
  docker?: string;
  version?: number;
  objects: KObject[];
  runs?: Record<string, PodRun>;
  nodes?: Record<string, string>;
  addresses?: Record<string, number>;
}

/** How many changes a `kubectl get -w` can be behind. */
const KEPT_CHANGES = 2000;
/** Events that are kept for the next visit. */
const SAVED_EVENTS = 200;
const HOUR = 3_600_000;
/** Rounds of the controllers before giving up on them agreeing. */
const MAX_ROUNDS = 60;

/** Kinds that count how many times their spec changed. */
const GENERATIONS = new Set(["Deployment", "ReplicaSet", "DaemonSet", "StatefulSet", "Job", "CronJob", "Ingress", "NetworkPolicy", "PodDisruptionBudget"]);

export type Controller = (cluster: Cluster) => void;

export class Cluster {
  version = 1000;
  /** Kind -> "namespace/name" -> object. */
  private readonly store = new Map<string, Map<string, KObject>>();
  /** The last changes, oldest first. */
  private changes: Change[] = [];
  /** What each kubelet knows about its pods, by uid. */
  readonly runs: Record<string, PodRun> = {};
  /** The container runtime of each node. */
  readonly nodes = new Map<string, NodeEngine>();
  /** Ports the programs of each pod listen on: its containers share them. */
  readonly ports = new Map<string, Map<string, PodPorts>>();
  /** Last address given on each node. */
  readonly addresses: Record<string, number> = {};
  /** Local port -> what `kubectl port-forward` sends there. */
  readonly forwards = new Map<number, Forward>();
  /** Whose turn it is, by service port. */
  readonly turns = new Map<string, number>();
  /** When each pod was asked for something lately: what its CPU use comes from. */
  readonly requests = new Map<string, number[]>();

  /** Address of the cluster's name server, and the one pods see the node with. */
  readonly dns = "10.96.0.10";
  readonly gateway = "10.244.0.1";

  private controllers: Controller[] = [];
  private settling = false;
  private next = Infinity;
  private timer?: ReturnType<typeof setTimeout>;
  private awake = false;
  /** While the cluster is being set up its clock is behind. */
  private behind = 0;

  /** @param docker the Docker of the computer: images built there are on every node too. */
  constructor(readonly docker: DockerEngine) {}

  now(): number {
    return Date.now() - this.behind;
  }

  // ---- Objects ----------------------------------------------------------------

  private table(kind: string): Map<string, KObject> {
    let table = this.store.get(kind);
    if (!table) this.store.set(kind, (table = new Map()));
    return table;
  }

  private static key(kind: string, namespace: string | undefined, name: string) {
    return resourceOf(kind).namespaced ? `${namespace ?? "default"}/${name}` : name;
  }

  /** Objects are never changed in place: `save` puts a new one. */
  list<T extends KObject = KObject>(kind: string, namespace?: string, selector?: LabelSelector): T[] {
    const all = [...this.table(kind).values()] as T[];
    return all.filter((o) => (namespace === undefined || o.metadata.namespace === namespace) && (!selector || matches(selector, o.metadata.labels)));
  }

  find<T extends KObject = KObject>(kind: string, namespace: string | undefined, name: string): T | undefined {
    return this.table(kind).get(Cluster.key(kind, namespace, name)) as T | undefined;
  }

  get<T extends KObject = KObject>(kind: string, namespace: string | undefined, name: string): T {
    const found = this.find<T>(kind, namespace, name);
    if (!found) throw notFound(fullName(resourceOf(kind)), name);
    return found;
  }

  byUid(kind: string, uid: string): KObject | undefined {
    return this.list(kind).find((o) => o.metadata.uid === uid);
  }

  private record(type: Change["type"], object: KObject) {
    this.changes.push({ version: this.version, type, object });
    if (this.changes.length > KEPT_CHANGES) this.changes.splice(0, KEPT_CHANGES / 2);
  }

  /** What happened after a version, for whoever watches. */
  since(version: number): Change[] {
    let from = this.changes.length;
    while (from > 0 && this.changes[from - 1].version > version) from--;
    return this.changes.slice(from);
  }

  /** Put a new object. It is complete already: see api.ts for what people create. */
  add<T extends KObject>(object: T): T {
    const { kind, metadata } = object;
    const { name, generateName, ...rest } = metadata;
    const made = {
      ...object,
      metadata: { ...(generateName ? { generateName } : {}), ...rest, name, uid: metadata.uid ?? newUid(), resourceVersion: String(++this.version), ...(object.spec !== undefined && GENERATIONS.has(kind) ? { generation: 1 } : {}), creationTimestamp: stamp(this.now()) },
    } as T;
    if (!resourceOf(kind).namespaced) delete made.metadata.namespace;
    this.table(kind).set(Cluster.key(kind, metadata.namespace, name), made);
    this.record("ADDED", made);
    return made;
  }

  /**
   * Put a changed object in the place of the old one. Returns the one that is
   * kept: the old one when nothing changed.
   */
  save<T extends KObject>(object: T): T {
    const { kind, metadata } = object;
    const key = Cluster.key(kind, metadata.namespace, metadata.name);
    const old = this.table(kind).get(key) as T | undefined;
    if (!old) throw notFound(fullName(resourceOf(kind)), metadata.name);
    if (same(old, object)) return old;
    const changed = old.metadata.generation !== undefined && !same(old.spec, object.spec);
    const made = { ...object, metadata: { ...metadata, resourceVersion: String(++this.version), ...(changed ? { generation: old.metadata.generation! + 1 } : {}) } } as T;
    this.table(kind).set(key, made);
    this.record("MODIFIED", made);
    return made;
  }

  /** Change an object with a function that works on a copy. Nothing happens if it is gone. */
  change<T extends KObject>(object: T, edit: (draft: T) => void): T {
    const now = this.find<T>(object.kind, object.metadata.namespace, object.metadata.name);
    if (!now || now.metadata.uid !== object.metadata.uid) return object;
    const draft = copy(now);
    edit(draft);
    return this.save(draft);
  }

  /** Take an object out for good. */
  drop(object: KObject): void {
    const { kind, metadata } = object;
    const key = Cluster.key(kind, metadata.namespace, metadata.name);
    const old = this.table(kind).get(key);
    if (!old || old.metadata.uid !== metadata.uid) return;
    this.version++;
    this.table(kind).delete(key);
    this.record("DELETED", { ...old, metadata: { ...old.metadata, resourceVersion: String(this.version) } });
  }

  // ---- Events and conditions ------------------------------------------------------

  /** Say something about an object. The same thing again only counts up. */
  event(about: KObject, type: EventObject["type"], reason: string, message: string, component: string, fieldPath?: string): void {
    const { kind, apiVersion, metadata } = about;
    const namespace = metadata.namespace ?? "default";
    const at = stamp(this.now());
    const host = component === "kubelet" ? (kind === "Node" ? metadata.name : (about.spec as { nodeName?: string } | undefined)?.nodeName) : undefined;
    const old = this.list<EventObject>("Event", namespace).find((e) => e.involvedObject.uid === metadata.uid && e.reason === reason && e.message === message && e.involvedObject.fieldPath === fieldPath);
    if (old) return void this.save({ ...old, count: old.count + 1, lastTimestamp: at });
    this.add<EventObject>({
      apiVersion: "v1", kind: "Event", metadata: { name: `${metadata.name}.${hex(16)}`, namespace }, type, reason, message, count: 1, firstTimestamp: at, lastTimestamp: at,
      involvedObject: { kind, namespace: metadata.namespace, name: metadata.name, uid: metadata.uid, apiVersion, ...(fieldPath ? { fieldPath } : {}) },
      source: { component, ...(host ? { host } : {}) }, reportingComponent: component, reportingInstance: host ?? "",
    });
  }

  /** Set a condition in a list of them, with the time only when it changes. */
  condition(list: Condition[], next: Condition, updated = false): Condition[] {
    const at = stamp(this.now());
    const old = list.find((c) => c.type === next.type);
    const changed = !old || old.status !== next.status;
    const news = changed || old.reason !== next.reason || old.message !== next.message;
    const made: Condition = { ...next, lastTransitionTime: changed ? at : old.lastTransitionTime, ...(updated ? { lastUpdateTime: news ? at : old!.lastUpdateTime } : {}) };
    return old ? list.map((c) => (c === old ? made : c)) : [...list, made];
  }

  // ---- Moving on --------------------------------------------------------------------

  use(controllers: Controller[]): void {
    this.controllers = controllers;
  }

  /** Something will be due at this time. */
  wakeAt(time: number): void {
    this.next = Math.min(this.next, time);
  }

  /** Do everything that can be done now. */
  settle(): void {
    if (this.settling) return;
    this.settling = true;
    try {
      this.forgetOldEvents();
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const { version } = this;
        this.next = Infinity;
        for (const c of this.controllers) c(this);
        if (this.version === version) break;
      }
    } finally {
      this.settling = false;
    }
    this.arm();
  }

  private forgetOldEvents() {
    const limit = stamp(this.now() - HOUR);
    for (const e of this.list<EventObject>("Event")) if (e.lastTimestamp < limit) this.drop(e);
  }

  private arm() {
    clearTimeout(this.timer);
    if (!this.awake || this.next === Infinity) return;
    this.timer = setTimeout(() => this.settle(), Math.min(Math.max(0, this.next - this.now()), HOUR));
  }

  /** A program ended by itself: look at it as soon as it has finished ending. */
  readonly poke = (): void => {
    if (this.settling) return;
    this.next = 0;
    this.arm();
  };

  /** Run a piece of the past at full speed, up to now: how a cluster that was there before is made. */
  rehearse(ago: number, start: () => void): void {
    this.behind = ago;
    start();
    for (let i = 0; i < 500; i++) {
      this.settle();
      const wait = this.next - this.now();
      if (wait === Infinity || this.now() + wait > Date.now()) break;
      this.behind -= Math.max(0, wait);
    }
    this.behind = 0;
    this.forgetOldEvents();
  }

  /** The page shows it: time goes on. */
  open(): void {
    this.awake = true;
    this.settle();
  }

  close(): void {
    this.awake = false;
    clearTimeout(this.timer);
  }

  // ---- Nodes ------------------------------------------------------------------------

  addNode(name: string, engine: NodeEngine): void {
    engine.onStop = this.poke;
    engine.network = (id) => containerNetwork(this, engine.containers.find((c) => c.id === id)?.labels?.[POD_UID] ?? "");
    this.nodes.set(name, engine);
  }

  engineOf(node: string): NodeEngine {
    const engine = this.nodes.get(node);
    if (!engine) throw new ApiError("InternalError", `Get "https://${node}:10250/": dial tcp: lookup ${node}: no such host`);
    return engine;
  }

  /** The ports of one container, which the others of its pod see too. */
  portsOf(uid: string, containerId: string): PodPorts {
    let pod = this.ports.get(uid);
    if (!pod) this.ports.set(uid, (pod = new Map()));
    for (const [id, old] of pod) if (old.size === 0) pod.delete(id);
    const own = new PodPorts(pod);
    pod.set(containerId, own);
    return own;
  }

  /** The next free address for a pod of a node. */
  newAddress(node: string): string {
    const n = (this.addresses[node] = (this.addresses[node] ?? 1) + 1);
    return `10.244.${[...this.nodes.keys()].indexOf(node) + Math.floor(n / 254)}.${(n % 254) + 1}`;
  }

  // ---- Saving -------------------------------------------------------------------------

  snapshot(): ClusterData {
    return {
      docker: this.docker.serialize(),
      version: this.version,
      objects: [...this.store].flatMap(([kind, table]) => (kind === "Event" ? [...table.values()].slice(-SAVED_EVENTS) : [...table.values()])),
      runs: this.runs,
      nodes: Object.fromEntries([...this.nodes].map(([name, engine]) => [name, engine.serialize()])),
      addresses: this.addresses,
    };
  }

  /** Put back what `snapshot` returned. */
  load(data: ClusterData): void {
    this.version = data.version ?? this.version;
    for (const o of data.objects) this.table(o.kind).set(Cluster.key(o.kind, o.metadata.namespace, o.metadata.name), o);
    Object.assign(this.runs, data.runs);
    Object.assign(this.addresses, data.addresses);
    for (const [name, json] of Object.entries(data.nodes ?? {})) this.addNode(name, NodeEngine.load(name, json));
  }
}
