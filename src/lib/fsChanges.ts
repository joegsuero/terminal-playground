/**
 * What a container changed in the files of its image: its writable layer.
 * Saving only this keeps the saves small, and it is what `docker diff` lists
 * and `docker commit` keeps.
 */
import type { FileSystemItem, VirtualFileSystem } from "./vfs";

/** Path -> the entry there now, or null when it is gone. */
export type Changes = Record<string, FileSystemItem | null>;

type Files = Pick<VirtualFileSystem, "getItem" | "list"> & { covers?(abs: string): boolean };

const same = (a: FileSystemItem, b: FileSystemItem) =>
  a.type === b.type &&
  a.content === b.content &&
  a.target === b.target &&
  a.inode === b.inode &&
  a.permissions === b.permissions &&
  a.owner === b.owner &&
  a.group === b.group &&
  (a.type === "directory" || a.modified.getTime() === b.modified.getTime());

/** @param skip paths that never count. */
export const diffFiles = (before: Files, after: Files, skip: Set<string> = new Set()): Changes => {
  const changes: Changes = {};
  const walk = (dir: string) => {
    const base = dir === "/" ? "" : dir;
    const old = new Map(before.list(dir).map((i) => [i.name, i]));
    for (const item of after.list(dir)) {
      const path = `${base}/${item.name}`;
      const was = old.get(item.name);
      old.delete(item.name);
      if (skip.has(path)) continue;
      if (!was || !same(was, item)) changes[path] = item;
      if (item.type === "directory" && !after.covers?.(path)) walk(path);
    }
    for (const name of old.keys()) if (!skip.has(`${base}/${name}`)) changes[`${base}/${name}`] = null;
  };
  walk("/");
  return changes;
};

export const applyChanges = (fs: VirtualFileSystem, changes: Changes): void => {
  for (const [path, item] of Object.entries(changes)) {
    if (!item) {
      fs.remove(path, true);
      continue;
    }
    if ((fs.getItem(path)?.type === "directory") !== (item.type === "directory")) fs.remove(path, true);
    fs.put(path, { ...item, modified: new Date(item.modified) });
  }
};
