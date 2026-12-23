/** What every kubectl command works with: the cluster, the shell it was typed in, and ~/.kube/config. */
import { rawText } from "@/lib/process";
import type { ProcessIO } from "@/lib/process";
import type { KubernetesSession } from "@/lib/KubernetesSession";
import type { Cluster } from "@/lib/k8s/Cluster";
import { ApiError } from "@/lib/k8s/errors";
import { ADMIN, may, refusal } from "@/lib/k8s/rbac";
import type { Resource } from "@/lib/k8s/resources";
import type { Loose } from "@/lib/k8s/types";
import { parseManifest, toYaml, YamlError } from "@/lib/yaml";
import type { ShellSession } from "@/lib/ShellSession";
import { err, info, note } from "@/commands/linux/util";
import type { Flags } from "./flags";

/** Something kubectl itself refuses. `note` is a word of the playground about it. */
export class KubectlError extends Error {
  constructor(
    message: string,
    readonly note?: string,
    /** The message is complete: no "error: " before it. */
    readonly plain = false
  ) {
    super(message);
  }
}

export const fail = (message: string, aside?: string): never => {
  throw new KubectlError(message, aside);
};
/** Part of the real kubectl that is not here. */
export const notSimulated = (what: string): never => {
  throw new KubectlError("", `(${what} is part of the real Kubernetes, but this playground does not simulate it: nothing was done)`, true);
};

export interface KubeConfig {
  "current-context"?: string;
  clusters?: { name: string; cluster: Loose }[];
  contexts?: { name: string; context: { cluster: string; user: string; namespace?: string } }[];
  users?: { name: string; user: Loose }[];
  [field: string]: Loose;
}

export const configPath = (session: ShellSession) => session.envVars.KUBECONFIG?.split(":")[0] || `${session.user.home}/.kube/config`;

export const readConfig = (session: ShellSession, path = configPath(session)): KubeConfig => {
  const file = session.readForRedirect(path);
  if ("error" in file) {
    if (file.error === "No such file or directory") return {};
    return fail(`error loading config file "${path}": open ${path}: ${file.error.toLowerCase()}`);
  }
  try {
    return (parseManifest(file.content)[0] ?? {}) as KubeConfig;
  } catch (e) {
    if (!(e instanceof YamlError)) throw e;
    return fail(`error loading config file "${path}": ${e.message}`);
  }
};

export const writeConfig = (session: ShellSession, config: KubeConfig, path = configPath(session)): void => {
  if (!session.createFile(path, toYaml(config, "", { go: true }))) fail(`open ${path}: ${session.problem.toLowerCase()}`);
};

export class Context {
  readonly cluster: Cluster;
  readonly config: KubeConfig;
  /** The namespace asked for, or the one of the context. */
  readonly namespace: string;
  /** Someone said which one: a manifest cannot say another. */
  readonly named: boolean;
  /** Who asks: the administrator, or the one of --as. */
  readonly user: string;
  /** An error was printed: the command fails, but goes on. */
  failed = false;

  constructor(
    readonly session: KubernetesSession,
    readonly io: ProcessIO,
    readonly flags: Flags
  ) {
    this.cluster = session.cluster;
    this.config = readConfig(session, flags.get("kubeconfig") ?? undefined);
    const context = flags.get("context") ?? this.config["current-context"];
    const found = this.config.contexts?.find((c) => c.name === context);
    if (flags.get("context") !== undefined && !found) throw new KubectlError(`context "${context}" does not exist`);
    this.user = flags.get("as") ?? ADMIN;
    if (flags.has("as") && !/^(get|describe|delete|run|create.*|auth.*)$/.test(flags.command)) throw new KubectlError("", `(--as works here with get, describe, create, run, delete and auth can-i: nothing was done)`, true);
    this.named = flags.has("namespace");
    this.namespace = flags.get("namespace") || found?.context.namespace || "default";
  }

  /** Every command but `config` needs a cluster to talk to. */
  connect(): this {
    const { config, flags } = this;
    const context = config.contexts?.find((c) => c.name === (flags.get("context") ?? config["current-context"]))?.context;
    const server = config.clusters?.find((c) => c.name === context?.cluster)?.cluster.server as string | undefined;
    if (!server) {
      this.err(`E${new Date().toISOString().slice(5, 10).replace("-", "")} ${new Date().toISOString().slice(11, 23)}000    4242 memcache.go:265] "Unhandled Error" err="couldn't get current server API group list: Get \\"http://localhost:8080/api?timeout=32s\\": dial tcp 127.0.0.1:8080: connect: connection refused"`);
      throw new KubectlError("The connection to the server localhost:8080 was refused - did you specify the right host or port?", "(kubectl reads who and where the cluster is from ~/.kube/config)", true);
    }
    if (server !== "https://127.0.0.1:36443") throw new KubectlError(`The connection to the server ${server.replace(/^https?:\/\//, "")} was refused - did you specify the right host or port?`, "(the cluster of this playground is at https://127.0.0.1:36443)", true);
    return this;
  }

  /** Stop when the one who asks may not do it. */
  checkAccess(verb: string, r: Resource, namespace?: string, name?: string): void {
    if (!may(this.cluster, this.user, { verb, group: r.group, resource: r.plural, namespace, name })) throw new ApiError("Forbidden", refusal(this.user, verb, r, namespace, name));
  }

  /** Print to standard output, with a line break at the end if there was none. */
  out(text: string): void {
    this.raw(text.endsWith("\n") ? text : `${text}\n`);
  }
  raw(text: string): void {
    if (text) this.io.out.write(rawText(text));
  }
  /** Print an error and fail in the end. */
  err(text: string): void {
    this.failed = true;
    this.io.write([err(text)]);
  }
  /** Print to standard error without failing. */
  warn(text: string): void {
    this.io.write([info(text)]);
  }
  note(text: string): void {
    this.io.write([note(text)]);
  }

  now(): number {
    return this.cluster.now();
  }
}
