/**
 * The files git works on, through the session it runs in: so permissions,
 * mounts and owners count as for any other command.
 */
import { modeToNumber, modeToString } from "../mode";
import type { ShellSession } from "../ShellSession";
import type { FileSystemItem } from "../vfs";
import { Failed } from "./errors";
import { hashObject } from "./objects";

/** Modes git records. */
export const MODE = { file: "100644", exec: "100755", link: "120000", tree: "40000", commit: "160000" } as const;

export interface Entry {
  kind: "file" | "dir" | "link";
  mode: string;
  /** Text of a file, or where a link points. */
  content: string;
  item: FileSystemItem;
}

/** Hashes of files that did not change: a changed file is a new object in the virtual file system. */
const hashes = new WeakMap<FileSystemItem, string>();

export const joined = (dir: string, name: string) => (dir === "/" ? `/${name}` : `${dir}/${name}`);
export const parentDir = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/"))) || (path.startsWith("/") ? "/" : "");

export class Files {
  constructor(readonly session: ShellSession) {}

  /** What has this name: git records where a link points, not what is there. */
  stat(abs: string): Entry | null {
    const item = this.session.getEntry(abs);
    if (!item) return null;
    if (item.type === "directory") return { kind: "dir", mode: MODE.tree, content: "", item };
    if (item.type === "link") return { kind: "link", mode: MODE.link, content: item.target!, item };
    return { kind: "file", mode: modeToNumber(item.permissions) & 0o100 ? MODE.exec : MODE.file, content: item.content ?? "", item };
  }

  isDir(abs: string): boolean {
    return this.stat(abs)?.kind === "dir";
  }

  exists(abs: string): boolean {
    return this.session.getEntry(abs) !== null;
  }

  /** The text of a file, or null when there is none to read. */
  read(abs: string): string | null {
    const file = this.session.readForRedirect(abs);
    return "error" in file ? null : file.content;
  }

  /** Names in a directory, in git's order. */
  list(abs: string): string[] {
    return this.session.getDirectory(abs).map((i) => i.name).sort();
  }

  hash(entry: Entry): string {
    const known = hashes.get(entry.item);
    if (known) return known;
    const oid = hashObject("blob", entry.content);
    hashes.set(entry.item, oid);
    return oid;
  }

  mkdir(abs: string): void {
    if (abs && !this.isDir(abs) && !this.session.createDirectory(abs, true)) throw new Failed(`error: unable to create directory ${abs}: ${this.session.problem}\n`, 128);
  }

  write(abs: string, content: string, mode?: string): void {
    this.mkdir(parentDir(abs));
    // With a mode it is a file of the work tree: a link with that name goes away, and is not written through.
    if (mode && (mode === MODE.link || this.stat(abs)?.kind === "link")) this.remove(abs);
    if (!(mode === MODE.link ? this.session.createLink(content, abs) : this.session.createFile(abs, content))) throw new Failed(`error: unable to create file ${abs}: ${this.session.problem}\n`, 128);
    if (mode && mode !== MODE.link) this.setExec(abs, mode === MODE.exec);
  }

  append(abs: string, content: string): void {
    this.write(abs, (this.read(abs) ?? "") + content);
  }

  setExec(abs: string, on: boolean): void {
    const now = modeToNumber(this.session.getFile(abs)?.permissions ?? "-rw-r--r--");
    const next = on ? now | (0o111 & ~this.session.umask) : now & ~0o111;
    if (next !== now) this.session.setPermissions(abs, modeToString(next, "-"));
  }

  /** Remove a file or a whole directory. Says why when it cannot. */
  remove(abs: string): string | null {
    if (!this.exists(abs)) return null;
    return this.session.removeItem(abs, true) ? null : this.session.problem;
  }

  /** Remove a file, and the directories that leaves empty, up to `top`. */
  removeUp(abs: string, top: string): void {
    this.remove(abs);
    for (let dir = parentDir(abs); dir.length > top.length && this.isDir(dir) && this.list(dir).length === 0 && dir !== this.session.cwd; dir = parentDir(dir)) this.remove(dir);
  }
}
