/**
 * A file system with parts of another one mounted in it: how a container sees
 * a volume or a folder of the computer it runs on. What is written under a
 * mount goes to the other side, so both see the same files.
 */
import { FileSystemData, FileSystemItem, VirtualFileSystem } from "./vfs";

export interface Mount {
  /** Where it shows. */
  at: string;
  /** What it shows, in `from`. */
  source: string;
  from: VirtualFileSystem;
  readOnly?: boolean;
}

export class MountedFileSystem extends VirtualFileSystem {
  private mounts: Mount[] = [];
  /** Nothing outside the mounts can change (docker run --read-only). */
  readOnly = false;

  constructor(data: FileSystemData) {
    super(data);
  }

  mount(asked: Mount): void {
    const m = { ...asked, at: this.resolve(asked.at) ?? asked.at, source: asked.from.resolve(asked.source) ?? asked.source };
    // Something has to be there for the mount to cover.
    const item = m.from.getItem(m.source);
    if (item?.type === "file") {
      super.mkdir(m.at.slice(0, m.at.lastIndexOf("/")) || "/", true);
      if (!super.getItem(m.at)) super.writeFile(m.at, "");
    } else super.mkdir(m.at, true);
    this.mounts = [...this.mounts.filter((o) => o.at !== m.at), m].sort((a, b) => b.at.length - a.at.length);
  }

  /** Take a mount away, with the empty place that was made for it when there was nothing. */
  unmount(at: string): void {
    this.mounts = this.mounts.filter((m) => m.at !== at);
  }

  private find(abs: string): Mount | undefined {
    return this.mounts.find((m) => abs === m.at || abs.startsWith(`${m.at}/`));
  }

  /**
   * Run something on the side a path belongs to. Links are followed first, from
   * here: one in a mount that points to /etc means the /etc of this side.
   */
  private on<T>(path: string, there: (fs: VirtualFileSystem, path: string) => T, here: () => T, last = false): T {
    const abs = this.resolve(path, last) ?? path;
    const m = this.find(abs);
    return m ? there(m.from, m.source + abs.slice(m.at.length)) : here();
  }

  protected entry(abs: string): FileSystemItem | null {
    const m = this.find(abs);
    if (!m) return super.entry(abs);
    const item = m.from.getItem(m.source + abs.slice(m.at.length));
    return item && m.at === abs ? { ...item, name: abs.slice(abs.lastIndexOf("/") + 1) } : item;
  }

  /** The files of the container itself, without what is mounted. */
  own(): { getItem(abs: string): FileSystemItem | null; list(abs: string): FileSystemItem[]; covers(abs: string): boolean } {
    return {
      getItem: (abs) => super.stored(abs),
      list: (abs) => super.storedIn(abs),
      covers: (abs) => this.mounts.some((m) => m.at === abs),
    };
  }

  isReadOnly(abs: string): boolean {
    const m = this.find(this.resolve(abs) ?? abs);
    return m ? m.readOnly ?? false : this.readOnly;
  }

  list(abs: string): FileSystemItem[] {
    const items = this.on(abs, (fs, p) => fs.list(p), () => super.list(abs), true);
    if (this.mounts.length === 0) return items;
    const base = (this.resolve(abs) ?? abs).replace(/^\/$/, "");
    return items.map((i) => (this.mounts.some((m) => m.at === `${base}/${i.name}`) ? this.entry(`${base}/${i.name}`) ?? i : i));
  }

  mkdir(abs: string, parents = false): boolean {
    return this.on(abs, (fs, p) => fs.mkdir(p, parents), () => super.mkdir(abs, parents));
  }

  writeFile(abs: string, content: string): boolean {
    return this.on(abs, (fs, p) => fs.writeFile(p, content), () => super.writeFile(abs, content), true);
  }

  put(abs: string, item: FileSystemItem): void {
    this.on(abs, (fs, p) => fs.put(p, item), () => super.put(abs, item));
  }

  symlink(target: string, abs: string, owner?: string): boolean {
    return this.on(abs, (fs, p) => fs.symlink(target, p, owner), () => super.symlink(target, abs, owner));
  }

  link(from: string, to: string): boolean {
    const mount = this.find(this.resolve(from, false) ?? from);
    if (mount !== this.find(this.resolve(to, false) ?? to)) return false;
    return this.on(from, (fs, p) => this.on(to, (_, q) => fs.link(p, q), () => false), () => super.link(from, to));
  }

  links(abs: string): number {
    return this.on(abs, (fs, p) => fs.links(p), () => super.links(abs));
  }

  inode(abs: string): number {
    return this.on(abs, (fs, p) => fs.inode(p), () => super.inode(abs));
  }

  touch(abs: string): boolean {
    return this.on(abs, (fs, p) => fs.touch(p), () => super.touch(abs), true);
  }

  chmod(abs: string, permissions: string): boolean {
    return this.on(abs, (fs, p) => fs.chmod(p, permissions), () => super.chmod(abs, permissions));
  }

  chown(abs: string, owner: string, group: string): boolean {
    return this.on(abs, (fs, p) => fs.chown(p, owner, group), () => super.chown(abs, owner, group));
  }

  remove(path: string, recursive = false): boolean {
    const abs = this.locate(path);
    // A mount cannot be removed from the inside, nor the directory it is in.
    if (this.mounts.some((m) => m.at === abs || m.at.startsWith(`${abs}/`))) return false;
    return this.on(abs, (fs, p) => fs.remove(p, recursive), () => super.remove(abs, recursive));
  }

  move(source: string, dest: string): boolean {
    const [from, to] = [this.locate(source), this.locate(dest)];
    const a = this.find(from);
    const b = this.find(to);
    if (this.mounts.some((m) => m.at === from || m.at === to)) return false;
    if (a === b) return this.on(from, (fs, p) => fs.move(p, a!.source + to.slice(a!.at.length)), () => super.move(from, to));
    // From one side to the other: copy, then remove.
    transfer(this, from, this, to);
    return this.remove(from, true);
  }
}

/** Copy a file or a whole directory, with its owner and mode, between file systems. */
export const transfer = (source: VirtualFileSystem, from: string, target: VirtualFileSystem, to: string): void => {
  const item = source.getItem(from);
  if (!item) return;
  if (item.type === "link") return target.put(to, item);
  if (item.type === "file") target.writeFile(to, item.content ?? "");
  else {
    target.mkdir(to);
    for (const child of source.list(from)) transfer(source, `${from === "/" ? "" : from}/${child.name}`, target, `${to === "/" ? "" : to}/${child.name}`);
  }
  if (to === "/") return;
  target.chmod(to, item.permissions);
  target.chown(to, item.owner, item.group);
};
