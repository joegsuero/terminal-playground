/**
 * The terminal of each environment. They load when their tab opens: someone
 * who only wants a shell does not wait for a Docker daemon.
 */
import { lazy } from "react";
import { loadGit } from "@/commands/git/lazy";
import type { ReadyEnvironmentId } from "@/lib/environments";
import type { EnvironmentTerminalProps } from "./types";

export const TERMINALS: Record<ReadyEnvironmentId, React.LazyExoticComponent<React.FC<EnvironmentTerminalProps>>> = {
  linux: lazy(() => import("./LinuxTerminal").then((m) => ({ default: m.LinuxTerminal }))),
  docker: lazy(() => import("./DockerTerminal").then((m) => ({ default: m.DockerTerminal }))),
  git: lazy(() => Promise.all([import("./GitTerminal"), loadGit()]).then(([m]) => ({ default: m.GitTerminal }))),
  kubernetes: lazy(() => import("./KubernetesTerminal").then((m) => ({ default: m.KubernetesTerminal }))),
  sql: lazy(() => import("./SqlTerminal").then((m) => ({ default: m.SqlTerminal }))),
};
