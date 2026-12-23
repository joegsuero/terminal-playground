/** The lists of users and groups in /etc, and how they change. */
import { findUser, listGroups, listUsers } from "./access";
import type { VirtualFileSystem } from "./vfs";
import { newFile } from "./vfs";

const DAY = 86_400_000;
export const today = () => Math.floor(Date.now() / DAY);

/** Change each line of one of these files. null takes the line away. */
export const editRows = (vfs: VirtualFileSystem, path: string, change: (fields: string[]) => string[] | null): void => {
  const lines = (vfs.stat(path)?.content ?? "").split("\n").filter(Boolean);
  vfs.writeFile(path, lines.flatMap((l) => (l.startsWith("#") ? [l] : change(l.split(":"))?.join(":") ?? [])).map((l) => `${l}\n`).join(""));
};

const addRow = (vfs: VirtualFileSystem, path: string, fields: (string | number)[]) => {
  if (vfs.stat(path)) vfs.writeFile(path, `${vfs.stat(path)!.content ?? ""}${fields.join(":")}\n`);
  else vfs.put(path, newFile("", `${fields.join(":")}\n`, "root", path === "/etc/shadow" ? "-rw-r-----" : undefined));
};

/** name, password, last change (in days), min, max, warn, inactive, expires. */
export const shadowOf = (vfs: VirtualFileSystem, name: string): string[] | undefined =>
  (vfs.stat("/etc/shadow")?.content ?? "").split("\n").map((l) => l.split(":")).find((r) => r[0] === name);

/** Change fields of a user in /etc/shadow, by number. A user from before that file existed gets a line. */
export const setShadow = (vfs: VirtualFileSystem, name: string, fields: Record<number, string>): void => {
  if (!shadowOf(vfs, name)) addRow(vfs, "/etc/shadow", [name, "!", today(), 0, 99_999, 7, "", "", ""]);
  editRows(vfs, "/etc/shadow", (r) => (r[0] === name ? Array.from({ length: 9 }, (_, i) => fields[i] ?? r[i] ?? "") : r));
};

const membersOf = (field: string | undefined) => (field ?? "").split(",").filter(Boolean);

export const editMembers = (vfs: VirtualFileSystem, group: string, change: (members: string[]) => string[]): void =>
  editRows(vfs, "/etc/group", (r) => (r[0] === group ? [...r.slice(0, 3), change(membersOf(r[3])).join(",")] : r));

export const addMember = (vfs: VirtualFileSystem, user: string, group: string): void => editMembers(vfs, group, (m) => [...new Set([...m, user])]);

export const isMember = (vfs: VirtualFileSystem, user: string, group: string): boolean => findUser(vfs, user)?.groups.includes(group) ?? false;

/** The first number from `from` that neither a user nor a group has. */
export const freeId = (vfs: VirtualFileSystem, from = 1000): number => {
  const used = new Set([...listUsers(vfs).map((u) => u.uid), ...listGroups(vfs).map((g) => g.gid)]);
  let id = from;
  while (used.has(id)) id++;
  return id;
};

/** Accounts for programs count down from here, those of people up from 1000. */
export const freeSystemId = (vfs: VirtualFileSystem): number => {
  const used = new Set([...listUsers(vfs).map((u) => u.uid), ...listGroups(vfs).map((g) => g.gid)]);
  let id = 999;
  while (used.has(id)) id--;
  return id;
};

export const addGroup = (vfs: VirtualFileSystem, name: string, gid: number): void => addRow(vfs, "/etc/group", [name, "x", gid, ""]);

export interface NewUser {
  name: string;
  uid: number;
  gid: number;
  comment?: string;
  home: string;
  shell: string;
}

export const addUser = (vfs: VirtualFileSystem, u: NewUser): void => {
  addRow(vfs, "/etc/passwd", [u.name, "x", u.uid, u.gid, u.comment ?? "", u.home, u.shell]);
  setShadow(vfs, u.name, { 1: "!", 2: String(today()) });
};

/** A home directory with what /etc/skel has. */
export const makeHome = (vfs: VirtualFileSystem, home: string, user: string, group: string, mode = "drwxr-x---"): void => {
  const copy = (from: string, to: string) => {
    for (const item of vfs.list(from)) {
      const path = `${to}/${item.name}`;
      if (item.type === "directory") {
        vfs.mkdir(path, true);
        copy(`${from}/${item.name}`, path);
      } else vfs.put(path, { ...item });
      vfs.chown(path, user, group);
    }
  };
  vfs.mkdir(home, true);
  copy("/etc/skel", home);
  vfs.chown(home, user, group);
  vfs.chmod(home, mode);
};

/** Take a user away, with the group that has their name if nobody else is in it. */
export const dropUser = (vfs: VirtualFileSystem, name: string): void => {
  const primary = findUser(vfs, name)?.gid;
  editRows(vfs, "/etc/passwd", (r) => (r[0] === name ? null : r));
  editRows(vfs, "/etc/shadow", (r) => (r[0] === name ? null : r));
  const shared = listUsers(vfs).some((u) => u.gid === primary);
  editRows(vfs, "/etc/group", (r) => {
    const rest = membersOf(r[3]).filter((m) => m !== name);
    return r[0] === name && Number(r[2]) === primary && !shared && rest.length === 0 ? null : [...r.slice(0, 3), rest.join(",")];
  });
};

export const dropGroup = (vfs: VirtualFileSystem, name: string): void => editRows(vfs, "/etc/group", (r) => (r[0] === name ? null : r));
