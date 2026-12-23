/**
 * The simulated Docker CLI: every `docker SUBCOMMAND` the playground knows.
 * Handlers take the words after the subcommand and the shared DockerEngine.
 */
import {
  attach,
  commit,
  containerPrune,
  cp,
  create,
  diff,
  exec,
  kill,
  logs,
  pause,
  port,
  ps,
  rename,
  restart,
  rm,
  run,
  start,
  stats,
  stop,
  top,
  unpause,
  update,
  wait,
} from "./containers";
import { build } from "./build";
import { builderPrune, buildxCommands } from "./builder";
import { compose } from "./compose";
import { context } from "./context";
import { events } from "./events";
import { history } from "./history";
import { exportContainer, imagePrune, images, importImage, load, pull, push, rmi, save, search, tag } from "./images";
import { network, volume } from "./objects";
import { login, logout, manifestInspect } from "./registry";
import { help, info, inspect, inspectContainer, inspectImage, system, version } from "./system";
import { DockerCommandFunction, group, notSimulated } from "./util";

export type { DockerCommandFunction, DockerOutput } from "./util";
export { DockerError } from "./util";

const container = group("container", {
  attach, commit, cp, create, diff, exec, export: exportContainer, inspect: inspectContainer, kill, logs, ls: ps, pause, port,
  prune: containerPrune, rename, restart, rm, run, start, stats, stop, top, unpause, update, wait,
}, { list: "ls", ps: "ls", remove: "rm" });

const builder = group("builder", { build, prune: builderPrune });
const buildx = group("buildx", { build, ...buildxCommands }, { b: "build" });

const image = group("image", {
  build, history, import: importImage, inspect: inspectImage, load, ls: images, prune: imagePrune, pull, push, rm: rmi, save, tag,
}, { list: "ls", remove: "rm" });

const manifest = group("manifest", {
  inspect: manifestInspect,
  ...Object.fromEntries(["annotate", "create", "push", "rm"].map((c) => [c, () => notSimulated(`docker manifest ${c}`)])),
});

export const commands: Record<string, DockerCommandFunction> = {
  attach, build, builder, buildx, commit, compose, container, context, cp, create, diff, events, exec, export: exportContainer, help, history, image, images,
  import: importImage, info, inspect, kill, load, login, logout, logs, manifest, network, pause, port, ps, pull, push, rename, restart, rm, rmi, run, save, search,
  start, stats, stop, system, tag, top, unpause, update, version, volume, wait,
};

/** Real ones that need more than one computer, or a service of Docker's. */
export const NOT_HERE = new Set(["ai", "checkpoint", "config", "debug", "desktop", "extension", "init", "model", "node", "plugin", "sbom", "scout", "secret", "service", "stack", "swarm", "trust"]);

/** Subcommands offered by tab completion after `docker `. */
export const SUBCOMMANDS = Object.keys(commands).filter((c) => c !== "help").concat(["--help", "--version"]);
