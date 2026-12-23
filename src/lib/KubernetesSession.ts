/**
 * The Kubernetes environment: a shell on a computer with `kubectl`, and a
 * cluster of one node beside it. Docker is there too: the images built with it
 * are on the node, as after `kind load docker-image`.
 */
import { kubectl } from "@/commands/kubernetes/cli";
import { completeKubectl } from "@/commands/kubernetes/complete";
import { HELP } from "@/commands/kubernetes/usage";
import { helpWith } from "@/commands/linux/help";
import { ANSI } from "./ansi";
import type { Completer } from "./complete";
import { DockerSession, dockerCompleter } from "./DockerSession";
import type { Cluster } from "./k8s/Cluster";
import { computerNetwork, MAPPED_PORTS } from "./k8s/network";
import { openCluster, SYSTEM_NAMESPACES } from "./k8s/system";
import type { Pod } from "./k8s/types";
import { KUBERNETES_HOSTNAME } from "./kubernetesHost";
import { HOME } from "./vfs";
import type { ParsedUrl, WebResult } from "./web";
import type { Command } from "@/types/types";

const HINTS: Record<string, string> = {
  kind: "(the cluster is made already: kubectl get nodes)",
  minikube: "(the cluster is running already: kubectl get nodes)",
  helm: "(this playground has kubectl, and not helm)",
  k9s: "(this playground has kubectl, and not k9s)",
};

export class KubernetesSession extends DockerSession {
  readonly cluster: Cluster;

  /** @param cluster shared by every pane: `newCluster()` or `loadCluster(json)` of lib/k8s/system.ts. */
  constructor(cluster: Cluster) {
    super(cluster.docker, { hostname: KUBERNETES_HOSTNAME, cwd: HOME });
    this.cluster = cluster;
    openCluster(cluster);
  }

  protected ownPackages(): string[] {
    return ["kubectl", ...super.ownPackages()];
  }

  protected programNames(): string[] {
    return ["kubectl", ...super.programNames()];
  }

  protected programCode(name: string): Command | undefined {
    if (name === "kubectl") return kubectl;
    return name === "help" ? helpWith(HELP) : super.programCode(name);
  }

  hintFor(name: string): string | undefined {
    return HINTS[name] ?? super.hintFor(name);
  }

  request(url: ParsedUrl, method = "GET", data?: string): WebResult {
    return computerNetwork(this.cluster).request(this.atHome(url), method, data) ?? super.request(url, method, data);
  }

  openPorts() {
    return [...super.openPorts(), ...MAPPED_PORTS.map((port) => ({ port, name: "docker-proxy" })), ...[...this.cluster.forwards.keys()].map((port) => ({ port, local: true, name: "kubectl" }))];
  }

  welcome(narrow = false): string {
    return (
      ANSI.bold + "Kubernetes sandbox" + ANSI.reset +
      ANSI.dim + " — a simulated cluster of one node. Create, scale and break things freely." + ANSI.reset + "\r\n" +
      ANSI.dim + "Type " + ANSI.reset + ANSI.brightCyan + "kubectl get nodes" + ANSI.reset +
      ANSI.dim + " to begin, or look in " + ANSI.reset + ANSI.brightCyan + "~/manifests" + ANSI.reset +
      (narrow
        ? ANSI.dim + "." + ANSI.reset
        : ANSI.dim + " · " + ANSI.reset + ANSI.brightCyan + "Ctrl+B %" + ANSI.reset + ANSI.dim + " splits the pane." + ANSI.reset) +
      "\r\n\r\n"
    );
  }

  getStatus(): string {
    const pods = this.cluster.list<Pod>("Pod").filter((p) => !SYSTEM_NAMESPACES.includes(p.metadata.namespace!));
    const inside = this.current !== this && pods.find((p) => Object.values(this.cluster.runs[p.metadata.uid!]?.containers ?? {}).some(({ id }) => {
      const process = id && this.cluster.engineOf(p.spec!.nodeName!).processes.get(id);
      return process && (process.session === this.current || [...process.guests].some((g) => g === this.current));
    }));
    if (inside) return `inside ${inside.metadata.name}`;
    return `${pods.filter((p) => p.status?.phase === "Running").length}/${pods.length} pods running`;
  }

  protected readonly completers: Record<string, Completer> = {
    docker: dockerCompleter,
    kubectl: ({ words, word }, sh) => completeKubectl((sh as KubernetesSession), words, word),
    k: ({ words, word }, sh) => completeKubectl((sh as KubernetesSession), words, word),
  };
}
