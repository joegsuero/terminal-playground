/** The PostgreSQL server of the page. Its files arrive when someone starts it. */
import initdbUrl from "@electric-sql/pglite/initdb.wasm?url";
import filesUrl from "@electric-sql/pglite/pglite.data?url";
import postgresUrl from "@electric-sql/pglite/pglite.wasm?url";
import { compress, Parts } from "@/lib/pg/pglite";
import { Backend, LoadError, PgServer, StartOptions, Store } from "@/lib/pg/server";
import { SHOP, SHOP_SQL } from "@/lib/pg/shop";
import { DatabaseStore, databaseStore } from "./databases";
import type { Ask, Reply } from "./postgres.worker";

const download = async (url: string): Promise<Response> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`the server of this page answered ${response.status}`);
  return response;
};
const program = async (url: string) => WebAssembly.compile(await (await download(url)).arrayBuffer());

let parts: Promise<Parts> | undefined;

/** The program and the files it needs: downloaded once, though it may start many times. */
const loadParts = (): Promise<Parts> => {
  if (typeof WebAssembly === "undefined") return Promise.reject(new LoadError("this browser has no WebAssembly"));
  return (parts ??= Promise.all([program(postgresUrl), program(initdbUrl), download(filesUrl).then((r) => r.blob())]).then(
    ([pgliteWasmModule, initdbWasmModule, fsBundle]) => ({ pgliteWasmModule, initdbWasmModule, fsBundle }),
    (e) => {
      parts = undefined;
      throw new LoadError(e.message);
    }
  ));
};

/** Start it in a worker, which can be ended whatever it is doing. */
const start = async (options: StartOptions): Promise<Backend> => {
  const parts = await loadParts();
  const worker = new Worker(new URL("./postgres.worker.ts", import.meta.url), { type: "module" });
  const waiting: { done: (value: never) => void; stop: (e: Error) => void }[] = [];
  let ended: Error | undefined;
  const end = (why: Error) => {
    ended ??= why;
    worker.terminate();
    for (const { stop } of waiting.splice(0)) stop(ended);
  };
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    const { done, stop } = waiting.shift()!;
    if ("done" in data) done(data.done as never);
    else stop(data.load ? new LoadError(data.failed) : new Error(data.failed));
  };
  // Its code did not arrive.
  worker.onerror = (e) => end(new LoadError(e.message || "its program did not arrive"));
  const ask = <T>(message: Ask) =>
    new Promise<T>((done, stop) => {
      if (ended) return stop(ended);
      waiting.push({ done, stop });
      worker.postMessage(message);
    });

  try {
    await ask({ start: options, parts });
  } catch (e) {
    end(e as Error);
    throw e;
  }
  return {
    exec: (message) => ask({ exec: message }),
    dump: () => ask({ dump: true }),
    close: async () => end(new Error("closed")),
    kill: () => end(new Error("killed")),
  };
};

/** What it keeps is only for itself, to go on after a query that was stopped. */
const nowhere: Store = { load: async () => null, save: async () => {} };

/** A new server. Without a store, its databases are forgotten when the page closes. */
export const startServer = (store = nowhere): PgServer => new PgServer({ start, compress, store, seed: { database: SHOP, sql: SHOP_SQL } });

let current: { server: PgServer; store: DatabaseStore } | undefined;

/**
 * The server, the same one while the page is open: it takes a moment to start,
 * and going to another tab and back should not end what it was saving. After
 * starting over it is a new one.
 */
export const postgresServer = (): PgServer => {
  if (!current || current.store.stale) {
    void current?.server.close();
    const store = databaseStore();
    current = { store, server: startServer(store) };
  }
  return current.server;
};
