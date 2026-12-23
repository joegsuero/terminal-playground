/** The commands that stay with a pod while it runs: logs, exec, attach, port-forward and cp. */
import { filesOf } from "@/commands/docker/files";
import { cannotStart, opensShell, openSession } from "@/commands/docker/runtime";
import { OutOfMemory } from "@/commands/docker/serve";
import { Interpreter } from "@/lib/interpreter";
import { isReady } from "@/lib/k8s/controllers/workload";
import { portNumber } from "@/lib/k8s/kubelet/probes";
import { serverOf } from "@/lib/k8s/network";
import { ApiError } from "@/lib/k8s/errors";
import { fullName, resourceOf } from "@/lib/k8s/resources";
import type { Container, ContainerStatus, KObject, Pod, Service } from "@/lib/k8s/types";
import { hex, matches } from "@/lib/k8s/util";
import { transfer } from "@/lib/mounts";
import { Input, rawText, Running } from "@/lib/process";
import { askServer } from "@/lib/web";
import type { LogEntry } from "@/types/types";
import { Context, fail, KubectlError } from "./context";
import { filterOf, readTargets } from "./select";

const LOOK = 200;

const podOf = (ctx: Context, name: string) => ctx.cluster.get<Pod>("Pod", ctx.namespace, name);

/** The pods behind a deployment, a service... */
const podsBehind = (ctx: Context, o: KObject): Pod[] => {
  const selector = o.kind === "Service" ? { matchLabels: o.spec.selector } : o.spec?.selector;
  if (!selector) throw new KubectlError(`cannot get the logs from ${fullName(resourceOf(o.kind))}: selector is empty`);
  // Those that work first, and among them the oldest.
  return ctx.cluster.list<Pod>("Pod", o.metadata.namespace).filter((p) => matches(selector, p.metadata.labels)).sort((a, b) => Number(isReady(b)) - Number(isReady(a)) || (a.metadata.creationTimestamp! < b.metadata.creationTimestamp! ? -1 : 1));
};

/** "web-1", "pod/web-1", "deploy/web" -> a pod. */
const findPod = (ctx: Context, word: string, all?: (pods: Pod[]) => void): Pod => {
  if (!word.includes("/")) return podOf(ctx, word);
  const [{ resource, name }] = readTargets([word]).wanted;
  if (resource.kind === "Pod") return podOf(ctx, name!);
  const pods = podsBehind(ctx, ctx.cluster.get(resource.kind, resource.namespaced ? ctx.namespace : undefined, name!));
  if (!pods.length) throw new KubectlError("timed out waiting for the condition");
  all?.(pods);
  return pods[0];
};

const everyContainer = (pod: Pod) => [...pod.spec!.containers, ...(pod.spec!.initContainers ?? [])];
const statusOf = (pod: Pod, name: string): ContainerStatus | undefined => [...(pod.status?.containerStatuses ?? []), ...(pod.status?.initContainerStatuses ?? [])].find((s) => s.name === name);

/** The container a command is about. Says which one when there are several and nobody chose. */
const choose = (ctx: Context, pod: Pod, quiet = false): Container => {
  const name = ctx.flags.get("container");
  const all = everyContainer(pod);
  if (name) {
    const found = all.find((c) => c.name === name);
    if (!found) throw new KubectlError(`container ${name} is not valid for pod ${pod.metadata.name}`);
    return found;
  }
  const chosen = pod.metadata.annotations?.["kubectl.kubernetes.io/default-container"];
  const first = all.find((c) => c.name === chosen) ?? all[0];
  if (all.length > 1 && !chosen && !quiet) ctx.warn(`Defaulted container "${first.name}" out of: ${all.map((c) => (pod.spec!.initContainers?.includes(c) ? `${c.name} (init)` : c.name)).join(", ")}`);
  return first;
};

const runOf = (ctx: Context, pod: Pod, c: Container) => ctx.cluster.runs[pod.metadata.uid!]?.containers[c.name];
const recordOf = (ctx: Context, pod: Pod, id: string | undefined) => (id && pod.spec!.nodeName ? ctx.cluster.engineOf(pod.spec!.nodeName).containers.find((x) => x.id === id) : undefined);
const processOf = (ctx: Context, pod: Pod, c: Container) => {
  const id = runOf(ctx, pod, c)?.id;
  return id && pod.spec!.nodeName ? ctx.cluster.engineOf(pod.spec!.nodeName).processes.get(id) : undefined;
};

// ---- logs -----------------------------------------------------------------------------------

interface LogSource {
  pod: Pod;
  container: Container;
  prefix: string;
}

export function* logs(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  const selector = flags.get("selector");
  if (!flags.args.length && !selector) return void fail("expected 'logs [-f] [-p] (POD | TYPE/NAME) [-c CONTAINER]'.\nPOD or TYPE/NAME is a required argument for the logs command\nSee 'kubectl logs -h' for help and examples");
  if (flags.args.length && selector) fail("only a selector (-l) or a POD name is allowed");
  if (flags.args.length > 2) fail("expected 'logs [-f] [-p] (POD | TYPE/NAME) [-c CONTAINER]'.\nPOD or TYPE/NAME is a required argument for the logs command\nSee 'kubectl logs -h' for help and examples");
  if (flags.args[1] && flags.isSet("container")) fail("only one of -c or an inline [CONTAINER] arg is allowed");
  if (flags.isSet("since") && flags.isSet("since-time")) fail("at most one of `sinceTime` or `sinceSeconds` may be specified");
  const tail = flags.number("tail") ?? (selector ? 10 : -1);
  if (tail < -1) fail("--tail must be greater than or equal to -1");
  let pods: Pod[];
  if (selector) {
    pods = ctx.cluster.list<Pod>("Pod", ctx.namespace).filter(filterOf(ctx));
    if (!pods.length) return ctx.warn(`No resources found in ${ctx.namespace} namespace.`);
  } else {
    let all: Pod[] = [];
    const one = findPod(ctx, flags.args[0], (list) => (all = list));
    pods = flags.has("all-pods") ? all : [one];
    if (all.length > 1 && !flags.has("all-pods")) ctx.warn(`Found ${all.length} pods, using pod/${one.metadata.name}`);
  }
  const prefix = flags.has("prefix") || flags.has("all-pods");
  const sources: LogSource[] = pods.flatMap((pod) => {
    const named = flags.args[1] ? everyContainer(pod).filter((c) => c.name === flags.args[1]) : undefined;
    if (named?.length === 0) throw new KubectlError(`container ${flags.args[1]} is not valid for pod ${pod.metadata.name}`);
    const list = flags.has("all-containers") ? [...(pod.spec!.initContainers ?? []), ...pod.spec!.containers] : named ?? [choose(ctx, pod)];
    return list.map((container) => ({ pod, container, prefix: prefix ? `[pod/${pod.metadata.name}/${container.name}] ` : "" }));
  });
  const follow = flags.has("follow");
  const most = flags.number("max-log-requests") ?? 5;
  if (follow && sources.length > most) fail(`you are attempting to follow ${sources.length} log streams, but maximum allowed concurrency is ${most}, use --max-log-requests to increase the limit`);
  const since = flags.isSet("since") ? Date.now() - flags.duration("since")! : flags.isSet("since-time") ? Date.parse(flags.get("since-time")!) : -Infinity;
  if (Number.isNaN(since)) fail(`parsing time "${flags.get("since-time")}" as "2006-01-02T15:04:05Z07:00": cannot parse "${flags.get("since-time")}" as "2006"`);
  let left = flags.number("limit-bytes") || Infinity;
  const show = (s: LogSource, list: LogEntry[]) => {
    for (const l of list) {
      let text = s.prefix + (flags.has("timestamps") ? `${new Date(l.at).toISOString().replace("Z", "000000Z")} ` : "") + l.text;
      if (text.length > left) text = text.slice(0, left);
      left -= text.length;
      if (text) ctx.io.out.write(rawText(text));
    }
  };
  const open: { source: LogSource; id: string; last?: LogEntry }[] = [];
  for (const source of sources) {
    const { pod, container } = source;
    try {
      const run = runOf(ctx, pod, container);
      const id = flags.has("previous") ? run?.previous ?? (run && run.step === "backoff" ? run.id : undefined) : run?.id;
      const record = recordOf(ctx, pod, id);
      if (!record) {
        const { metadata } = pod;
        if (flags.has("previous")) throw new ApiError("BadRequest", `previous terminated container "${container.name}" in pod "${metadata.name}" not found`);
        if (!pod.spec!.nodeName) return;
        const why = statusOf(pod, container.name)?.state.waiting?.reason;
        throw new ApiError("BadRequest", `container "${container.name}" in pod "${metadata.name}" is waiting to start: ${why === "ErrImagePull" || why === "ImagePullBackOff" ? "trying and failing to pull image" : why ?? "PodInitializing"}`);
      }
      const all = (record.logs ?? []).filter((l) => l.at >= since);
      show(source, tail < 0 ? all : all.slice(Math.max(0, all.length - tail)));
      open.push({ source, id: record.id, last: record.logs?.[record.logs.length - 1] });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      ctx.err(e.text);
      if (!flags.has("ignore-errors")) return;
    }
  }
  if (!follow) return;
  let going = true;
  while (going) {
    yield { wait: LOOK };
    going = false;
    for (const o of open) {
      const { pod } = o.source;
      const now = recordOf(ctx, pod, o.id)?.logs ?? [];
      const at = o.last ? now.indexOf(o.last) : -1;
      if (now.length && (at >= 0 || !o.last)) show(o.source, now.slice(at + 1));
      o.last = now[now.length - 1] ?? o.last;
      if (ctx.cluster.nodes.get(pod.spec!.nodeName!)?.processes.has(o.id)) going = true;
    }
  }
}

// ---- exec and attach --------------------------------------------------------------------------

const cannotEnter = (ctx: Context, pod: Pod, c: Container): never => {
  const phase = pod.status?.phase;
  if (phase === "Succeeded" || phase === "Failed") return fail(`cannot exec into a container in a completed pod; current phase is ${phase}`);
  if (!pod.spec!.nodeName) throw new ApiError("BadRequest", `pod ${pod.metadata.name} does not have a host assigned`);
  return fail(`Internal error occurred: unable to upgrade connection: container not found ("${c.name}")`);
};

export function* exec(ctx: Context): Running<number | void> {
  const { flags, io, session: client } = ctx;
  const [word, ...old] = flags.args;
  if (!word) return void fail("pod, type/name or --filename must be specified");
  const argv = flags.rest ?? old;
  if (!argv.length) return void fail("you must specify at least one command for the container");
  if (flags.rest && old.length) fail(`exec [POD] [COMMAND] is not supported anymore. Use exec [POD] -- [COMMAND] instead\nSee 'kubectl exec -h' for help and examples`);
  if (!flags.rest) ctx.warn("kubectl exec [POD] [COMMAND] is DEPRECATED and will be removed in a future version. Use kubectl exec [POD] -- [COMMAND] instead.");
  const pod = findPod(ctx, word);
  const c = choose(ctx, pod, flags.has("quiet"));
  const main = processOf(ctx, pod, c) ?? cannotEnter(ctx, pod, c);
  const keyboard = flags.has("stdin");
  let tty = flags.has("tty");
  if (tty && io.in) {
    ctx.warn("Unable to use a TTY - input is not a terminal or the right kind of file");
    tty = false;
  }
  const engine = ctx.cluster.engineOf(pod.spec!.nodeName!);
  const session = openSession(engine, recordOf(ctx, pod, runOf(ctx, pod, c)!.id)!, argv, main.session.machine, { tty, size: client.size });
  main.guests.add(session);
  let status: number;
  try {
    const problem = cannotStart(session, argv);
    if (problem) {
      ctx.err(`error: Internal error occurred: Internal error occurred: error executing command in container: failed to exec in container: failed to start exec "${hex(64)}": OCI runtime exec failed: exec failed: unable to start container process: ${problem.reason}: unknown`);
      const hint = /exec: "(\/bin\/)?bash"/.test(problem.reason) ? "(alpine and busybox images have no bash: use sh instead)" : session.vfs.getItem("/bin/sh") ? session.hintFor(argv[0]) : "(this image has no shell, nor any other program than its own)";
      if (hint) ctx.note(hint);
      return 1;
    }
    if (opensShell(argv) && tty && keyboard) {
      yield { attach: session };
      status = session.lastExit;
      if (main.code !== undefined && !session.lastExit) status = 137;
    } else {
      const shell = new Interpreter(session, io.interpreter.screen);
      const inner = { in: keyboard ? io.in : new Input(""), out: io.out, err: io.err };
      status = yield* shell.isolated(() => shell.call(argv, inner, { functions: false }), inner);
    }
  } catch (e) {
    if (!(e instanceof OutOfMemory)) throw e;
    status = 137;
  } finally {
    main.guests.delete(session);
    session.close();
  }
  if (status !== 0) ctx.err(`command terminated with exit code ${status}`);
  return status;
}

/** Wait until the first container of a pod has started, or has nothing left to wait for. */
export function* waitForStart(ctx: Context, given: Pod): Running<boolean> {
  const limit = Date.now() + (ctx.flags.duration("pod-running-timeout") ?? 60_000);
  for (;;) {
    const pod = ctx.cluster.find<Pod>("Pod", given.metadata.namespace, given.metadata.name);
    if (!pod) return false;
    if (["Running", "Succeeded", "Failed"].includes(pod.status!.phase)) return true;
    if (Date.now() > limit) {
      ctx.err("error: timed out waiting for the condition");
      return false;
    }
    yield { wait: LOOK };
  }
}

/** Be in front of the main program of a container, until it ends. Returns its status. */
export function* attachTo(ctx: Context, pod: Pod, c: Container, o: { keyboard: boolean; hint: boolean }): Running {
  const id = runOf(ctx, pod, c)?.id;
  const process = processOf(ctx, pod, c);
  if (o.hint && process) ctx.warn("If you don't see a command prompt, try pressing enter.");
  // What it said before we came.
  for (const l of recordOf(ctx, pod, id)?.logs ?? []) (l.err ? ctx.io.err : ctx.io.out).write({ ...rawText(l.text), ...(l.err ? { info: true } : {}) });
  if (process) {
    process.session.size = ctx.session.size;
    return yield* process.watch({ out: ctx.io.out, err: ctx.io.err }, { keyboard: o.keyboard, signal: true });
  }
  return recordOf(ctx, pod, id)?.exitCode ?? 0;
}

export function* attach(ctx: Context): Running<number | void> {
  const { flags } = ctx;
  if (flags.args.length !== 1) return void fail(flags.args.length ? `expected POD, TYPE/NAME, or TYPE NAME, (at most 2 arguments) saw ${flags.args.length}: [${flags.args.join(" ")}]` : "at least 1 argument is required for attach");
  const pod = findPod(ctx, flags.args[0]);
  const c = choose(ctx, pod, flags.has("quiet"));
  if (["Succeeded", "Failed"].includes(pod.status?.phase ?? "")) fail(`cannot attach a container in a completed pod; current phase is ${pod.status!.phase}`);
  const process = processOf(ctx, pod, c) ?? cannotEnter(ctx, pod, c);
  if (flags.has("tty") && !c.tty) ctx.warn(`error: Unable to use a TTY - container ${c.name} did not allocate one`);
  if (flags.has("tty") && c.tty) ctx.warn("If you don't see a command prompt, try pressing enter.");
  process.session.size = ctx.session.size;
  return yield* process.watch({ out: ctx.io.out, err: ctx.io.err }, { keyboard: flags.has("stdin") && !!c.stdin && !ctx.io.in, signal: false });
}

// ---- port-forward -----------------------------------------------------------------------------

export function* portForward(ctx: Context): Running<number | void> {
  const { flags, cluster } = ctx;
  const [word, ...ports] = flags.args;
  if (!word || !ports.length) return void fail("TYPE/NAME and list of ports are required for port-forward\nSee 'kubectl port-forward -h' for help and examples");
  let service: Service | undefined;
  if (/^(svc|services?)(\.[^/]*)?\//.test(word)) service = cluster.get<Service>("Service", ctx.namespace, word.split("/")[1]);
  const pod = findPod(ctx, word);
  const pairs = ports.map((p) => {
    const [, local, remote] = p.match(/^(?:(\d*):)?([\w-]+)$/) ?? fail(`error parsing local port "${p.split(":")[0]}": strconv.ParseUint: parsing "${p.split(":")[0]}": invalid syntax`);
    let to: number;
    if (service) {
      const found = service.spec!.ports?.find((x) => String(x.port) === remote || x.name === remote);
      if (!found) throw new KubectlError(`Service ${service.metadata.name} does not have a service port ${remote}`);
      to = pod.spec!.containers.map((c) => portNumber(c, found.targetPort ?? found.port)).find(Boolean) ?? 0;
    } else to = /^\d+$/.test(remote) ? Number(remote) : pod.spec!.containers.map((c) => portNumber(c, remote)).find(Boolean) ?? fail(`Pod '${pod.metadata.name}' does not have a named port '${remote}'`);
    return { local: local === undefined ? (/^\d+$/.test(remote) ? Number(remote) : to) : local === "" ? 40_000 + Math.floor(Math.random() * 20_000) : Number(local), to };
  });
  if (pod.status?.phase !== "Running") fail(`unable to forward port because pod is not running. Current status=${pod.status?.phase}`);
  const mine: number[] = [];
  const news: string[] = [];
  let lost = false;
  for (const { local, to } of pairs) {
    if (local < 1024 && ctx.session.user.uid !== 0) {
      ctx.err(`Unable to listen on port ${local}: Listeners failed to create with the following errors: [unable to create listener: Error listen tcp4 127.0.0.1:${local}: bind: permission denied unable to create listener: Error listen tcp6 [::1]:${local}: bind: permission denied]`);
      continue;
    }
    if (ctx.session.openPorts().some((p) => p.port === local)) {
      ctx.err(`Unable to listen on port ${local}: Listeners failed to create with the following errors: [unable to create listener: Error listen tcp4 127.0.0.1:${local}: bind: address already in use unable to create listener: Error listen tcp6 [::1]:${local}: bind: address already in use]`);
      continue;
    }
    mine.push(local);
    cluster.forwards.set(local, {
      request: (url, method, data) => {
        news.push(`Handling connection for ${local}`);
        const now = cluster.byUid("Pod", pod.metadata.uid!) as Pod | undefined;
        const found = now && serverOf(cluster, now, to);
        if (found) return askServer(found.server, url, method, data, "127.0.0.1");
        news.push(`!E${new Date().toISOString().slice(5, 10).replace("-", "")} ${new Date().toISOString().slice(11, 23)}000    4242 portforward.go:413] "Unhandled Error" err="an error occurred forwarding ${local} -> ${to}: error forwarding port ${to} to pod ${hex(64)}, uid : failed to execute portforward in network namespace \\"/var/run/netns/cni-${hex(8)}\\": failed to connect to localhost:${to} inside namespace \\"${hex(16)}\\", IPv4: dial tcp4 127.0.0.1:${to}: connect: connection refused IPv6 dial tcp6 [::1]:${to}: connect: connection refused "`);
        lost = true;
        ctx.session.wake?.();
        return { error: "empty" };
      },
    });
    ctx.out(`Forwarding from 127.0.0.1:${local} -> ${to}\nForwarding from [::1]:${local} -> ${to}`);
  }
  if (!mine.length) throw new KubectlError(`unable to listen on any of the requested ports: [${pairs.map((p) => `{${p.local} ${p.to}}`).join(" ")}]`);
  ctx.failed = false;
  try {
    for (;;) {
      yield { wait: LOOK };
      for (const line of news.splice(0)) {
        if (line.startsWith("!")) ctx.warn(line.slice(1));
        else ctx.out(line);
      }
      const now = cluster.byUid("Pod", pod.metadata.uid!) as Pod | undefined;
      if (lost || !now || now.status?.phase !== "Running") return void fail("lost connection to pod");
    }
  } finally {
    mine.forEach((p) => cluster.forwards.delete(p));
  }
}

// ---- cp -----------------------------------------------------------------------------------------

export function* cp(ctx: Context): Running<number | void> {
  const { flags, session } = ctx;
  if (flags.args.length !== 2) return void fail("source and destination are required\nSee 'kubectl cp -h' for help and examples");
  const side = (spec: string) => {
    const m = spec.match(/^(?:([^/:.][^/:]*)\/)?([^/:.][^/:]*):(.*)$/);
    if (!m) return { fs: session.vfs, path: session.resolvePath(spec), given: spec, pod: undefined };
    const pod = ctx.cluster.get<Pod>("Pod", m[1] ?? ctx.namespace, m[2]);
    if (["Succeeded", "Failed"].includes(pod.status?.phase ?? "")) fail(`cannot exec into a container in a completed pod; current phase is ${pod.status!.phase}`);
    const c = choose(ctx, pod);
    const main = processOf(ctx, pod, c) ?? cannotEnter(ctx, pod, c);
    const record = recordOf(ctx, pod, runOf(ctx, pod, c)!.id)!;
    const at = main.session.resolvePath(m[3] || ".", main.session.cwd);
    if (!main.session.vfs.getItem("/bin/sh")) fail(`Internal error occurred: Internal error occurred: error executing command in container: failed to exec in container: failed to start exec "${hex(64)}": OCI runtime exec failed: exec failed: unable to start container process: exec: "tar": executable file not found in $PATH: unknown`);
    return { fs: filesOf(ctx.cluster.engineOf(pod.spec!.nodeName!), record), path: at, given: m[3], pod };
  };
  const [from, to] = flags.args.map(side);
  if (!from.pod === !to.pod) fail(from.pod ? "one of src or dest must be a local file specification" : "one of src or dest must be a remote file specification");
  const item = from.fs.getItem(from.path);
  if (!item) {
    if (from.pod) {
      ctx.err(`tar: ${from.given.replace(/^\//, "")}: Cannot stat: No such file or directory\ntar: Exiting with failure status due to previous errors`);
      return void fail(`${from.given} no such file or directory`);
    }
    return void fail(`${from.given} doesn't exist in local filesystem`);
  }
  let target = to.path;
  if (to.fs.isDir(target)) target = `${target === "/" ? "" : target}/${from.path.split("/").pop()}`;
  const parent = target.slice(0, target.lastIndexOf("/")) || "/";
  if (to.pod && !to.fs.isDir(parent)) {
    ctx.err(`tar: can't change directory to '${parent}': No such file or directory`);
    return void ctx.err("command terminated with exit code 1");
  }
  if (!to.pod) {
    if (!to.fs.isDir(parent) && !session.createDirectory(parent, true)) fail(`mkdir ${parent}: ${session.problem.toLowerCase()}`);
    if (!session.can(parent, "w")) fail(`open ${target}: permission denied`);
  }
  if (from.pod && from.given.startsWith("/")) ctx.warn("tar: Removing leading `/' from member names");
  if (to.fs.isReadOnly(target)) return void ctx.err(`tar: can't open '${target.slice(1)}': Read-only file system\ncommand terminated with exit code 1`);
  transfer(from.fs, from.path, to.fs, target);
  if (!to.pod) session.takeOver(target);
}
