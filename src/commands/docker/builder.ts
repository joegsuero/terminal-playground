/** What `docker build` keeps between builds, and `docker buildx …`. */
import type { CachedStep, DockerEngine } from "@/lib/DockerEngine";
import { ago, DockerCommandFunction, fail, formatSize, Prunable, pruneCommand, readOptions, stableId, table } from "./util";

export interface CacheRecord {
  id: string;
  step: CachedStep;
}

/** The cache, the last thing used first. */
export const cacheRecords = (engine: DockerEngine): CacheRecord[] =>
  [...engine.buildCache].map(([key, step]) => ({ id: stableId(key).slice(0, 25), step })).sort((a, b) => (b.step.used ?? 0) - (a.step.used ?? 0));

const sizeOf = (list: CacheRecord[]) => list.reduce((n, r) => n + r.step.size, 0);
const time = (at: number | undefined) => ago(new Date(at ?? 0).toISOString());

export const pruneCache = (engine: DockerEngine, wanted: (x: Prunable) => boolean): { records: CacheRecord[]; freed: number } => {
  const records = cacheRecords(engine).filter(({ step }) => wanted({ created: new Date(step.used ?? 0).toISOString() }));
  const gone = new Set(records.map((r) => r.step));
  for (const [key, step] of [...engine.buildCache]) if (gone.has(step)) engine.buildCache.delete(key);
  return { records, freed: sizeOf(records) };
};

const list = (records: CacheRecord[]) => table(["ID", "RECLAIMABLE", "SIZE", "LAST ACCESSED"], records.map(({ id, step }) => [id, "true", formatSize(step.size), time(step.used)]), 8);

export const builderPrune = pruneCommand(
  "builder prune",
  (o) => `WARNING! This will remove all ${o.has("-a", "--all") ? "" : "dangling "}build cache.`,
  (engine, _, wanted) => {
    const { records, freed } = pruneCache(engine, wanted);
    return `${records.length > 0 ? `${list(records)}\n` : ""}Total:\t${formatSize(freed)}`;
  }
);

/** The part of `docker system df -v` about the cache. */
export const cacheTable = (engine: DockerEngine): string =>
  table(
    ["CACHE ID", "CACHE TYPE", "SIZE", "CREATED", "LAST USED", "USAGE", "SHARED"],
    cacheRecords(engine).map(({ id, step }) => [id.slice(0, 12), "regular", formatSize(step.size), time(step.created), time(step.used), String(step.uses ?? 1), "false"])
  );

const du: DockerCommandFunction = (args, engine) => {
  const o = readOptions("buildx du", args);
  const records = cacheRecords(engine);
  const total = formatSize(sizeOf(records));
  const body = o.has("--verbose")
    ? records.map(({ id, step }) => `ID:\t\t${id}\nCreated at:\t${new Date(step.created ?? 0).toISOString()}\nMutable:\tfalse\nReclaimable:\ttrue\nShared:\t\tfalse\nSize:\t\t${formatSize(step.size)}\nDescription:\t${step.about ?? ""}\nUsage count:\t${step.uses ?? 1}\nLast used:\t${time(step.used)}\nType:\t\tregular\n`).join("\n")
    : list(records);
  return `${body}\nReclaimable:\t${total}\nTotal:\t\t${total}`;
};

const NAME = "default";
const VERSION = "v0.16.0";
const PLATFORMS = "linux/amd64, linux/amd64/v2, linux/amd64/v3, linux/386";
const known = (name = NAME) => (name === NAME ? undefined : fail(`ERROR: no builder "${name}" found`));

export const buildxCommands: Record<string, DockerCommandFunction> = {
  du,
  prune: builderPrune,
  ls: (args) => {
    readOptions("buildx ls", args);
    return table(["NAME/NODE", "DRIVER/ENDPOINT", "STATUS", "BUILDKIT", "PLATFORMS"], [["default*", "docker", "", "", ""], [" \\_ default", " \\_ default", "running", VERSION, PLATFORMS]]);
  },
  inspect: (args) => {
    known(readOptions("buildx inspect", args).positional[0]);
    return `Name:   ${NAME}\nDriver: docker\n\nNodes:\nName:             ${NAME}\nEndpoint:         ${NAME}\nStatus:           running\nBuildKit version: ${VERSION}\nPlatforms:        ${PLATFORMS}`;
  },
  use: (args) => {
    known(readOptions("buildx use", args).positional[0]);
    return "";
  },
  version: () => "github.com/docker/buildx v0.17.1 257815a",
};
