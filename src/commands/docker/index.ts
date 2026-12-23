/**
 * The simulated Docker CLI: every `docker SUBCOMMAND` the playground knows.
 * Handlers take the words after the subcommand and the shared DockerEngine.
 */
import {
  attach,
  commit,
  containerPrune,
  create,
  exec,
  kill,
  logs,
  port,
  ps,
  restart,
  rm,
  run,
  start,
  stats,
  stop,
} from "./containers";
import { build, builderPrune, history } from "./build";
import { imagePrune, images, load, pull, rmi, save, tag } from "./images";
import { network, volume } from "./objects";
import { help, info, inspect, system, version } from "./system";
import { DockerCommandFunction, group } from "./util";

export type { DockerCommandFunction, DockerOutput } from "./util";
export { DockerError } from "./util";

const typed =
  (type: string): DockerCommandFunction =>
  (args, engine, client) =>
    inspect(["--type", type, ...args], engine, client);

const container = group("container", {
  attach, commit, create, exec, inspect: typed("container"), kill, logs, ls: ps, port,
  prune: containerPrune, restart, rm, run, start, stats, stop,
}, { list: "ls", ps: "ls", remove: "rm" });

const builder = group("builder", { build, prune: builderPrune });
const buildx = group("buildx", { build });

const image = group("image", {
  build, history, inspect: typed("image"), load, ls: images, prune: imagePrune, pull, rm: rmi, save, tag,
}, { list: "ls", remove: "rm" });

export const commands: Record<string, DockerCommandFunction> = {
  attach, build, builder, buildx, commit, container, create, exec, help, history, image, images, info, inspect, kill, load, logs,
  network, port, ps, pull, restart, rm, rmi, run, save, start, stats, stop, system, tag, version,
  volume,
};

/** Subcommands offered by tab completion after `docker `. */
export const SUBCOMMANDS = Object.keys(commands).filter((c) => c !== "help").concat(["--help", "--version"]);
