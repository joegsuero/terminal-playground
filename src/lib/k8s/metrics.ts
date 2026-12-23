/** What the programs of a pod use, from what they do: `kubectl top` and the autoscaler ask. */
import { memoryOf } from "@/commands/docker/serve";
import { noise } from "@/commands/docker/util";
import type { Cluster } from "./Cluster";
import { SYSTEM_NAMESPACES } from "./system";
import type { Pod } from "./types";
import { amount } from "./util";

/** What the parts of the cluster itself use when nobody asks for much: cores and MiB. */
const SYSTEM: Record<string, [cpu: number, memory: number]> = { "kube-apiserver": [0.045, 236], etcd: [0.021, 48], "kube-controller-manager": [0.016, 52], "kube-scheduler": [0.004, 22], coredns: [0.002, 14], "kube-proxy": [0.001, 15], "kindnet-cni": [0.001, 9], "metrics-server": [0.004, 21], "local-path-provisioner": [0.001, 8], controller: [0.002, 78] };

/** Processor time one request takes. */
const PER_REQUEST = 0.018;
/** The one made to try the autoscaler with: it adds up square roots before it answers. */
const BUSY_IMAGE = /\/hpa-example(:|$)/;
const PER_BUSY_REQUEST = 0.09;

export interface Usage {
  name: string;
  /** Cores. */
  cpu: number;
  /** Bytes. */
  memory: number;
}

export const podUsage = (cluster: Cluster, pod: Pod): Usage[] => {
  const now = Date.now();
  // A few seconds apart the numbers are not quite the same.
  const moving = (key: string) => noise(`${pod.metadata.uid}${key}${Math.floor(now / 15_000)}`);
  const lately = (cluster.requests.get(pod.metadata.uid!) ?? []).filter((t) => t > now - 30_000).length / 30;
  return pod.spec!.containers.map((c, i) => {
    const run = cluster.runs[pod.metadata.uid!]?.containers[c.name];
    const process = run?.id && pod.spec!.nodeName ? cluster.engineOf(pod.spec!.nodeName).processes.get(run.id) : undefined;
    if (!process) return { name: c.name, cpu: 0, memory: 0 };
    const own = SYSTEM_NAMESPACES.includes(pod.metadata.namespace!) ? SYSTEM[c.name] : undefined;
    if (own) return { name: c.name, cpu: own[0] * (0.8 + moving(c.name) * 0.4), memory: own[1] * 1024 ** 2 * (0.97 + moving(`${c.name}m`) * 0.06) };
    const busy = process.session.machine.list().reduce((n, p) => n + (p.busy ?? 0), 0);
    const limit = amount(c.resources?.limits?.cpu) || 4;
    return { name: c.name, cpu: Math.min(limit, busy + (i === 0 ? lately * (BUSY_IMAGE.test(c.image ?? "") ? PER_BUSY_REQUEST : PER_REQUEST) : 0) + moving(c.name) * 0.0009), memory: memoryOf(process.session) * (1 + moving(`${c.name}m`) * 0.02) };
  });
};
