/** Liveness, readiness and startup probes. */
import type { Cluster } from "../Cluster";
import type { NodeEngine } from "../NodeEngine";
import { serverOf } from "../network";
import type { Container, Pod, ProbeSpec } from "../types";
import type { ContainerRun } from "../run";
import { execOnce } from "./exec";

export const portNumber = (c: Container, port: number | string): number => (typeof port === "number" ? port : /^\d+$/.test(port) ? Number(port) : c.ports?.find((p) => p.name === port)?.containerPort ?? 0);

/** Ask once. Returns null when all is well, or what the kubelet says about it. */
const ask = (cluster: Cluster, engine: NodeEngine, pod: Pod, c: Container, id: string, p: ProbeSpec): string | null => {
  const ip = pod.status!.podIP!;
  if (p.exec) {
    const result = execOnce(engine, id, p.exec.command, (p.timeoutSeconds ?? 1) * 1000);
    if (result === "timeout") return `command "${p.exec.command.join(" ")}" timed out`;
    if ("problem" in result) return result.problem;
    return result.code === 0 ? null : result.output;
  }
  const { port: asked, host = ip } = p.httpGet ?? p.tcpSocket ?? { port: p.grpc!.port };
  const port = portNumber(c, asked);
  const found = serverOf(cluster, pod, port);
  const refused = `dial tcp ${host}:${port}: connect: connection refused`;
  const open = found && !found.server.local;
  if (!p.httpGet) return open ? null : refused;
  const { path = "/", scheme = "HTTP", httpHeaders } = p.httpGet;
  const url = `${scheme.toLowerCase()}://${host}:${port}${path.startsWith("/") ? path : `/${path}`}`;
  if (!open) return `Get "${url}": ${refused}`;
  if (scheme === "HTTPS") return `Get "${url}": http: server gave HTTP response to HTTPS client`;
  const answer = found.server.answer({ method: "GET", path, host: httpHeaders?.find((h) => /^host$/i.test(h.name))?.value ?? `${host}:${port}`, from: cluster.gateway, agent: "kube-probe/1.31" });
  if (!answer) return `Get "${url}": EOF`;
  return answer.status >= 200 && answer.status < 400 ? null : `HTTP probe failed with statuscode: ${answer.status}`;
};

const KINDS = [["startupProbe", "Startup"], ["livenessProbe", "Liveness"], ["readinessProbe", "Readiness"]] as const;

/** Do the probes whose time has come. Returns why the container has to be ended, if it does. */
export const runProbes = (cluster: Cluster, engine: NodeEngine, pod: Pod, c: Container, r: ContainerRun, sure: boolean): string | null => {
  const now = cluster.now();
  for (const [field, name] of KINDS) {
    const spec = c[field];
    if (!spec) continue;
    const p = (r.probes[field] ??= { due: r.startedAt! + (spec.initialDelaySeconds ?? 0) * 1000, good: 0, bad: 0 });
    // The others wait until the program has started.
    if ((field === "startupProbe" || sure) && p.ok) continue;
    if (p.due <= now) {
      const problem = sure ? null : ask(cluster, engine, pod, c, r.id!, spec);
      const period = (spec.periodSeconds ?? 10) * 1000;
      p.due = Math.max(p.due + period, now + 1);
      if (problem === null) {
        p.good++;
        p.bad = 0;
        if (p.good >= (spec.successThreshold ?? 1)) p.ok = true;
      } else {
        p.bad++;
        p.good = 0;
        cluster.event(pod, "Warning", "Unhealthy", `${name} probe failed: ${problem}`, "kubelet", `spec.containers{${c.name}}`);
        if (p.bad >= (spec.failureThreshold ?? 3)) {
          p.ok = false;
          if (field !== "readinessProbe") return `Container ${c.name} failed ${name.toLowerCase()} probe, will be restarted`;
        }
      }
    }
    cluster.wakeAt(p.due);
    if (field === "startupProbe" && !p.ok) break;
  }
  return null;
};

export const hasStarted = (c: Container, r: ContainerRun) => r.step === "running" && (!c.startupProbe || !!r.probes.startupProbe?.ok);
export const isReadyNow = (c: Container, r: ContainerRun) => hasStarted(c, r) && (!c.readinessProbe || !!r.probes.readinessProbe?.ok);
