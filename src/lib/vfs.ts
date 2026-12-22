/**
 * Framework-agnostic virtual file system.
 *
 * Stores the directory tree as a map of absolute directory path -> entries,
 * exactly like a real shell would resolve inodes. All methods operate on
 * already-resolved absolute paths; path normalization (cwd, ~, .., .) is the
 * caller's responsibility (see ShellSession.resolvePath).
 */

import { contentSize } from "./archive";

export interface FileSystemItem {
  name: string;
  type: "file" | "directory";
  content?: string;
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

/** Who can log in, and which groups they are in. */
const accounts = (): FileSystemItem[] => [
  fileItem("passwd", "root:x:0:0:root:/root:/bin/bash\ndaemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin\nwww-data:x:33:33:www-data:/var/www:/usr/sbin/nologin\nuser:x:1000:1000:Playground user:/home/user:/bin/bash\n", "root"),
  fileItem("group", "root:x:0:\ndaemon:x:1:\nsudo:x:27:user\nwww-data:x:33:\nuser:x:1000:\n", "root"),
  fileItem("shadow", "root:*:20000:0:99999:7:::\nuser:*:20000:0:99999:7:::\n", "root", "-rw-r-----"),
];

/** Files as one entry of a FileSystemData. */
export const newFile = fileItem;
export const newDirectory = dirItem;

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

export class VirtualFileSystem {
  private data: FileSystemData;

  constructor(data?: FileSystemData) {
    this.data = data || createInitialData();
  }

  /** Parent directory of an absolute path. */
  private parentOf(abs: string): string {
    return abs.substring(0, abs.lastIndexOf("/")) || "/";
  }

  private baseName(abs: string): string {
    return abs.substring(abs.lastIndexOf("/") + 1);
  }

  isDir(abs: string): boolean {
    return abs in this.data;
  }

  exists(abs: string): boolean {
    return this.isDir(abs) || this.getItem(abs) !== null;
  }

  getItem(abs: string): FileSystemItem | null {
    if (abs === "/") return dirItem("/", "drwxr-xr-x", "root");
    const parent = this.parentOf(abs);
    const name = this.baseName(abs);
    return (this.data[parent] || []).find((i) => i.name === name) || null;
  }

  list(abs: string): FileSystemItem[] {
    return this.data[abs] || [];
  }

  mkdir(abs: string, parents = false): boolean {
    if (abs === "/") return false;

    if (parents) {
      const segments = abs.split("/").filter(Boolean);
      let built = "";
      for (const seg of segments) {
        const parent = built || "/";
        built = built === "" ? "/" + seg : built + "/" + seg;
        if (!(built in this.data)) {
          if (!(this.data[parent] || []).some((i) => i.name === seg)) {
            this.data[parent] = [...(this.data[parent] || []), dirItem(seg)];
          }
          this.data[built] = this.data[built] || [];
        }
      }
      return true;
    }

    const parent = this.parentOf(abs);
    const name = this.baseName(abs);
    if (this.exists(abs)) return false;
    if (!(parent in this.data)) return false;
    this.data[parent] = [...(this.data[parent] || []), dirItem(name)];
    this.data[abs] = [];
    return true;
  }

  writeFile(abs: string, content: string): boolean {
    const parent = this.parentOf(abs);
    const name = this.baseName(abs);
    if (!(parent in this.data)) return false;
    if (this.isDir(abs)) return false;

    const items = this.data[parent] || [];
    const idx = items.findIndex((i) => i.name === name);
    if (idx >= 0) {
      this.data[parent] = items.map((i, k) =>
        k === idx ? { ...i, content, size: contentSize(content), modified: new Date() } : i
      );
    } else {
      this.data[parent] = [...items, fileItem(name, content)];
    }
    return true;
  }

  /** Set an entry exactly as given: content, owner, mode and date. */
  put(abs: string, item: FileSystemItem): void {
    const parent = this.parentOf(abs);
    const name = this.baseName(abs);
    if (!(parent in this.data)) this.mkdir(parent, true);
    this.data[parent] = [...this.data[parent].filter((i) => i.name !== name), { ...item, name }];
    if (item.type === "directory") this.data[abs] ??= [];
  }

  /** Whether the entry is on something mounted read-only. */
  isReadOnly(_abs: string): boolean {
    return false;
  }

  touch(abs: string): boolean {
    const parent = this.parentOf(abs);
    const name = this.baseName(abs);
    if (!(parent in this.data)) return false;
    const items = this.data[parent] || [];
    if (items.some((i) => i.name === name)) {
      this.data[parent] = items.map((i) =>
        i.name === name ? { ...i, modified: new Date() } : i
      );
    } else {
      this.data[parent] = [...items, fileItem(name, "")];
    }
    return true;
  }

  /** Replace the permission string of an entry ("-rwxr-xr-x"). */
  chmod(abs: string, permissions: string): boolean {
    const parent = this.parentOf(abs);
    const name = this.baseName(abs);
    if (!this.getItem(abs) || abs === "/") return false;
    this.data[parent] = this.data[parent].map((i) => (i.name === name ? { ...i, permissions } : i));
    return true;
  }

  chown(abs: string, owner: string, group: string): boolean {
    const parent = this.parentOf(abs);
    const name = this.baseName(abs);
    if (!this.getItem(abs) || abs === "/") return false;
    this.data[parent] = this.data[parent].map((i) => (i.name === name ? { ...i, owner, group } : i));
    return true;
  }

  /** Rename an entry, with everything inside it, replacing what was there. */
  move(from: string, to: string): boolean {
    const item = this.getItem(from);
    if (!item || from === "/" || !(this.parentOf(to) in this.data)) return false;
    this.remove(to, true);
    this.data[this.parentOf(from)] = this.data[this.parentOf(from)].filter((i) => i.name !== item.name);
    this.data[this.parentOf(to)] = [...this.data[this.parentOf(to)], { ...item, name: this.baseName(to) }];
    for (const key of Object.keys(this.data)) {
      if (key !== from && !key.startsWith(from + "/")) continue;
      this.data[to + key.slice(from.length)] = this.data[key];
      delete this.data[key];
    }
    return true;
  }

  remove(abs: string, recursive = false): boolean {
    const parent = this.parentOf(abs);
    const name = this.baseName(abs);
    if (!(parent in this.data)) return false;
    const item = (this.data[parent] || []).find((i) => i.name === name);
    if (!item) return false;
    if (item.type === "directory" && !recursive) return false;

    this.data[parent] = (this.data[parent] || []).filter((i) => i.name !== name);
    if (item.type === "directory") {
      const prefix = abs + "/";
      Object.keys(this.data).forEach((key) => {
        if (key === abs || key.startsWith(prefix)) delete this.data[key];
      });
    }
    return true;
  }

  copy(absSrc: string, absDest: string, recursive = false): boolean {
    const srcItem = this.getItem(absSrc);
    if (!srcItem) return false;

    // Copying into an existing directory keeps the source basename.
    let dest = absDest;
    if (this.isDir(dest)) {
      dest = (dest === "/" ? "" : dest) + "/" + srcItem.name;
    }
    const destParent = this.parentOf(dest);
    const destName = this.baseName(dest);
    if (!(destParent in this.data)) return false;

    if (srcItem.type === "file") {
      const items = this.data[destParent] || [];
      const copy: FileSystemItem = { ...srcItem, name: destName, modified: new Date() };
      const idx = items.findIndex((i) => i.name === destName);
      this.data[destParent] =
        idx >= 0 ? items.map((i, k) => (k === idx ? copy : i)) : [...items, copy];
      return true;
    }

    if (!recursive) return false;

    const walk = (from: string, to: string) => {
      const toParent = this.parentOf(to);
      const toName = this.baseName(to);
      const fromMeta = this.getItem(from);
      this.data[toParent] = [
        ...(this.data[toParent] || []).filter((i) => i.name !== toName),
        { ...(fromMeta || dirItem(toName)), name: toName },
      ];
      this.data[to] = [];
      for (const child of this.data[from] || []) {
        if (child.type === "directory") walk(from + "/" + child.name, to + "/" + child.name);
        else this.data[to] = [...this.data[to], { ...child }];
      }
    };
    walk(absSrc, dest);
    return true;
  }

  /** Recursively sum the byte size of a path (files + nested files). */
  diskUsage(abs: string): number {
    const item = this.getItem(abs);
    if (!item) return 0;
    if (item.type === "file") return item.content?.length || 0;
    let total = 4096;
    for (const child of this.list(abs)) {
      total +=
        child.type === "directory"
          ? this.diskUsage(abs + "/" + child.name)
          : child.content?.length || 0;
    }
    return total;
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
