/** The volumes of a pod: directories of its node. */
import { transfer } from "@/lib/mounts";
import { modeToString } from "@/lib/mode";
import { newDirectory, newFile } from "@/lib/vfs";
import type { Cluster } from "../Cluster";
import type { NodeEngine } from "../NodeEngine";
import type { Container, Loose, Pod, Volume } from "../types";
import { contentsOf, fieldOf, resourceOfContainer } from "./env";

const CA = `-----BEGIN CERTIFICATE-----
MIIDBTCCAe2gAwIBAgIIG4cQxFYwvmMwDQYJKoZIhvcNAQELBQAwFTETMBEGA1UE
AxMKa3ViZXJuZXRlczAeFw0yNDEyMDEwOTAwMDBaFw0zNDExMjkwOTA1MDBaMBUx
c2ltdWxhdGVkLWNlcnRpZmljYXRlLW9mLXRoZS1wbGF5Z3JvdW5kLW5vdC1yZWFs
-----END CERTIFICATE-----
`;
export const ROOT_CA = CA;

export const podDirectory = (pod: Pod) => `/var/lib/kubelet/pods/${pod.metadata.uid}`;
/** Where Kubernetes keeps each type of volume in the directory of the pod. */
const PLACES: Record<string, string> = { configMap: "configmap", secret: "secret", emptyDir: "empty-dir", projected: "projected", downwardAPI: "downward-api" };
const typeOf = (v: Volume) => Object.keys(v).find((k) => k !== "name") ?? "emptyDir";

/** Where the claim of a volume is on the node, once it has one. */
export const claimPath = (cluster: Cluster, namespace: string | undefined, claim: string): string | undefined => {
  const volume = cluster.find("PersistentVolumeClaim", namespace, claim)?.spec.volumeName;
  const pv = volume && cluster.find("PersistentVolume", undefined, volume);
  return pv ? pv.spec.hostPath?.path ?? pv.spec.local?.path : undefined;
};

const sourceOf = (cluster: Cluster, pod: Pod, v: Volume): string => {
  const type = typeOf(v);
  if (type === "hostPath") return v.hostPath!.path.replace(/(.)\/+$/, "$1");
  if (type === "persistentVolumeClaim") return claimPath(cluster, pod.metadata.namespace, v.persistentVolumeClaim!.claimName) ?? "/dev/null";
  return `${podDirectory(pod)}/volumes/kubernetes.io~${PLACES[type] ?? type}/${v.name}`;
};

type Files = Record<string, { content: string; mode?: number }>;

const pick = (all: Record<string, string>, items: { key: string; path: string; mode?: number }[] | undefined, optional: boolean | undefined): Files | string => {
  if (!items) return Object.fromEntries(Object.entries(all).map(([k, content]) => [k, { content }]));
  const missing = items.find((i) => all[i.key] === undefined);
  if (missing && !optional) return `references non-existent config key: ${missing.key}`;
  return Object.fromEntries(items.filter((i) => all[i.key] !== undefined).map((i) => [i.path, { content: all[i.key], mode: i.mode }]));
};

const downward = (pod: Pod, items: Loose[] = []): Files => Object.fromEntries(items.map((i) => [i.path, { content: i.fieldRef ? fieldOf(pod, i.fieldRef.fieldPath) : resourceOfContainer(pod, pod.spec!.containers[0], i.resourceFieldRef) }]));

/** The files of a volume that comes from an object of the cluster. A text says why they cannot be written. */
const filesOfSource = (cluster: Cluster, pod: Pod, v: Loose): Files | string => {
  const from = (kind: "ConfigMap" | "Secret", name: string, items: Loose, optional?: boolean) => {
    const o = cluster.find(kind, pod.metadata.namespace, name);
    if (!o) return optional ? {} : `${kind.toLowerCase()} "${name}" not found`;
    return pick(contentsOf(o), items, optional);
  };
  if (v.configMap) return from("ConfigMap", v.configMap.name, v.configMap.items, v.configMap.optional);
  if (v.secret) return from("Secret", v.secret.secretName ?? v.secret.name, v.secret.items, v.secret.optional);
  if (v.downwardAPI) return downward(pod, v.downwardAPI.items);
  if (v.serviceAccountToken) return { [v.serviceAccountToken.path]: { content: "eyJhbGciOiJSUzI1NiIsImtpZCI6InBsYXlncm91bmQifQ.c2ltdWxhdGVkLXRva2Vu.bm90LWEtcmVhbC1zaWduYXR1cmU" } };
  const all: Files = {};
  for (const s of v.projected?.sources ?? []) {
    const some = filesOfSource(cluster, pod, s);
    if (typeof some === "string") return some;
    Object.assign(all, some);
  }
  return all;
};

/** What the objects behind a volume were like: when it changes, so do the files. */
const versionOf = (cluster: Cluster, pod: Pod, v: Loose): string => {
  const sources = v.projected ? v.projected.sources : [v];
  return sources.map((s: Loose) => (s.configMap ? cluster.find("ConfigMap", pod.metadata.namespace, s.configMap.name) : s.secret ? cluster.find("Secret", pod.metadata.namespace, s.secret.secretName ?? s.secret.name) : undefined)?.metadata.resourceVersion ?? "").join(",");
};

/** Make a directory of the node, with the ones above it: they belong to root. */
export const makeDirectory = (engine: NodeEngine, path: string, mode = "drwxr-xr-x") => {
  const parts = path.split("/").slice(1);
  parts.forEach((_, i) => {
    const at = `/${parts.slice(0, i + 1).join("/")}`;
    if (!engine.host.exists(at)) engine.host.put(at, newDirectory("", i === parts.length - 1 ? mode : "drwxr-xr-x", "root"));
  });
};

const write = (engine: NodeEngine, dir: string, files: Files, mode: number) => {
  const { host } = engine;
  makeDirectory(engine, dir);
  for (const old of host.list(dir)) if (!Object.keys(files).some((f) => f.split("/")[0] === old.name)) host.remove(`${dir}/${old.name}`, true);
  for (const [path, f] of Object.entries(files)) {
    const at = `${dir}/${path}`;
    makeDirectory(engine, at.slice(0, at.lastIndexOf("/")));
    host.put(at, newFile("", f.content, "root", modeToString(f.mode ?? mode, "-")));
  }
};

const isWritten = (v: Volume) => !!(v.configMap ?? v.secret ?? v.projected ?? v.downwardAPI);

/** How long the kubelet takes to see that a ConfigMap changed. In a real cluster it can be more than a minute. */
const REFRESH = 20_000;

/** Get the volumes ready. Returns what is missing, in the words of its event, or null. */
export const mountVolumes = (cluster: Cluster, engine: NodeEngine, pod: Pod): string | null => {
  const seen = (cluster.runs[pod.metadata.uid!].seen ??= {});
  for (const v of pod.spec!.volumes ?? []) {
    const at = sourceOf(cluster, pod, v);
    if (v.hostPath) {
      const { type } = v.hostPath;
      const item = engine.host.getItem(at);
      const refuse = (what: string) => `MountVolume.SetUp failed for volume "${v.name}" : hostPath type check failed: ${v.hostPath!.path} is not a ${what}`;
      if (type === "Directory" && item?.type !== "directory") return refuse("directory");
      if (type === "File" && item?.type !== "file") return refuse("file");
      if (type === "FileOrCreate" && !item) engine.host.writeFile(at, "");
      else if (!item) makeDirectory(engine, at);
    } else if (isWritten(v)) {
      const files = filesOfSource(cluster, pod, v);
      if (typeof files === "string") return `MountVolume.SetUp failed for volume "${v.name}" : ${files}`;
      write(engine, at, files, v.configMap?.defaultMode ?? v.secret?.defaultMode ?? v.projected?.defaultMode ?? 0o644);
      seen[v.name] = versionOf(cluster, pod, v);
    } else makeDirectory(engine, at, "drwxrwxrwx");
  }
  return null;
};

/** Bring what changed in ConfigMaps and Secrets to the files, some time later. */
export const refreshVolumes = (cluster: Cluster, engine: NodeEngine, pod: Pod): void => {
  const run = cluster.runs[pod.metadata.uid!];
  const old = (pod.spec!.volumes ?? []).filter((v) => isWritten(v) && run.seen?.[v.name] !== versionOf(cluster, pod, v));
  if (old.length === 0) return;
  run.refresh ??= cluster.now() + REFRESH;
  if (run.refresh > cluster.now()) return cluster.wakeAt(run.refresh);
  delete run.refresh;
  for (const v of old) {
    const files = filesOfSource(cluster, pod, v);
    run.seen![v.name] = versionOf(cluster, pod, v);
    if (typeof files !== "string") write(engine, sourceOf(cluster, pod, v), files, v.configMap?.defaultMode ?? v.secret?.defaultMode ?? 0o644);
  }
};

/** What to mount in a container: "SOURCE:TARGET[:ro]". */
export const mountsOf = (cluster: Cluster, engine: NodeEngine, pod: Pod, c: Container): string[] =>
  (c.volumeMounts ?? []).map((m, i) => {
    const v = pod.spec!.volumes!.find((x) => x.name === m.name)!;
    let source = sourceOf(cluster, pod, v);
    if (m.subPath) {
      const part = `${source}/${m.subPath}`;
      if (isWritten(v)) {
        // A copy: these files do not follow the ConfigMap any more.
        source = `${podDirectory(pod)}/volume-subpaths/${v.name}/${c.name}/${i}`;
        makeDirectory(engine, source.slice(0, source.lastIndexOf("/")));
        engine.host.remove(source, true);
        transfer(engine.host, part, engine.host, source);
      } else {
        source = part;
        makeDirectory(engine, source);
      }
    }
    return `${source}:${m.mountPath.replace(/(.)\/+$/, "$1")}${m.readOnly || isWritten(v) || v.persistentVolumeClaim?.readOnly ? ":ro" : ""}`;
  });

export const removeVolumes = (engine: NodeEngine, uid: string) => void engine.host.remove(`/var/lib/kubelet/pods/${uid}`, true);
