/** Where each environment is saved in this browser. */
import type { ReadyEnvironmentId } from "@/lib/environments";
import { clearDatabases } from "./databases";

// docker v2: a fresh daemon starts empty, the way the lessons expect. v1 saves
// held demo containers that clashed with them, so they are dropped.
export const STORAGE_KEYS: Record<ReadyEnvironmentId, string> = { linux: "linux-vfs-v1", docker: "docker-engine-v2", git: "git-vfs-v1", kubernetes: "k8s-cluster-v1", sql: "sql-vfs-v1" };
const LEGACY_KEYS = ["docker-engine-v1"];

/** Saves waiting for a pause in the typing. */
const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; save: () => void }>();

export const saveSoon = (key: string, serialize: () => string) => {
  clearTimeout(pending.get(key)?.timer);
  const save = () => {
    pending.delete(key);
    try {
      localStorage.setItem(key, serialize());
    } catch {
      /* private mode, or no room left */
    }
  };
  pending.set(key, { save, timer: setTimeout(save, 300) });
};

export const loadSaved = (key: string): string | null => {
  // Coming back within the pause: what is on its way counts.
  const waiting = pending.get(key);
  if (waiting) {
    clearTimeout(waiting.timer);
    waiting.save();
  }
  try {
    LEGACY_KEYS.forEach((k) => localStorage.removeItem(k));
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

/** Forget an environment, so it starts over the next time it opens. */
export const clearSaved = (key: string) => {
  clearTimeout(pending.get(key)?.timer);
  pending.delete(key);
  if (key === STORAGE_KEYS.sql) clearDatabases();
  try {
    localStorage.removeItem(key);
  } catch {
    /* nothing was saved */
  }
};
