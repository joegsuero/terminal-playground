/** The `kubectl` command: finds what was asked for, reads its options, and says what went wrong. */
import { ApiError } from "@/lib/k8s/errors";
import type { KubernetesSession } from "@/lib/KubernetesSession";
import type { ProcessIO, Running } from "@/lib/process";
import { err, note, out } from "@/commands/linux/util";
import type { Command } from "@/types/types";
import * as change from "./change";
import { Context, KubectlError } from "./context";
import { describe } from "./describe";
import * as files from "./files";
import { drain } from "./drain";
import { Flags, GLOBAL } from "./flags";
import { autoscale, createKind, expose, run, unknownCreate } from "./generate";
import { events, get } from "./get";
import * as info from "./info";
import * as live from "./live";
import { HELP, helpFor, MANUAL, optionsHelp, subcommands, topCommands, usageOf } from "./usage";

type Handler = (ctx: Context) => Running<number | void>;

const HANDLERS: Record<string, Handler> = {
  get, describe, events, run, expose, autoscale,
  apply: files.apply, replace: files.replace, diff: files.diff, delete: files.del,
  logs: live.logs, exec: live.exec, attach: live.attach, "port-forward": live.portForward, cp: live.cp,
  scale: change.scale, edit: change.edit, patch: change.patch, label: change.label, annotate: change.annotate, cordon: change.cordon, drain, uncordon: change.uncordon, taint: change.taint,
  "set image": change.setImage, "set env": change.setEnv, "set resources": change.setResources,
  "rollout status": change.rolloutStatus, "rollout history": change.rolloutHistory, "rollout undo": change.rolloutUndo, "rollout restart": change.rolloutRestart, "rollout pause": change.rolloutPause, "rollout resume": change.rolloutResume,
  explain: info.explain, "api-resources": info.apiResources, "api-versions": info.apiVersions, version: info.version, "cluster-info": info.clusterInfo, "top pod": info.topPod, "top node": info.topNode, wait: info.wait, "auth can-i": info.canI, "auth whoami": info.whoami,
  ...info.config,
};

/** Commands of the real one that are not here. */
const NOT_HERE = new Set(["alpha", "certificate", "kustomize", "plugin"]);
/** And what to do in their place. */
const INSTEAD: Record<string, string> = {
  debug: "To look around from inside the cluster, start a pod of your own: kubectl run -it --rm look --image=busybox -- sh",
  proxy: "To reach a program of the cluster from here: kubectl port-forward service/NAME 8080:80",
};
/** The short names of commands, and the ones with an s that people write. */
const ALIASES: Record<string, string> = { ns: "namespace", cm: "configmap", sa: "serviceaccount", svc: "service", deploy: "deployment", cj: "cronjob", ing: "ingress", pdb: "poddisruptionbudget", pc: "priorityclass", resourcequota: "quota", pods: "pod", po: "pod", nodes: "node", no: "node", log: "logs", "create-context": "set-context" };
/** Whether the word after an option is its value: `kubectl -n dev get pods`. */
const takesValue = (command: string, option: string) => [...(usageOf(command)?.flags ?? []), ...GLOBAL].some((f) => f.value === true && (option === `--${f.name}` || (f.short && option === `-${f.short}`)));

const distance = (a: string, b: string): number => {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + Number(a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
};
const unknown = (word: string, under: string, all: string[]): never => {
  const near = all.filter((c) => distance(word, c) <= 2 || c.startsWith(word)).sort();
  throw new KubectlError(`unknown command "${word}" for "${under}"${near.length ? `\n\nDid you mean this?\n${near.map((c) => `\t${c}\n`).join("")}` : `\nSee '${under} --help' for usage.`}`.trimEnd());
};

/** Take the name of the command out of the words: "create", "secret", "generic"... */
const split = (args: string[]): { command: string; rest: string[] } => {
  const before: string[] = [];
  const rest = [...args];
  let command = "";
  for (;;) {
    // Options may come before the command, and between its words.
    const mark = before.length;
    while (rest[0]?.startsWith("-") && rest[0] !== "--") {
      const flag = rest.shift()!;
      before.push(flag);
      if (takesValue(command, flag) && rest.length) before.push(rest.shift()!);
    }
    const word = rest[0];
    const all = command ? subcommands(command) : topCommands();
    if (word === undefined || word === "--" || all.length === 0) break;
    const name = Object.hasOwn(ALIASES, word) && all.includes(ALIASES[word]) ? ALIASES[word] : word;
    if (all.includes(name)) {
      command = command ? `${command} ${name}` : name;
      rest.shift();
      continue;
    }
    if (!command) {
      if (Object.hasOwn(INSTEAD, word)) throw new KubectlError("", `(kubectl ${word} is not simulated in this playground: nothing was done. ${INSTEAD[word]})`, true);
      if (NOT_HERE.has(word)) throw new KubectlError("", `(kubectl ${word} is part of the real kubectl, but this playground does not simulate it: nothing was done)`, true);
      unknown(word, "kubectl", topCommands());
    }
    if (command === "create") {
      if (word === "token") throw new KubectlError("", `(kubectl create ${word} is part of the real kubectl, but this playground does not simulate it: nothing was done)`, true);
      unknownCreate(rest.filter((w) => !w.startsWith("-")));
    }
    rest.unshift(...before.splice(mark));
    if (["set", "rollout", "top", "config", "auth"].includes(command)) unknown(word, `kubectl ${command}`, all);
    break;
  }
  return { command, rest: [...before, ...rest] };
};

export const kubectl: Command = {
  name: "kubectl",
  description: "Control the Kubernetes cluster",
  ownHelp: true,
  manual: MANUAL,
  execute: () => [],
  *run(args: string[], session: KubernetesSession, io: ProcessIO): Running<number | void> {
    try {
      const { command, rest } = split(args[0] === "help" ? [...args.slice(1), "--help"] : args);
      if (!command) {
        new Flags("", rest, []);
        io.write([out(HELP)]);
        return;
      }
      if (command === "options") {
        io.write([out(optionsHelp())]);
        return;
      }
      const flags = new Flags(command, rest, usageOf(command)!.flags);
      const handler = HANDLERS[command] ?? (command.startsWith("create") && !["create secret", "create service"].includes(command) ? createKind : undefined);
      if (flags.has("help") || !handler) {
        if (!handler && !flags.has("help") && command === "completion") throw new KubectlError("", "(Tab completes kubectl in this playground already)", true);
        io.write([out(helpFor(command))]);
        return;
      }
      const ctx = new Context(session, io, flags);
      if (!command.startsWith("config") && command !== "version") ctx.connect();
      const code = yield* handler(ctx);
      return code || Number(ctx.failed);
    } catch (e) {
      if (e instanceof ApiError) io.write([err(e.text)]);
      else if (e instanceof KubectlError) {
        if (e.message) io.write([err(e.plain ? e.message : `error: ${e.message}`)]);
        if (e.note) io.write([note(e.note)]);
      } else throw e;
      return 1;
    }
  },
};
