/** The environment and the command of a container, from its manifest. */
import { detailsOf } from "@/commands/docker/files";
import type { DockerImage } from "@/types/types";
import type { Cluster } from "../Cluster";
import { decode64 } from "../defaults";
import type { NodeEngine } from "../NodeEngine";
import type { Container, EnvVar, KObject, Loose, Pod, Service } from "../types";
import { amount } from "../util";

/** The manifest names something that is not there: the container waits for it. */
export class ConfigError extends Error {}

/** What is in a ConfigMap or a Secret, as text. */
export const contentsOf = (o: KObject): Record<string, string> => {
  const plain = (o.data ?? {}) as Record<string, string>;
  if (o.kind !== "Secret") return plain;
  return Object.fromEntries(Object.entries(plain).map(([k, v]) => [k, decode64(v) ?? ""]));
};

/** "metadata.labels['app']" -> its value in this pod. */
export const fieldOf = (pod: Pod, path: string): string => {
  const entry = path.match(/^metadata\.(labels|annotations)\['(.+)'\]$/);
  if (entry) return pod.metadata[entry[1] as "labels" | "annotations"]?.[entry[2]] ?? "";
  if (path === "metadata.labels" || path === "metadata.annotations") return Object.entries(pod.metadata[path.slice(9) as "labels"] ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}="${v}"`).join("\n");
  const value = path.split(".").reduce<Loose>((o, k) => o?.[k], pod);
  return value === undefined ? "" : String(value);
};

export const resourceOfContainer = (pod: Pod, own: Container, ref: { resource: string; containerName?: string; divisor?: string }): string => {
  const c = pod.spec!.containers.find((x) => x.name === ref.containerName) ?? own;
  const [what, name] = ref.resource.split(".") as ["requests" | "limits", string];
  const value = amount(c.resources?.[what]?.[name]) || (what === "limits" ? (name === "cpu" ? 4 : 8_192_000_000) : 0);
  return String(Math.ceil(value / (ref.divisor && ref.divisor !== "0" ? amount(ref.divisor) : 1)));
};

/** The variables that tell a container where the services are: the ones that were there before it. */
const serviceLinks = (cluster: Cluster, pod: Pod): [string, string][] => {
  const known = cluster.list<Service>("Service", pod.metadata.namespace).filter((s) => s.spec!.clusterIP && s.spec!.clusterIP !== "None" && (pod.spec!.enableServiceLinks !== false));
  const api = cluster.find<Service>("Service", "default", "kubernetes");
  const all = api && !known.includes(api) ? [...known, api] : known;
  return all.flatMap((s) => {
    const name = s.metadata.name.toUpperCase().replace(/-/g, "_");
    const { clusterIP: ip, ports = [] } = s.spec!;
    if (!ports[0]) return [];
    const url = (p: { protocol?: string; port: number }) => `${(p.protocol ?? "TCP").toLowerCase()}://${ip}:${p.port}`;
    return [
      [`${name}_SERVICE_HOST`, ip!],
      [`${name}_SERVICE_PORT`, String(ports[0].port)],
      ...ports.filter((p) => p.name).map((p) => [`${name}_SERVICE_PORT_${p.name!.toUpperCase().replace(/-/g, "_")}`, String(p.port)]),
      [`${name}_PORT`, url(ports[0])],
      ...ports.flatMap((p) => {
        const proto = (p.protocol ?? "TCP").toUpperCase();
        const head = `${name}_PORT_${p.port}_${proto}`;
        return [[head, url(p)], [`${head}_PROTO`, proto.toLowerCase()], [`${head}_PORT`, String(p.port)], [`${head}_ADDR`, ip!]];
      }),
    ] as [string, string][];
  });
};

/** "$(NAME)" is another variable; "$$(NAME)" is those very characters. */
export const expand = (text: string, env: Record<string, string>) =>
  text.replace(/\$\$|\$\(([^)]+)\)/g, (all, name: string | undefined) => (name === undefined ? "$" : Object.hasOwn(env, name) ? env[name] : all));

const valueOf = (cluster: Cluster, pod: Pod, c: Container, e: EnvVar, env: Record<string, string>): string | undefined => {
  const { configMapKeyRef, secretKeyRef, fieldRef, resourceFieldRef } = e.valueFrom ?? {};
  const ref = configMapKeyRef ?? secretKeyRef;
  if (ref) {
    const kind = configMapKeyRef ? "ConfigMap" : "Secret";
    const source = cluster.find(kind, pod.metadata.namespace, ref.name);
    if (!source) {
      if (ref.optional) return undefined;
      throw new ConfigError(`${kind.toLowerCase()} "${ref.name}" not found`);
    }
    const value = contentsOf(source)[ref.key];
    if (value === undefined && !ref.optional) throw new ConfigError(`couldn't find key ${ref.key} in ${kind} ${pod.metadata.namespace}/${ref.name}`);
    return value;
  }
  if (fieldRef) return fieldOf(pod, fieldRef.fieldPath);
  if (resourceFieldRef) return resourceOfContainer(pod, c, resourceFieldRef);
  return expand(e.value ?? "", env);
};

/** Every variable of a container. Throws a ConfigError when it names something that is missing. */
export const environmentOf = (cluster: Cluster, pod: Pod, c: Container): Record<string, string> => {
  const env: Record<string, string> = Object.fromEntries(serviceLinks(cluster, pod));
  for (const { prefix = "", configMapRef, secretRef } of c.envFrom ?? []) {
    const ref = configMapRef ?? secretRef;
    if (!ref) continue;
    const kind = configMapRef ? "ConfigMap" : "Secret";
    const source = cluster.find(kind, pod.metadata.namespace, ref.name);
    if (source) for (const [k, v] of Object.entries(contentsOf(source))) env[prefix + k] = v;
    else if (!ref.optional) throw new ConfigError(`${kind.toLowerCase()} "${ref.name}" not found`);
  }
  for (const e of c.env ?? []) {
    const value = valueOf(cluster, pod, c, e, env);
    if (value !== undefined) env[e.name] = value;
  }
  return env;
};

/** `command` takes the place of the image's entrypoint, and `args` of its command. */
export const commandOf = (engine: NodeEngine, image: DockerImage, c: Container, env: Record<string, string>): string[] => {
  const { config } = detailsOf(engine, image.id, c.image!);
  const words = c.command?.length ? [...c.command, ...(c.args ?? [])] : [...config.entrypoint, ...(c.args?.length ? c.args : config.cmd)];
  return words.map((w) => expand(w, env));
};
