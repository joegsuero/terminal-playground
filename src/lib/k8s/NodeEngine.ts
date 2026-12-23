/**
 * The container runtime of one node of the cluster. It runs containers like
 * Docker does, with the same images, files and programs, but it is another
 * runtime: `docker ps` does not list what is in here.
 */
import { DockerEngine, DockerEngineData } from "@/lib/DockerEngine";
import { newDirectory, newFile, VirtualFileSystem } from "@/lib/vfs";
import type { DockerContainer } from "@/types/types";

/** The label that says which pod a container is part of. */
export const POD_UID = "io.kubernetes.pod.uid";

/** The files of a fresh node: only what someone may look at through a hostPath. */
const nodeFiles = (name: string) => {
  const dir = (path: string) => newDirectory(path, "drwxr-xr-x", "root");
  return new VirtualFileSystem({
    "/": ["etc", "opt", "tmp", "var", "mnt", "home"].map(dir),
    "/etc": [newFile("hostname", `${name}\n`, "root"), newFile("os-release", 'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nNAME="Debian GNU/Linux"\nVERSION_ID="12"\nID=debian\n', "root")],
    "/var": ["lib", "log"].map(dir),
    "/var/log": ["containers", "pods"].map(dir),
    "/var/lib": ["containerd", "kubelet"].map(dir),
    "/opt": [], "/tmp": [], "/mnt": [], "/home": [], "/var/log/containers": [], "/var/log/pods": [], "/var/lib/containerd": [], "/var/lib/kubelet": [],
  });
};

export class NodeEngine extends DockerEngine {
  /** Called when a container ends by itself. */
  onStop?: () => void;

  constructor(name: string, data?: Partial<DockerEngineData>) {
    super({ ...data, host: data?.host ?? nodeFiles(name) });
  }

  update(id: string, patch: Partial<DockerContainer>): void {
    super.update(id, patch);
    if (patch.status === "stopped") this.onStop?.();
  }

  static load(name: string, json: string): NodeEngine {
    const { containers, images, volumes, networks, host, contents } = DockerEngine.deserialize(json);
    return new NodeEngine(name, { containers, images, volumes, networks, host, contents });
  }
}
