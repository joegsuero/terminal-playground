/**
 * Where the databases of the SQL tab are kept in this browser: IndexedDB, for
 * they are too large for localStorage. Without it (a private window of some
 * browsers) everything works and is forgotten when the page closes.
 *
 * Two tabs of the browser each have their own server, and the last one that
 * saves wins: what is kept is always one whole copy.
 */
import type { Saved, Store } from "@/lib/pg/server";

const NAME = "terminal-playground";
const TABLE = "databases";
const KEY = "postgres";

const settled = <T>(request: IDBRequest<T>) =>
  new Promise<T>((done, stop) => {
    request.onsuccess = () => done(request.result);
    request.onerror = () => stop(request.error);
  });

let opened: Promise<IDBDatabase> | undefined;

const connection = (): Promise<IDBDatabase> =>
  (opened ??= new Promise<IDBDatabase>((done, stop) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(TABLE);
    request.onsuccess = () => {
      // The browser may close it, to free space or because it was cleared in its settings.
      request.result.onclose = () => (opened = undefined);
      done(request.result);
    };
    request.onerror = () => stop(request.error);
  }).catch((e) => {
    opened = undefined;
    throw e;
  }));

/** Run one operation. They end in the order they were asked for. */
const run = async <T>(mode: IDBTransactionMode, operation: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  const transaction = (await connection()).transaction(TABLE, mode);
  const result = await settled(operation(transaction.objectStore(TABLE)));
  if (mode === "readwrite") {
    // It is only kept when the transaction ends: there may be no room.
    await new Promise<void>((done, stop) => {
      transaction.oncomplete = () => done();
      transaction.onabort = () => stop(transaction.error);
    });
  }
  return result;
};

/** How many times it was started over. */
let round = 0;

export interface DatabaseStore extends Store {
  /** It was started over since: this one no longer saves. */
  readonly stale: boolean;
}

export const databaseStore = (): DatabaseStore => {
  const mine = round;
  return {
    get stale() {
      return mine !== round;
    },
    load: async () => (await run<Saved | undefined>("readonly", (table) => table.get(KEY))) ?? null,
    save: async (saved) => {
      if (mine === round) await run("readwrite", (table) => table.put(saved, KEY));
    },
  };
};

/** Forget the databases, and what was about to be saved. */
export const clearDatabases = (): void => {
  round++;
  run("readwrite", (table) => table.delete(KEY)).catch(() => {
    /* nothing was saved */
  });
};
