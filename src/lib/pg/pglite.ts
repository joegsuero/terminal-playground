/**
 * PGlite as a server: the real PostgreSQL, compiled to WebAssembly. Nothing of
 * it is loaded until someone starts it. In a page it runs in a worker
 * (components/Terminal/postgres.ts), and in the tests without one.
 */
import type { PGliteOptions } from "@electric-sql/pglite";
import { Backend, LoadError, StartOptions } from "./server";

/** What PGlite needs to start. Without them it looks beside its own code, as Node can. */
export type Parts = Pick<PGliteOptions, "pgliteWasmModule" | "initdbWasmModule" | "fsBundle">;

const squeeze = (blob: Blob, how: CompressionStream | DecompressionStream) => new Response(blob.stream().pipeThrough(how)).blob();
const GZIP = "application/gzip";

/** A data directory, ready to be kept. It takes a while: the server can work meanwhile. */
export const compress = async (data: Blob): Promise<Blob> => new Blob([await squeeze(data, new CompressionStream("gzip"))], { type: GZIP });

/** Start PostgreSQL on a data directory, or on a new one. */
export const startPglite = async ({ data, database }: StartOptions, parts: Parts = {}): Promise<Backend> => {
  const { PGlite } = await import("@electric-sql/pglite").catch((e) => {
    throw new LoadError(e.message);
  });
  const files = data?.type === GZIP ? await squeeze(data, new DecompressionStream("gzip")) : data;
  const db = await PGlite.create({
    ...parts,
    database,
    ...(files && { loadDataDir: new Blob([files], { type: "application/x-tar" }) }),
    startParams: [
      // PGlite sets a search_path that a usual server does not have.
      ...PGlite.defaultStartParams.filter((p, i, all) => !p.startsWith("search_path") && !all[i + 1]?.startsWith("search_path")),
      // Old logs are removed and not used again: full of leftovers, they would double what is kept.
      "-c",
      "wal_recycle=off",
    ],
  }).catch((e) => {
    // Its file system throws objects that are not errors.
    throw e instanceof Error ? e : new Error(`${e?.name ?? e} ${e?.errno ?? ""}`.trim());
  });
  return {
    exec: async (message) => db.execProtocolRawSync(message),
    dump: async () => new Blob([await db.dumpDataDir("none", false)]),
    close: () => db.close(),
  };
};
