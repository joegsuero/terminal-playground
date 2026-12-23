import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseStore } from "./databases";
import { clearSaved, loadSaved, saveSoon, STORAGE_KEYS } from "./storage";

const store = new Map<string, string>();

beforeEach(() => {
  vi.useFakeTimers();
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
});
afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("saving an environment", () => {
  it("waits for a pause and keeps the last state", () => {
    saveSoon("k", () => "one");
    saveSoon("k", () => "two");
    expect(store.size).toBe(0);
    vi.advanceTimersByTime(300);
    expect(store.get("k")).toBe("two");
  });

  it("loading takes a save that is still waiting", () => {
    saveSoon("k", () => "fresh");
    expect(loadSaved("k")).toBe("fresh");
  });

  it("starting over drops what was saved and what was about to be", () => {
    store.set("k", "old");
    saveSoon("k", () => "newer");
    clearSaved("k");
    vi.advanceTimersByTime(1000);
    expect(loadSaved("k")).toBeNull();
  });

  it("the databases go with the files of the SQL tab", () => {
    const databases = databaseStore();
    clearSaved(STORAGE_KEYS.linux);
    expect(databases.stale).toBe(false);
    clearSaved(STORAGE_KEYS.sql);
    expect(databases.stale).toBe(true);
  });
});
