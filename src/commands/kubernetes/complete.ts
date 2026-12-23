/** What Tab offers after `kubectl`: commands, kinds, names, options and files. */
import type { KubernetesSession } from "@/lib/KubernetesSession";
import { findResource, RESOURCES } from "@/lib/k8s/resources";
import type { Pod } from "@/lib/k8s/types";
import { readConfig } from "./context";
import { GLOBAL } from "./flags";
import { subcommands, topCommands, usageOf } from "./usage";

/** Commands whose first word is a kind. */
const TYPED = new Set(["get", "describe", "delete", "edit", "label", "annotate", "patch", "scale", "expose", "wait", "taint", "set image", "set env", "set resources", "rollout status", "rollout history", "rollout undo", "rollout restart", "rollout pause", "rollout resume"]);
const OF_PODS = new Set(["logs", "exec", "attach", "port-forward", "cp", "top pod"]);
const OUTPUTS = ["custom-columns=", "json", "jsonpath=", "name", "wide", "yaml"];

export const completeKubectl = (sh: KubernetesSession, words: string[], word: string): string[] | "files" => {
  const { cluster } = sh;
  let command = "";
  const args: string[] = [];
  let namespace: string | undefined;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === "--") return "files";
    if (w.startsWith("-")) {
      const flag = [...(usageOf(command)?.flags ?? []), ...GLOBAL].find((f) => w === `--${f.name}` || w === `-${f.short}`);
      if (flag?.value === true && i + 1 < words.length) {
        if (flag.name === "namespace") namespace = words[i + 1];
        i++;
      } else if (/^(-n|--namespace=)./.test(w)) namespace = w.replace(/^(-n|--namespace=)/, "");
      continue;
    }
    const under = command ? subcommands(command) : topCommands();
    if (under.includes(w)) command = command ? `${command} ${w}` : w;
    else args.push(w);
  }
  const config = readConfig(sh);
  namespace ??= config.contexts?.find((c) => c.name === config["current-context"])?.context.namespace ?? "default";
  const names = (kind: string) => cluster.list(kind, RESOURCES.find((r) => r.kind === kind)!.namespaced ? namespace : undefined).map((o) => o.metadata.name);

  const last = words[words.length - 1] ?? "";
  if (/^(-n|--namespace)$/.test(last)) return names("Namespace");
  if (/^(-f|--filename|-k)$/.test(last)) return "files";
  if (/^(-o|--output)$/.test(last)) return OUTPUTS;
  if (/^--context$/.test(last)) return (config.contexts ?? []).map((c) => c.name);
  if (/^(-c|--container)$/.test(last) && args[0]) return (cluster.find<Pod>("Pod", namespace, args[0].replace(/^pods?\//, ""))?.spec?.containers ?? []).map((c) => c.name);
  const [, option, start] = word.match(/^(--[\w-]+=)(.*)$/) ?? [];
  if (option) {
    const values = option === "--namespace=" ? names("Namespace") : option === "--output=" ? OUTPUTS : option === "--dry-run=" ? ["client", "none", "server"] : [];
    return values.filter((v) => v.startsWith(start)).map((v) => option + v);
  }
  if (word.startsWith("-")) return [...(usageOf(command)?.flags ?? []), ...GLOBAL].map((f) => `--${f.name}${f.value === true ? "=" : ""}`);

  const under = command ? subcommands(command) : topCommands();
  if (under.length && !args.length && command !== "create") return under;
  if (command === "create") return under;
  if (command === "explain") return RESOURCES.map((r) => r.plural);
  if (command === "config use-context") return (config.contexts ?? []).map((c) => c.name);
  if (command === "cordon" || command === "uncordon" || command === "drain" || command === "top node") return names("Node");
  if (OF_PODS.has(command)) {
    if (command === "cp" && (args.length > 1 || /^[./~]/.test(word))) return "files";
    if (args.length && command !== "cp") return [];
    const [type, part] = word.split("/");
    const kind = part === undefined ? undefined : findResource(type);
    return kind ? names(kind.kind).map((n) => `${type}/${n}`) : [...names("Pod"), ...(command === "top pod" ? [] : ["deployment/", "service/", "pod/"])];
  }
  if (!TYPED.has(command)) return "files";
  const [type, part] = word.split("/");
  if (part !== undefined) {
    const kind = findResource(type);
    return kind ? names(kind.kind).map((n) => `${type}/${n}`) : [];
  }
  if (!args.length) return command.startsWith("rollout") ? ["daemonset", "deployment", "statefulset"] : [...RESOURCES.filter((r) => r.verbs.includes("get")).map((r) => r.plural), ...(command === "get" || command === "delete" ? ["all"] : [])];
  const kind = findResource(args[0]);
  if (!kind) return [];
  if (command === "set image" && args.length > 1) {
    const o = cluster.find(kind.kind, namespace, args[1]);
    return ((o?.kind === "Pod" ? o.spec : o?.spec?.template?.spec)?.containers ?? []).map((c: { name: string }) => `${c.name}=`);
  }
  return names(kind.kind).filter((n) => !args.includes(n));
};
