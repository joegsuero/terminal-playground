/** Getting images to a node: from the registries Docker uses, from the computer's own Docker, and those of the cluster itself. */
import { imageSpec } from "@/commands/docker/catalog";
import { detailsOf } from "@/commands/docker/files";
import { ensureImage } from "@/commands/docker/images";
import { executable } from "@/commands/docker/packages";
import { digestOf, splitName } from "@/commands/docker/registry";
import { DockerError, findImage, noise, parseRef, parseSize, refString, stableId } from "@/commands/docker/util";
import { BINARY } from "@/lib/vfs";
import type { DockerImage } from "@/types/types";
import type { NodeEngine } from "../NodeEngine";
import type { Cluster } from "../Cluster";
import { SYSTEM_IMAGES } from "../system";

/** "nginx" -> "docker.io/library/nginx:latest", as the container runtime writes it. */
export const longName = (ref: string): string => {
  const r = parseRef(ref);
  const { domain, path } = splitName(r.repository);
  return `${domain ?? "docker.io"}/${domain || path.includes("/") ? path : `library/${path}`}:${r.tag}`;
};
export const imageIdOf = (ref: string): string => {
  const r = parseRef(ref);
  return `${longName(ref).replace(/:[^:/]*$/, "")}@${digestOf(splitName(r.repository).path, r.tag)}`;
};

/** Why these words cannot be the name of an image, or null. */
export const badName = (ref: string): string | null => {
  const { path } = splitName(parseRef(ref).repository);
  if (/[A-Z]/.test(path)) return `invalid reference format: repository name (${path.includes("/") ? path : `library/${path}`}) must be lowercase`;
  return /^[\w./:@-]+$/.test(ref) && !/[:/]$/.test(ref) ? null : "invalid reference format";
};

const put = (engine: NodeEngine, image: DockerImage) => engine.setImages([...engine.images.filter((i) => i.id !== image.id && !(i.repository === image.repository && i.tag === image.tag)), image]);

/** An image of the cluster's own programs: one file that says it is running. */
const system = (engine: NodeEngine, ref: string): DockerImage | undefined => {
  if (!Object.hasOwn(SYSTEM_IMAGES, ref)) return undefined;
  const { size, command, port } = SYSTEM_IMAGES[ref];
  const r = parseRef(ref);
  const id = `sha256:${stableId(ref)}`;
  engine.contents[id] = {
    base: "scratch", tag: r.tag, changes: { [command[0]]: executable(`${BINARY}service`) },
    config: { entrypoint: command, cmd: [], env: ["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"], workdir: "", user: "", ports: [port ?? 0], volumes: [] },
  };
  return { id, repository: r.repository, tag: r.tag, size, created: new Date(0).toISOString() };
};

/** Images that the documentation of Kubernetes uses, and the one of Docker Hub that each behaves like. */
const LIKE: Record<string, { base: string; cmd?: string[]; adds?: string[] }> = {
  "registry.k8s.io/nginx-slim": { base: "nginx" },
  "registry.k8s.io/nginx": { base: "nginx" },
  "registry.k8s.io/busybox": { base: "busybox" },
  "curlimages/curl": { base: "alpine", cmd: ["curl", "--help"], adds: ["/usr/bin/curl"] },
};

const example = (engine: NodeEngine, ref: string): DockerImage | undefined => {
  const r = parseRef(ref);
  if (!Object.hasOwn(LIKE, r.repository)) return undefined;
  const { base, cmd, adds = [] } = LIKE[r.repository];
  const spec = imageSpec(base)!;
  const id = `sha256:${stableId(ref)}`;
  engine.contents[id] = { base, tag: "latest", changes: Object.fromEntries(adds.map((path) => [path, executable()])), ...(cmd ? { config: { ...spec.config, cmd } } : {}) };
  return { id, repository: r.repository, tag: r.tag, size: spec.size, created: new Date(0).toISOString() };
};

/** The image, if the node has it. What was built with Docker on this computer is on the node too. */
export const imageOn = (cluster: Cluster, engine: NodeEngine, ref: string): DockerImage | undefined => {
  const here = findImage(engine, ref) ?? system(engine, ref);
  if (here) {
    if (!engine.images.includes(here)) put(engine, here);
    return here;
  }
  const own = findImage(cluster.docker, ref);
  if (!own) return undefined;
  const { base, tag, changes, os, config } = cluster.docker.contents[own.id] ?? detailsOf(cluster.docker, own.id, ref);
  engine.contents[own.id] = { base, tag, changes, os, config };
  put(engine, own);
  return own;
};

/** Seconds a pull takes, by the size of the image. One that is there already only has to be checked. */
export const pullTime = (cluster: Cluster, engine: NodeEngine, ref: string): number => {
  const known = findImage(engine, ref);
  const seed = noise(ref + cluster.version);
  if (known) return 500 + seed * 700;
  return 1200 + seed * 1300;
};

export const sizeOf = (image: DockerImage) => Math.round(parseSize(image.size) * 0.385);

/** Pull it. Returns what the runtime says when it cannot. */
export const pullImage = (engine: NodeEngine, cluster: Cluster, ref: string): { image: DockerImage } | { problem: string } => {
  const mine = system(engine, ref) ?? example(engine, ref);
  if (mine) {
    put(engine, mine);
    return { image: mine };
  }
  const name = longName(ref);
  const failed = `failed to pull and unpack image "${name}": failed to resolve reference "${name}"`;
  const { domain, path } = splitName(parseRef(ref).repository);
  // What was pushed with `docker push` is on the same (simulated) Docker Hub.
  engine.hub = cluster.docker.hub;
  let why: string;
  try {
    const { image, err } = ensureImage(engine, refString(parseRef(ref)), { policy: "always" });
    if (image) return { image };
    why = err ?? "";
  } catch (e) {
    if (!(e instanceof DockerError)) throw e;
    why = e.message;
  }
  if (/manifest unknown/.test(why)) return { problem: `rpc error: code = NotFound desc = ${failed}: ${name}: not found` };
  if (/no such host|connection refused/.test(why) && domain) return { problem: `${failed}: failed to do request: Head "https://${domain}/v2/${path}/manifests/${parseRef(ref).tag}": dial tcp: lookup ${domain.split(":")[0]} on 172.18.0.1:53: no such host` };
  return { problem: `${failed}: pull access denied, repository does not exist or may require authorization: server message: insufficient_scope: authorization failed` };
};
