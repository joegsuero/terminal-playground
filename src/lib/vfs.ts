/**
 * Framework-agnostic virtual file system.
 *
 * Stores the directory tree as a map of absolute directory path -> entries,
 * exactly like a real shell would resolve inodes. All methods operate on
 * already-resolved absolute paths; path normalization (cwd, ~, .., .) is the
 * caller's responsibility (see ShellSession.resolvePath).
 * Links are not: see `resolve`.
 */

import { contentSize } from "./archive";
import { withSystemFiles } from "./systemFiles";

export interface FileSystemItem {
  name: string;
  type: "file" | "directory" | "link";
  content?: string;
  /** Where a symbolic link points, as it was written. */
  target?: string;
  /** One of /dev: null, urandom... (see devices.ts). */
  device?: string;
  /** Shared by the names of one file (hard links). Files with a single name have none. */
  inode?: number;
  permissions: string;
  owner: string;
  group: string;
  size: number;
  modified: Date;
}

export interface FileSystemData {
  [path: string]: FileSystemItem[];
}

export const HOME = "/home/user";

/** How the content of a program starts, when it is not a script. */
export const BINARY = "\u007fELF\n";

/** The program a file is. A copy or a link runs the same one. */
export const programFile = (name: string) => `${BINARY}program ${name}\n`;
export const programIn = (content: string | undefined): string | undefined =>
  content?.startsWith(`${BINARY}program `) ? content.slice(BINARY.length + 8).trimEnd() : undefined;

/**
 * Files that nobody saves, because they show something else: /proc, /dev, and
 * the programs that are installed.
 */
export interface LiveFiles {
  getItem(abs: string): FileSystemItem | null;
  list(abs: string): FileSystemItem[];
  /** Whether they cannot be changed, not even by root. */
  isFixed(abs: string): boolean;
}

/** What has to last between visits and is not a file. */
export interface SystemState {
  /** Packages added to those the computer comes with, and taken away from them. */
  installed?: string[];
  removed?: string[];
  /** Those that came because another needed them. */
  auto?: string[];
  /** Those that have the newest version. */
  upgraded?: string[];
  /** When `apt update` ran last. */
  updated?: number;
  /** Live files someone deleted. */
  deleted?: string[];
}

/** Version of the saved format. Saves without one hold just the tree. */
const FORMAT = 3;

const dirItem = (name: string, perms = "drwxr-xr-x", owner = "user"): FileSystemItem => ({
  name,
  type: "directory",
  permissions: perms,
  owner,
  group: owner,
  size: 4096,
  modified: new Date(),
});

const fileItem = (name: string, content: string, owner = "user", permissions = "-rw-r--r--", group = owner): FileSystemItem => ({
  name,
  type: "file",
  content,
  permissions,
  owner,
  group,
  size: contentSize(content),
  modified: new Date(),
});

const linkItem = (name: string, target: string, owner = "user", group = owner): FileSystemItem => ({
  name,
  type: "link",
  target,
  permissions: "lrwxrwxrwx",
  owner,
  group,
  size: contentSize(target),
  modified: new Date(),
});

/** Hard links get numbers above those `inode` works out for the rest. */
const FIRST_SHARED = 1_310_720;

/** Files as one entry of a FileSystemData. */
export const newFile = fileItem;
export const newDirectory = dirItem;
export const newLink = linkItem;

const FIRST_FILES: Record<string, FileSystemItem[]> = {
  "/home/user": [
    dirItem("Documents"),
    dirItem("Downloads"),
    dirItem("projects"),
    fileItem(
      "welcome.txt",
      "Welcome to the Linux Terminal Playground!\nThis is a simulated environment for learning Linux commands.\nTry: ls, cat welcome.txt, help, or open a split with Ctrl+B then %\n"
    ),
    fileItem("notes.md", "# Notes\n- learn pipes\n- learn redirection\n- master tmux\n"),
  ],
  "/home/user/Documents": [fileItem("todo.txt", "buy milk\nwrite code\nread a book\nwrite code\n")],
  "/home/user/Downloads": [],
  "/home/user/projects": [],
};

/** A computer just installed, with a few files to try things on. */
export const createInitialData = (hostname = "linux-playground"): FileSystemData => {
  const now = new Date();
  const own = Object.fromEntries(Object.entries(FIRST_FILES).map(([dir, items]) => [dir, items.map((i) => ({ ...i, modified: now }))]));
  return withSystemFiles({ "/": [], "/home": [dirItem("user", "drwxr-xr-x")], ...own }, hostname);
};

/** Links followed in one path before giving up, as Linux does. */
const MAX_LINKS = 40;

const parentOf = (abs: string): string => abs.substring(0, abs.lastIndexOf("/")) || "/";
const baseName = (abs: string): string => abs.substring(abs.lastIndexOf("/") + 1);

/**
 * Paths may go through links: every method follows the ones on the way, like
 * the system calls it stands for. Those about a name (getItem, put, remove,
 * move, chmod, chown) act on the link itself when the path ends in one; those
 * about what is there (stat, isDir, list, writeFile, touch) follow it.
 */
export class VirtualFileSystem {
  private data: FileSystemData;
  /** Files that are not kept here but show in this file system. */
  live?: LiveFiles;
  readonly state: SystemState;

  constructor(data?: FileSystemData, state: SystemState = {}) {
    this.data = data || createInitialData();
    this.state = state;
  }

  // ---- Paths and links ----

  /** An entry by its real path: no link is followed. */
  protected entry(abs: string): FileSystemItem | null {
    return this.stored(abs) ?? (this.state.deleted?.includes(abs) ? null : this.live?.getItem(abs) ?? null);
  }

  protected storedIn(abs: string): FileSystemItem[] {
    return this.data[abs] ?? [];
  }

  protected stored(abs: string): FileSystemItem | null {
    if (abs === "/") return dirItem("/", "drwxr-xr-x", "root");
    const name = baseName(abs);
    return this.data[parentOf(abs)]?.find((i) => i.name === name) ?? null;
  }

  /**
   * The real path a path leads to, or null when its links go in circles.
   * @param last whether to follow the last part too, if it is a link.
   * @param through called with every directory on the way.
   */
  resolve(abs: string, last = true, through?: (dir: string) => void): string | null {
    const parts = abs.split("/").filter(Boolean);
    let at = "";
    let followed = 0;
    while (parts.length > 0) {
      const part = parts.shift()!;
      if (part === ".") continue;
      if (part === "..") {
        at = parentOf(at || "/").replace(/^\/$/, "");
        continue;
      }
      through?.(at || "/");
      const next = `${at}/${part}`;
      const item = this.entry(next);
      if (item?.type !== "link" || (parts.length === 0 && !last)) {
        at = next;
        continue;
      }
      if (++followed > MAX_LINKS) return null;
      if (item.target!.startsWith("/")) at = "";
      parts.unshift(...item.target!.split("/").filter(Boolean));
    }
    return at || "/";
  }

  /** The path of an entry: only the links on the way to it are followed. */
  protected locate(abs: string): string {
    return this.resolve(abs, false) ?? abs;
  }

  /** The entry a path leads to, through links. */
  stat(abs: string): FileSystemItem | null {
    const real = this.resolve(abs);
    return real === null ? null : this.entry(real);
  }

  isDir(abs: string): boolean {
    return this.stat(abs)?.type === "directory";
  }

  exists(abs: string): boolean {
    return this.getItem(abs) !== null;
  }

  /** The entry with this name: a link is not followed. */
  getItem(abs: string): FileSystemItem | null {
    return this.entry(this.locate(abs));
  }

  list(abs: string): FileSystemItem[] {
    const real = this.resolve(abs);
    if (real === null) return [];
    const stored = this.storedIn(real);
    const live = this.live?.list(real) ?? [];
    if (live.length === 0) return stored;
    const names = new Set(stored.map((i) => i.name));
    const { deleted } = this.state;
    return [...stored, ...live.filter((i) => !names.has(i.name) && !deleted?.includes(`${real === "/" ? "" : real}/${i.name}`))];
  }

  // ---- Changes ----

  /** Change an entry, and the other names of the same file. */
  private update(abs: string, change: Partial<FileSystemItem>): boolean {
    const item = this.entry(abs);
    if (!item || abs === "/") return false;
    if (!this.stored(abs)) {
      // A program someone changes is a file like any other from then on.
      if (this.live?.isFixed(abs)) return false;
      this.add(abs, { ...item, ...change });
      return true;
    }
    const others = item.inode === undefined ? [parentOf(abs)] : Object.keys(this.data);
    for (const dir of others) {
      const same = (i: FileSystemItem) => (item.inode === undefined ? i.name === item.name : i.inode === item.inode);
      if (this.data[dir].some(same)) this.data[dir] = this.data[dir].map((i) => (same(i) ? { ...i, ...change } : i));
    }
    return true;
  }

  private add(abs: string, item: FileSystemItem): void {
    const parent = parentOf(abs);
    const name = baseName(abs);
    this.data[parent] = [...this.data[parent].filter((i) => i.name !== name), { ...item, name }];
    if (item.type === "directory") this.data[abs] ??= [];
  }

  mkdir(path: string, parents = false): boolean {
    const abs = this.locate(path);
    if (abs === "/") return false;
    if (parents) {
      const above = parentOf(abs);
      if (!this.isDir(above)) this.mkdir(above, true);
      return this.isDir(abs) || this.mkdir(abs);
    }
    if (this.entry(abs) || !this.isDir(parentOf(abs))) return false;
    this.add(abs, dirItem(""));
    return true;
  }

  writeFile(path: string, content: string): boolean {
    const abs = this.resolve(path);
    if (abs === null || !(parentOf(abs) in this.data) || abs in this.data || this.isFixed(abs)) return false;
    if (this.entry(abs)) return this.update(abs, { content, size: contentSize(content), modified: new Date() });
    this.add(abs, fileItem("", content));
    return true;
  }

  /** Set an entry exactly as given: content, owner, mode and date. */
  put(path: string, item: FileSystemItem): void {
    const above = parentOf(path);
    if (!this.isDir(above)) this.mkdir(above, true);
    this.add(this.locate(path), item);
  }

  /** Make a symbolic link. What it points to does not have to exist. */
  symlink(target: string, path: string, owner = "user"): boolean {
    const abs = this.locate(path);
    if (this.entry(abs) || !(parentOf(abs) in this.data)) return false;
    this.add(abs, linkItem("", target, owner));
    return true;
  }

  /** Give a file one more name. */
  link(from: string, to: string): boolean {
    const [abs, other] = [this.locate(from), this.locate(to)];
    const item = this.entry(abs);
    if (!item || item.type === "directory" || this.entry(other) || !(parentOf(other) in this.data)) return false;
    const inode = item.inode ?? Math.max(FIRST_SHARED, ...Object.values(this.data).flatMap((items) => items.map((i) => i.inode ?? 0))) + 1;
    this.update(abs, { inode });
    this.add(other, { ...item, inode });
    return true;
  }

  /** How many names a file has. For a directory: itself, its "." and the ".." of those inside. */
  links(path: string): number {
    const abs = this.locate(path);
    const item = this.entry(abs);
    if (item?.type === "directory") return 2 + this.list(abs).filter((i) => i.type === "directory").length;
    return item?.inode === undefined ? 1 : Object.values(this.data).reduce((n, items) => n + items.filter((i) => i.inode === item.inode).length, 0);
  }

  /** The number the system knows a file by. */
  inode(path: string): number {
    const abs = this.locate(path);
    const own = this.entry(abs)?.inode;
    if (own !== undefined) return own;
    let n = 7;
    for (const c of abs) n = (n * 31 + c.charCodeAt(0)) % 1_000_003;
    return abs === "/" ? 2 : 131_072 + n;
  }

  /** Whether it is one of the files the system shows and nobody changes. */
  isFixed(path: string): boolean {
    const abs = this.locate(path);
    return !this.stored(abs) && (this.live?.isFixed(abs) ?? false);
  }

  /** Whether the entry is on something mounted read-only. */
  isReadOnly(_abs: string): boolean {
    return false;
  }

  touch(path: string): boolean {
    const abs = this.resolve(path);
    if (abs === null || !(parentOf(abs) in this.data) || this.isFixed(abs)) return false;
    if (this.entry(abs)) return this.update(abs, { modified: new Date() });
    this.add(abs, fileItem("", ""));
    return true;
  }

  /** Replace the permission string of an entry ("-rwxr-xr-x"). */
  chmod(abs: string, permissions: string): boolean {
    return this.update(this.locate(abs), { permissions });
  }

  chown(abs: string, owner: string, group: string): boolean {
    return this.update(this.locate(abs), { owner, group });
  }

  /** Rename an entry, with everything inside it, replacing what was there. */
  move(source: string, dest: string): boolean {
    const [from, to] = [this.locate(source), this.locate(dest)];
    const item = this.entry(from);
    if (!item || from === "/" || !(parentOf(to) in this.data) || this.isFixed(from)) return false;
    this.remove(to, true);
    if (item.type !== "directory") this.remove(from);
    else this.data[parentOf(from)] = this.data[parentOf(from)].filter((i) => i.name !== item.name);
    this.data[parentOf(to)] = [...this.data[parentOf(to)], { ...item, name: baseName(to) }];
    if (item.type !== "directory") return true;
    for (const key of Object.keys(this.data)) {
      if (key !== from && !key.startsWith(from + "/")) continue;
      this.data[to + key.slice(from.length)] = this.data[key];
      delete this.data[key];
    }
    return true;
  }

  remove(path: string, recursive = false): boolean {
    const abs = this.locate(path);
    const item = this.entry(abs);
    if (!item || abs === "/" || (item.type === "directory" && !recursive) || this.isFixed(abs)) return false;
    if (this.live?.getItem(abs)) this.state.deleted = [...new Set([...(this.state.deleted ?? []), abs])];
    const parent = parentOf(abs);
    this.data[parent] = this.data[parent].filter((i) => i.name !== item.name);
    if (item.type === "directory") {
      for (const key of Object.keys(this.data)) if (key === abs || key.startsWith(`${abs}/`)) delete this.data[key];
    }
    return true;
  }

  // ---- Persistence ----
  /** What `load` takes back. */
  save(): { version: number; data: FileSystemData; state?: SystemState } {
    return { version: FORMAT, data: this.data, ...(Object.keys(this.state).length > 0 && { state: this.state }) };
  }

  serialize(): string {
    return JSON.stringify(this.save());
  }

  static deserialize(json: string): VirtualFileSystem {
    try {
      return VirtualFileSystem.load(JSON.parse(json));
    } catch {
      return new VirtualFileSystem();
    }
  }

  /** @param saved what `save` returned, after a trip through JSON. */
  static load(saved: { version?: number; data?: unknown; state?: SystemState }): VirtualFileSystem {
    const parsed = (saved.version ? saved.data : saved) as FileSystemData;
    Object.values(parsed).forEach((items) =>
      items.forEach((item) => {
        item.modified = new Date(item.modified);
        // Saves from before files kept their last line break: give it back,
        // or the next `>>` would continue the last line.
        if (!saved.version && item.content && !item.content.endsWith("\n")) {
          item.content += "\n";
          item.size = contentSize(item.content);
        }
      })
    );
    // What the system has had since: /usr/bin, /dev, the logs...
    if (parsed["/"] && (saved.version ?? 1) < FORMAT) withSystemFiles(parsed, parsed["/etc"]?.find((i) => i.name === "hostname")?.content?.trim());
    return new VirtualFileSystem(parsed, saved.state);
  }
}
