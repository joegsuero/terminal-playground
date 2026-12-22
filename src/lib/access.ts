/**
 * Users and permissions: who may do what to a file, decided from its owner,
 * its group and its mode as the kernel does. root may do everything, except
 * run a file nobody can run.
 */
import { modeToNumber } from "./mode";
import type { FileSystemItem, VirtualFileSystem } from "./vfs";

export interface User {
  name: string;
  uid: number;
  gid: number;
  home: string;
  /** Names of the groups they belong to, their own first. */
  groups: string[];
}

export const ROOT: User = { name: "root", uid: 0, gid: 0, home: "/root", groups: ["root"] };
/** Who a system without a user list logs in as. */
const NOBODY_ELSE: User = { name: "user", uid: 1000, gid: 1000, home: "/home/user", groups: ["user", "sudo"] };

const rows = (vfs: VirtualFileSystem, path: string) => (vfs.getItem(path)?.content ?? "").split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split(":"));

export interface Group {
  name: string;
  gid: number;
  members: string[];
}

export const listGroups = (vfs: VirtualFileSystem): Group[] => rows(vfs, "/etc/group").map(([name, , gid, members = ""]) => ({ name, gid: Number(gid), members: members.split(",").filter(Boolean) }));

export const listUsers = (vfs: VirtualFileSystem): User[] => {
  const groups = listGroups(vfs);
  return rows(vfs, "/etc/passwd").map(([name, , uid, gid, , home]) => {
    const own = groups.find((g) => g.gid === Number(gid))?.name ?? gid;
    return { name, uid: Number(uid), gid: Number(gid), home, groups: [own, ...groups.filter((g) => g.name !== own && g.members.includes(name)).map((g) => g.name)] };
  });
};

/** A user by name. root exists even if someone removed /etc/passwd. */
export const findUser = (vfs: VirtualFileSystem, name: string): User | undefined =>
  listUsers(vfs).find((u) => u.name === name) ?? [ROOT, ...(vfs.exists("/etc/passwd") ? [] : [NOBODY_ELSE])].find((u) => u.name === name);

const BIT = { r: 4, w: 2, x: 1 };

export const permits = (item: FileSystemItem, user: User, what: "r" | "w" | "x"): boolean => {
  const mode = modeToNumber(item.permissions);
  if (user.uid === 0) return what !== "x" || item.type === "directory" || (mode & 0o111) !== 0;
  const shift = item.owner === user.name ? 6 : user.groups.includes(item.group) ? 3 : 0;
  return ((mode >> shift) & BIT[what]) !== 0;
};

const parentOf = (abs: string) => abs.slice(0, abs.lastIndexOf("/")) || "/";

/** Why the user cannot get to the directory a path is in, or null. */
export const blocked = (vfs: VirtualFileSystem, abs: string, user: User): string | null => {
  const parts = abs.split("/").filter(Boolean).slice(0, -1);
  let at = "/";
  for (const part of ["", ...parts]) {
    if (part) at = at === "/" ? `/${part}` : `${at}/${part}`;
    const item = vfs.getItem(at);
    if (!item) return "No such file or directory";
    if (item.type !== "directory") return "Not a directory";
    if (!permits(item, user, "x")) return "Permission denied";
  }
  return null;
};

/** Why the user cannot create, rename or remove the entry at a path, or null. */
export const lockedIn = (vfs: VirtualFileSystem, abs: string, user: User): string | null => {
  const reason = blocked(vfs, abs, user);
  if (reason) return reason;
  if (vfs.isReadOnly(abs)) return "Read-only file system";
  const parent = vfs.getItem(parentOf(abs))!;
  if (!permits(parent, user, "w")) return "Permission denied";
  // In a sticky directory (/tmp) only the owner removes or replaces a file.
  const item = vfs.getItem(abs);
  if (item && user.uid !== 0 && modeToNumber(parent.permissions) & 0o1000 && item.owner !== user.name && parent.owner !== user.name) return "Operation not permitted";
  return null;
};
