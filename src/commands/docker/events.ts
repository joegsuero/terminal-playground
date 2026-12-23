/** What happens in the daemon, as `docker events` tells it. */
import type { DockerEngine } from "@/lib/DockerEngine";
import type { DockerContainer } from "@/types/types";
import { out } from "@/commands/linux/util";
import { applyFormat } from "./template";
import { attachments, DockerCommandFunction, fail, hasLabel, keep, noise, readOptions, timeOption } from "./util";

export interface DockerEvent {
  /** 1, 2, 3... since the page opened. */
  n: number;
  /** Milliseconds since 1970. */
  at: number;
  type: "container" | "image" | "volume" | "network" | "builder" | "daemon";
  action: string;
  id: string;
  attributes: Record<string, string>;
}

/** The daemon remembers this many. */
const KEPT = 256;

export const emit = (engine: DockerEngine, type: DockerEvent["type"], action: string, id: string, attributes: Record<string, string> = {}): void => {
  engine.events.push({ n: (engine.events[engine.events.length - 1]?.n ?? 0) + 1, at: Date.now(), type, action, id, attributes });
  if (engine.events.length > KEPT) engine.events.splice(0, engine.events.length - KEPT);
};

export const emitContainer = (engine: DockerEngine, c: DockerContainer, action: string, more: Record<string, string> = {}): void =>
  emit(engine, "container", action, c.id, { ...c.labels, image: c.image, name: c.name, ...more });

/** A container joins or leaves its networks. */
export const emitNetworks = (engine: DockerEngine, c: DockerContainer, action: "connect" | "disconnect"): void => {
  for (const { name } of attachments(c)) {
    const network = engine.networks.find((n) => n.name === name);
    if (network) emit(engine, "network", action, network.id, { container: c.id, name, type: network.driver });
  }
};

/** Nanoseconds nobody measured here: the same ones each time an event is shown. */
const nanos = (e: DockerEvent) => String(Math.floor(noise(e.id + e.action + e.at) * 1e6)).padStart(6, "0");
const time = (e: DockerEvent) => new Date(e.at).toISOString().replace("Z", `${nanos(e)}Z`);

const show = (e: DockerEvent, format?: string): string => {
  const attributes = Object.fromEntries(Object.entries(e.attributes).sort(([a], [b]) => (a < b ? -1 : 1)));
  if (format === undefined) {
    const list = Object.entries(attributes).map(([k, v]) => `${k}=${v}`).join(", ");
    return `${time(e)} ${e.type} ${e.action} ${e.id}${list && ` (${list})`}`;
  }
  // The daemon still sends the old names of these fields.
  const old = e.type === "container" ? { status: e.action, id: e.id, from: e.attributes.image } : e.type === "image" ? { status: e.action, id: e.id } : {};
  const all = { ...old, Type: e.type, Action: e.action, Actor: { ID: e.id, Attributes: attributes }, scope: "local", time: Math.floor(e.at / 1000), timeNano: Number(`${e.at}${nanos(e)}`) };
  if (format === "json" || format === "{{json .}}") return JSON.stringify(all).replace(/"timeNano":[^}]+/, `"timeNano":${e.at}${nanos(e)}`);
  return applyFormat(format, { ...all, Status: e.action, ID: e.id, From: e.attributes.image ?? "", Scope: "local", Time: all.time, TimeNano: `${e.at}${nanos(e)}` });
};

const TYPES = new Set(["container", "image", "volume", "network", "daemon", "plugin", "service", "node", "secret", "config", "builder"]);

export const events: DockerCommandFunction = function* (args, engine, { io }) {
  const o = readOptions("events", args);
  if (o.positional.length > 0) fail(`"docker events" accepts no arguments.\nSee 'docker events --help'.\n\nUsage:  docker events [OPTIONS]\n\nGet real time events from the server`);
  const since = timeOption(o, "--since");
  const until = timeOption(o, "--until");
  const format = o.get("--format");
  const named = (type: string) => (e: DockerEvent, v: string) =>
    (e.type === type && (e.id === v || e.id.startsWith(v) || e.attributes.name === v || e.attributes.name?.split(":")[0] === v)) || (type === "container" ? e.attributes.container === v : type === "image" && e.type === "container" && (e.attributes.image === v || e.attributes.image?.split(":")[0] === v));
  const filters = o.all("-f", "--filter");
  for (const f of filters) if (f.startsWith("type=") && !TYPES.has(f.slice(5))) fail(`Error response from daemon: invalid filter '${f}'`);
  const wanted = (list: DockerEvent[]) =>
    keep(list, filters, {
      type: (e, v) => e.type === v,
      event: (e, v) => e.action === v || e.action.split(":")[0] === v,
      container: named("container"),
      image: named("image"),
      network: named("network"),
      volume: named("volume"),
      daemon: (e) => e.type === "daemon",
      scope: (_, v) => v === "local",
      label: (e, v) => hasLabel(e.attributes, v),
    });
  let seen = since === undefined ? engine.events[engine.events.length - 1]?.n ?? 0 : 0;
  for (;;) {
    const list = wanted(engine.events.filter((e) => e.n > seen && (since === undefined || e.at >= since) && (until === undefined || e.at <= until)));
    seen = engine.events[engine.events.length - 1]?.n ?? seen;
    if (list.length > 0) io.write([out(list.map((e) => show(e, format)).join("\n"))]);
    // In a pipe nothing would come out until it ends.
    if (until === undefined ? !io.interpreter.isWatched(io) : Date.now() >= until) return 0;
    yield { wait: 200 };
  }
};
