/** Job and CronJob: programs that end. */
import { create, remove } from "../api";
import type { Cluster } from "../Cluster";
import { nextTime, parseCron } from "../cron";
import { ApiError } from "../errors";
import type { Condition, KObject, Loose, Pod } from "../types";
import { asOwner, copy, isOwnedBy, stamp } from "../util";
import { attempt, deletePod, isActive, isReady, podsOf } from "./workload";

const COMPONENT = "job-controller";
const CRON = "cronjob-controller";
/** The wait after a pod that failed: twice as long each time. */
const FIRST_WAIT = 10_000;
const LONGEST_WAIT = 600_000;
const INDEX = "batch.kubernetes.io/job-completion-index";

export const isDone = (job: KObject): "Complete" | "Failed" | undefined => (job.status?.conditions as Condition[] | undefined)?.find((c) => ["Complete", "Failed"].includes(c.type) && c.status === "True")?.type as "Complete" | "Failed" | undefined;

const makePod = (cluster: Cluster, job: KObject, index?: number): boolean => {
  const { metadata = {}, spec } = copy(job.spec.template) as { metadata?: Loose; spec: Loose };
  const number = index === undefined ? "" : `-${index}`;
  const pod: Pod = {
    apiVersion: "v1", kind: "Pod", spec,
    metadata: { name: "", generateName: `${job.metadata.name}${number}-`, namespace: job.metadata.namespace, labels: { ...metadata.labels, ...(index === undefined ? {} : { [INDEX]: String(index) }) }, ...(metadata.annotations || index !== undefined ? { annotations: { ...metadata.annotations, ...(index === undefined ? {} : { [INDEX]: String(index) }) } } : {}), ownerReferences: [asOwner(job)] },
  };
  if (index !== undefined) {
    spec.hostname = `${job.metadata.name}-${index}`;
    for (const c of spec.containers) c.env = [...(c.env ?? []), { name: "JOB_COMPLETION_INDEX", valueFrom: { fieldRef: { apiVersion: "v1", fieldPath: `metadata.annotations['${INDEX}']` } } }];
  }
  return attempt(cluster, job.metadata.uid!, () => {
    const made = create(cluster, pod);
    cluster.event(job, "Normal", "SuccessfulCreate", `Created pod: ${made.metadata.name}`, COMPONENT);
  }, (e: ApiError) => cluster.event(job, "Warning", "FailedCreate", `Error creating: ${e.message}`, COMPONENT));
};

const syncJob = (cluster: Cluster, job: KObject): void => {
  const { spec } = job;
  const now = cluster.now();
  const ended = isDone(job);
  if (ended) {
    if (spec.ttlSecondsAfterFinished === undefined) return;
    const at = Date.parse(job.status.completionTime ?? job.status.conditions.find((c: Condition) => c.type === ended).lastTransitionTime) + spec.ttlSecondsAfterFinished * 1000;
    if (at <= now) remove(cluster, job);
    else cluster.wakeAt(at);
    return;
  }
  const pods = podsOf(cluster, job);
  const start = job.status?.startTime ?? (spec.suspend ? undefined : stamp(now));
  const good = pods.filter((p) => p.status?.phase === "Succeeded");
  const bad = pods.filter((p) => p.status?.phase === "Failed");
  let active = pods.filter(isActive);
  let conditions: Condition[] = job.status?.conditions ?? [];
  const indexed = spec.completionMode === "Indexed";
  const indexOf = (p: Pod) => Number(p.metadata.annotations?.[INDEX]);
  const succeeded = indexed ? new Set(good.map(indexOf)).size : good.length;
  const finish = (type: "Complete" | "Failed", reason: string, message: string) => {
    for (const p of active) deletePod(cluster, job, p, COMPONENT);
    active = [];
    conditions = cluster.condition(conditions, { type: type === "Complete" ? "SuccessCriteriaMet" : "FailureTarget", status: "True", reason, message });
    conditions = cluster.condition(conditions, { type, status: "True", reason, message });
    cluster.event(job, type === "Complete" ? "Normal" : "Warning", type === "Complete" ? "Completed" : reason, type === "Complete" ? "Job completed" : message, COMPONENT);
  };

  // Restarts in the same pod count as failures too.
  const restarts = spec.template.spec.restartPolicy === "OnFailure" ? active.reduce((n, p) => n + (p.status?.containerStatuses ?? []).reduce((m, s) => m + s.restartCount, 0), 0) : 0;
  const deadline = spec.activeDeadlineSeconds && start ? Date.parse(start) + spec.activeDeadlineSeconds * 1000 : Infinity;
  if (deadline > now && deadline !== Infinity) cluster.wakeAt(deadline);
  const complete = spec.completions === undefined ? good.length > 0 && active.length === 0 : succeeded >= spec.completions;
  if (complete) finish("Complete", "CompletionsReached", "Reached expected number of succeeded pods");
  else if (bad.length > spec.backoffLimit || (restarts > 0 && restarts >= spec.backoffLimit)) finish("Failed", "BackoffLimitExceeded", "Job has reached the specified backoff limit");
  else if (deadline <= now) finish("Failed", "DeadlineExceeded", "Job was active longer than specified deadline");
  else if (spec.suspend) {
    for (const p of active) deletePod(cluster, job, p, COMPONENT);
    if (!conditions.some((c) => c.type === "Suspended" && c.status === "True")) cluster.event(job, "Normal", "Suspended", "Job suspended", COMPONENT);
    conditions = cluster.condition(conditions, { type: "Suspended", status: "True", reason: "JobSuspended", message: "Job suspended" });
    active = [];
  } else {
    if (conditions.some((c) => c.type === "Suspended" && c.status === "True")) {
      conditions = cluster.condition(conditions, { type: "Suspended", status: "False", reason: "JobResumed", message: "Job resumed" });
      cluster.event(job, "Normal", "Resumed", "Job resumed", COMPONENT);
    }
    const left = spec.completions === undefined ? (good.length > 0 ? 0 : spec.parallelism) : spec.completions - succeeded;
    const wanted = Math.min(spec.parallelism, left);
    const last = Math.max(0, ...bad.map((p) => Date.parse(p.status!.containerStatuses?.[0]?.state.terminated?.finishedAt ?? p.metadata.creationTimestamp!)));
    const wait = bad.length ? last + Math.min(FIRST_WAIT * 2 ** (bad.length - 1), LONGEST_WAIT) : 0;
    if (active.length < wanted && wait > now) cluster.wakeAt(wait);
    else {
      const taken = new Set([...good, ...active].map(indexOf));
      const free = indexed ? Array.from({ length: spec.completions }, (_, i) => i).filter((i) => !taken.has(i)) : [];
      for (let i = active.length; i < wanted; i++) if (!makePod(cluster, job, indexed ? free.shift() : undefined)) break;
    }
    for (const p of active.slice(wanted)) deletePod(cluster, job, p, COMPONENT);
    active = podsOf(cluster, job).filter(isActive);
  }
  cluster.change(job, (j) => {
    j.status = {
      ...(active.length ? { active: active.length } : {}), ...(conditions.length ? { conditions } : {}), ...(complete ? { completionTime: stamp(now) } : {}), ...(bad.length ? { failed: bad.length } : {}), ready: active.filter(isReady).length,
      ...(start ? { startTime: start } : {}), ...(succeeded ? { succeeded } : {}), terminating: 0, uncountedTerminatedPods: {},
    };
  });
};

export const jobs = (cluster: Cluster): void => cluster.list("Job").filter((j) => !j.metadata.deletionTimestamp).forEach((j) => syncJob(cluster, j));

/** A job from the template of a CronJob: at its time, or because someone asks (`create job --from`). */
export const jobFrom = (cron: KObject, name: string, annotations: Record<string, string>): KObject => {
  const { metadata = {}, spec } = copy(cron.spec.jobTemplate);
  return { apiVersion: "batch/v1", kind: "Job", metadata: { name, namespace: cron.metadata.namespace, ...(metadata.labels ? { labels: metadata.labels } : {}), annotations: { ...metadata.annotations, ...annotations }, ownerReferences: [asOwner(cron)] }, spec };
};

const syncCron = (cluster: Cluster, cron: KObject): void => {
  const { spec, metadata } = cron;
  const now = cluster.now();
  const mine = () => cluster.list("Job", metadata.namespace).filter((j) => isOwnedBy(j, cron)).sort((a, b) => (a.metadata.creationTimestamp! < b.metadata.creationTimestamp! ? -1 : 1));
  let { lastScheduleTime } = cron.status ?? {};
  // The ones that ended since the last time.
  const known: Loose[] = cron.status?.active ?? [];
  for (const job of mine()) if (isDone(job) && known.some((a) => a.uid === job.metadata.uid)) cluster.event(cron, "Normal", "SawCompletedJob", `Saw completed job: ${job.metadata.name}, condition: ${isDone(job)}`, CRON);
  const schedule = parseCron(spec.schedule);
  if (typeof schedule !== "string" && !spec.suspend) {
    let due = nextTime(schedule, Date.parse(lastScheduleTime ?? metadata.creationTimestamp!));
    if (due !== null && due <= now) {
      // Of all the times that went by, only the last one counts.
      for (let next = nextTime(schedule, due); next !== null && next <= now; next = nextTime(schedule, Math.max(next, now - 86_400_000))) due = next;
      const running = mine().filter((j) => !isDone(j));
      if (spec.concurrencyPolicy === "Forbid" && running.length) {
        cluster.event(cron, "Normal", "JobAlreadyActive", "Not starting job because prior execution is running and concurrency policy is Forbid", CRON);
      } else {
        if (spec.concurrencyPolicy === "Replace") {
          for (const j of running) {
            remove(cluster, j);
            cluster.event(cron, "Normal", "SuccessfulDelete", `Deleted job ${j.metadata.name}`, CRON);
          }
        }
        const name = `${metadata.name}-${Math.floor(due / 60_000)}`;
        try {
          create(cluster, jobFrom(cron, name, { "batch.kubernetes.io/cronjob-scheduled-timestamp": stamp(due) }));
          cluster.event(cron, "Normal", "SuccessfulCreate", `Created job ${name}`, CRON);
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          if (e.reason !== "AlreadyExists") cluster.event(cron, "Warning", "FailedCreate", `Error creating job: ${e.message}`, CRON);
        }
      }
      lastScheduleTime = stamp(due);
      due = nextTime(schedule, now);
    }
    if (due !== null) cluster.wakeAt(due);
  }
  for (const [how, keep] of [["Complete", spec.successfulJobsHistoryLimit], ["Failed", spec.failedJobsHistoryLimit]]) {
    const old = mine().filter((j) => isDone(j) === how);
    for (const j of old.slice(0, Math.max(0, old.length - keep))) {
      remove(cluster, j);
      cluster.event(cron, "Normal", "SuccessfulDelete", `Deleted job ${j.metadata.name}`, CRON);
    }
  }
  const active = mine().filter((j) => !isDone(j)).map((j) => ({ apiVersion: "batch/v1", kind: "Job", name: j.metadata.name, namespace: j.metadata.namespace, uid: j.metadata.uid }));
  const lastGood = mine().filter((j) => isDone(j) === "Complete").pop()?.status.completionTime ?? cron.status?.lastSuccessfulTime;
  cluster.change(cron, (c) => void (c.status = { ...(active.length ? { active } : {}), ...(lastScheduleTime ? { lastScheduleTime } : {}), ...(lastGood ? { lastSuccessfulTime: lastGood } : {}) }));
};

export const cronJobs = (cluster: Cluster): void => cluster.list("CronJob").filter((c) => !c.metadata.deletionTimestamp).forEach((c) => syncCron(cluster, c));
