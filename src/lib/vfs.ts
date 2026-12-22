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

export interface FileSystemItem {
  name: string;
  type: "file" | "directory" | "link";
  content?: string;
  /** Where a symbolic link points, as it was written. */
  target?: string;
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

/** Version of the saved format. Saves without one hold just the tree. */
const FORMAT = 2;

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

/** Who can log in, and which groups they are in. */
const accounts = (): FileSystemItem[] => [
  fileItem("passwd", "root:x:0:0:root:/root:/bin/bash\ndaemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin\nwww-data:x:33:33:www-data:/var/www:/usr/sbin/nologin\nuser:x:1000:1000:Playground user:/home/user:/bin/bash\n", "root"),
  fileItem("group", "root:x:0:\ndaemon:x:1:\nsudo:x:27:user\nwww-data:x:33:\nuser:x:1000:\n", "root"),
  fileItem("shadow", "root:*:20000:0:99999:7:::\nuser:*:20000:0:99999:7:::\n", "root", "-rw-r-----"),
];

/** Files as one entry of a FileSystemData. */
export const newFile = fileItem;
export const newDirectory = dirItem;
export const newLink = linkItem;

export const createInitialData = (): FileSystemData => ({
  "/": [
    dirItem("home", "drwxr-xr-x", "root"),
    dirItem("etc", "drwxr-xr-x", "root"),
    dirItem("var", "drwxr-xr-x", "root"),
    dirItem("usr", "drwxr-xr-x", "root"),
    dirItem("bin", "drwxr-xr-x", "root"),
    dirItem("tmp", "drwxrwxrwt", "root"),
    dirItem("root", "drwx------", "root"),
  ],
  "/home": [dirItem("user")],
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
  "/home/user/Documents": [
    fileItem("todo.txt", "buy milk\nwrite code\nread a book\nwrite code\n"),
  ],
  "/home/user/Downloads": [],
  "/home/user/projects": [],
  "/tmp": [],
  "/etc": [
    fileItem("hostname", "linux-playground\n", "root"),
    fileItem("os-release", 'NAME="Playground Linux"\nVERSION="1.0"\n', "root"),
    ...accounts(),
  ],
  "/root": [],
  "/var": [dirItem("log", "drwxr-xr-x", "root")],
  "/var/log": [
    fileItem("auth.log", "sshd[812]: Server listening on 0.0.0.0 port 22.\nsshd[901]: Failed password for root from 203.0.113.9 port 50412\nsshd[901]: Failed password for root from 203.0.113.9 port 50412\nsshd[934]: Accepted publickey for user from 192.0.2.10 port 40022\n", "root", "-rw-r-----"),
  ],
  "/usr": [],
  "/bin": [],
});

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

  constructor(data?: FileSystemData) {
    this.data = data || createInitialData();
  }

  // ---- Paths and links ----

  /** An entry by its real path: no link is followed. */
  protected entry(abs: string): FileSystemItem | null {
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
    return this.data[this.resolve(abs) ?? ""] || [];
  }

  // ---- Changes ----

  /** Change an entry, and the other names of the same file. */
  private update(abs: string, change: Partial<FileSystemItem>): boolean {
    const item = this.entry(abs);
    if (!item || abs === "/") return false;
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
    if (abs === null || !(parentOf(abs) in this.data) || abs in this.data) return false;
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

  /** Whether the entry is on something mounted read-only. */
  isReadOnly(_abs: string): boolean {
    return false;
  }

  touch(path: string): boolean {
    const abs = this.resolve(path);
    if (abs === null || !(parentOf(abs) in this.data)) return false;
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
    if (!item || from === "/" || !(parentOf(to) in this.data)) return false;
    this.remove(to, true);
    this.data[parentOf(from)] = this.data[parentOf(from)].filter((i) => i.name !== item.name);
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
    if (!item || abs === "/" || (item.type === "directory" && !recursive)) return false;
    const parent = parentOf(abs);
    this.data[parent] = this.data[parent].filter((i) => i.name !== item.name);
    if (item.type === "directory") {
      for (const key of Object.keys(this.data)) if (key === abs || key.startsWith(`${abs}/`)) delete this.data[key];
    }
    return true;
  }

  // ---- Persistence ----
  /** What `load` takes back. */
  save(): { version: number; data: FileSystemData } {
    return { version: FORMAT, data: this.data };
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
  static load(saved: { version?: number; data?: unknown }): VirtualFileSystem {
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
    // Those saves have no user list either.
    if (!saved.version && parsed["/etc"]) {
      const has = new Set(parsed["/etc"].map((i) => i.name));
      parsed["/etc"].push(...accounts().filter((i) => !has.has(i.name)));
    }
    return new VirtualFileSystem(parsed);
  }
}
