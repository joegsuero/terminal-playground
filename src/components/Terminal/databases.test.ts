import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Saved } from "@/lib/pg/server";

type Request = { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void };

/** As much of IndexedDB as is used here: requests that answer later, in order. */
const fakeIndexedDB = (rows: Map<string, unknown>, room = () => true) => {
  const later = (fill: (r: Request) => void) => {
    const request: Request = {};
    setTimeout(() => {
      fill(request);
      request.onsuccess?.();
    });
    return request;
  };
  const transaction = () => {
    const tx: Record<string, unknown> = {};
    const ask = (work: () => unknown) => {
      const request = later((r) => (r.result = work()));
      setTimeout(() => setTimeout(() => (tx[room() ? "oncomplete" : "onabort"] as () => void)?.()));
      return request;
    };
    const undo = new Map(rows);
    tx.objectStore = () => ({
      get: (key: string) => ask(() => rows.get(key)),
      put: (value: unknown, key: string) => ask(() => (room() ? rows.set(key, value) : rows.set(key, undo.get(key)))),
      delete: (key: string) => ask(() => rows.delete(key)),
    });
    return tx;
  };
  return { open: () => later((r) => ((r.result = { transaction, createObjectStore() {} }), r.onupgradeneeded?.())) };
};

const files = (text: string): Saved => ({ data: new Blob([text]), database: "shop" });
const text = async (saved: Saved | null) => saved && (await saved.data.text());

describe("the databases of this browser", () => {
  let rows: Map<string, unknown>;
  let databases: typeof import("./databases");

  beforeEach(async () => {
    rows = new Map();
    vi.stubGlobal("indexedDB", fakeIndexedDB(rows));
    vi.resetModules();
    databases = await import("./databases");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("are kept for the next visit, whole, and the last one saved wins", async () => {
    const [one, two] = [databases.databaseStore(), databases.databaseStore()];
    expect(await one.load()).toBeNull();
    await Promise.all([one.save(files("one")), two.save(files("two"))]);
    expect(await text(await one.load())).toBe("two");
  });

  it("are forgotten when it starts over, and a save on its way does not bring them back", async () => {
    const before = databases.databaseStore();
    await before.save(files("old"));
    const onItsWay = before.save(files("newer"));
    databases.clearDatabases();
    const after = databases.databaseStore();
    const late = before.save(files("late"));
    expect(await after.load()).toBeNull();
    await Promise.all([onItsWay, late]);
    expect(await after.load()).toBeNull();
    expect([before.stale, after.stale]).toEqual([true, false]);
    await after.save(files("new"));
    expect(await text(await after.load())).toBe("new");
  });

  it("say it when they cannot be kept", async () => {
    vi.stubGlobal("indexedDB", fakeIndexedDB(rows, () => false));
    await expect(databases.databaseStore().save(files("big"))).rejects.toBeUndefined();
    vi.stubGlobal("indexedDB", undefined);
    vi.resetModules();
    const none = await import("./databases");
    await expect(none.databaseStore().load()).rejects.toThrow();
    none.clearDatabases();
  });
});
