/** Fields that are kept, shown and validated, but that change nothing here: whoever writes one has to be told. */
import type { Container, KObject, Loose } from "./types";

const POD = ["activeDeadlineSeconds", "dnsConfig", "hostPID", "hostIPC", "readinessGates", "shareProcessNamespace"];
const CONTAINER = ["lifecycle", "volumeDevices"];
const SPEC: Record<string, string[]> = {
  HorizontalPodAutoscaler: ["behavior"],
  Job: ["backoffLimitPerIndex", "podFailurePolicy"],
};

/** The names of the fields of an object that have no effect in this playground. */
export const idleFields = (o: KObject): string[] => {
  const used = (from: Loose, names: string[]) => names.filter((n) => from?.[n] !== undefined);
  const job = o.kind === "CronJob" ? o.spec?.jobTemplate?.spec : o.spec;
  const pod = o.kind === "Pod" ? o.spec : job?.template?.spec;
  const containers: Container[] = [...(pod?.initContainers ?? []), ...(pod?.containers ?? [])];
  return [...new Set([
    ...used(job, SPEC[o.kind === "CronJob" ? "Job" : o.kind] ?? []),
    ...used(pod, POD),
    ...containers.flatMap((c) => [...used(c, CONTAINER), ...used(c.securityContext, ["capabilities"]).map((n) => `securityContext.${n}`)]),
  ])];
};
