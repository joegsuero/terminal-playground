/** Tab completion after `docker `. */
import type { DockerEngine } from "@/lib/DockerEngine";
import { optionsIn } from "@/lib/complete";
import { SUBCOMMANDS } from ".";
import { COMPOSE_COMMANDS } from "./compose";
import { usageFor } from "./system";
import { refString } from "./util";

/** Subcommands whose next word is a container. */
const CONTAINER_ARG = ["attach", "start", "stop", "restart", "kill", "rm", "logs", "exec", "inspect", "stats", "port", "commit", "top", "diff", "rename", "wait", "cp"];
/** Subcommands whose next word is an image. */
const IMAGE_ARG = ["run", "create", "pull", "rmi", "tag", "save", "history", "push"];

/**
 * What can follow the words typed so far, or null when it is a file name.
 * @param words what comes after "docker", without the word under the cursor.
 * @param word the word under the cursor, as far as it is typed.
 */
export const completeDocker = (engine: DockerEngine, words: string[], word = ""): string[] | null => {
  const [sub, action] = words;
  if (sub === undefined) return SUBCOMMANDS;
  if (word.startsWith("-") && !(sub === "exec" && words.length > 2)) return [...optionsIn(usageFor(sub) ?? ""), "--help"];
  const given = words.slice(1).filter((w) => !w.startsWith("-"));
  if (CONTAINER_ARG.includes(sub)) return engine.containers.map((c) => c.name);
  if (IMAGE_ARG.includes(sub)) return given.length === 0 ? engine.images.filter((i) => i.repository !== "<none>").map(refString) : [];
  if (sub === "compose") return given.length === 0 ? COMPOSE_COMMANDS : [...new Set(engine.containers.map((c) => c.labels?.["com.docker.compose.service"]).filter(Boolean) as string[])];
  if (sub === "system") return action === undefined ? ["df", "info", "prune"] : [];
  if (sub === "volume") {
    if (action === undefined) return ["create", "inspect", "ls", "prune", "rm"];
    return ["inspect", "rm"].includes(action) ? engine.volumes.map((v) => v.name) : [];
  }
  if (sub === "network") {
    if (action === undefined) return ["connect", "create", "disconnect", "inspect", "ls", "prune", "rm"];
    if (!["inspect", "rm", "connect", "disconnect"].includes(action)) return [];
    return given.length <= 1 ? engine.networks.map((n) => n.name) : engine.containers.map((c) => c.name);
  }
  return ["build", "load"].includes(sub) ? null : [];
};
