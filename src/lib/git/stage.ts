/** The index: what the next commit will hold, and the versions of files in conflict. */
import { MODE } from "./files";
import { ObjectStore, treeBody, TreeEntry } from "./objects";

export interface Staged {
  mode: string;
  oid: string;
  /** `git add -N`: the file is known, its content is not staged. */
  intent?: boolean;
}

/** Files by path, as a tree or the index has them. */
export type FileMap = Map<string, Staged>;

/** Stages of a file: 0 when merged; base, ours and theirs in a conflict. */
type Stages = [Staged?, Staged?, Staged?, Staged?];

export class Stage {
  private paths = new Map<string, Stages>();

  static parse(text: string | null): Stage {
    const stage = new Stage();
    for (const line of (text ?? "").split("\n").slice(1)) {
      if (!line) continue;
      const [head, path] = line.split(/\t(.*)/s);
      const [mode, oid, at] = head.split(" ");
      stage.put(path, { mode, oid, ...(at[1] === "N" && { intent: true }) }, Number(at[0]));
    }
    return stage;
  }

  toString(): string {
    return "DIRC\n" + this.list().map(({ path, stage, mode, oid, intent }) => `${mode} ${oid} ${stage}${intent ? "N" : ""}\t${path}\n`).join("");
  }

  /** Paths in git's order. */
  names(): string[] {
    return [...this.paths.keys()].sort();
  }

  list(): (Staged & { path: string; stage: number })[] {
    return this.names().flatMap((path) => this.paths.get(path)!.flatMap((e, stage) => (e ? [{ ...e, path, stage }] : [])));
  }

  get(path: string, stage = 0): Staged | undefined {
    return this.paths.get(path)?.[stage];
  }

  has(path: string): boolean {
    return this.paths.has(path);
  }

  /** Whether a directory of this name has files in it. */
  hasUnder(dir: string): boolean {
    return [...this.paths.keys()].some((p) => p.startsWith(`${dir}/`));
  }

  private put(path: string, entry: Staged | undefined, stage: number): void {
    const stages: Stages = this.paths.get(path) ?? [];
    stages[stage] = entry;
    this.paths.set(path, stages);
  }

  /** The content for the next commit. It ends a conflict, and takes the place of a directory or a file above it. */
  add(path: string, entry: Staged): void {
    for (const p of [...this.paths.keys()]) if (p.startsWith(`${path}/`) || path.startsWith(`${p}/`)) this.paths.delete(p);
    this.paths.set(path, [entry]);
  }

  conflict(path: string, versions: [base?: Staged, ours?: Staged, theirs?: Staged]): void {
    this.paths.set(path, [undefined, ...versions]);
  }

  remove(path: string): boolean {
    return this.paths.delete(path);
  }

  clear(): void {
    this.paths.clear();
  }

  isConflicted(path: string): boolean {
    const stages = this.paths.get(path);
    return stages !== undefined && !stages[0];
  }

  conflicts(): string[] {
    return this.names().filter((p) => this.isConflicted(p));
  }

  /** The files that are not in conflict. */
  files(): FileMap {
    const map: FileMap = new Map();
    for (const path of this.names()) {
      const entry = this.get(path);
      if (entry) map.set(path, entry);
    }
    return map;
  }

  /** Make it hold exactly these files. */
  fill(files: FileMap): void {
    this.paths = new Map([...files].map(([path, e]) => [path, [e]]));
  }

  writeTree(objects: ObjectStore): string {
    return writeTree(objects, new Map([...this.files()].filter(([, e]) => !e.intent)));
  }
}

/** Store the trees that hold these files, and return the top one. */
export const writeTree = (objects: ObjectStore, files: FileMap): string => {
  const direct: TreeEntry[] = [];
  const below = new Map<string, FileMap>();
  for (const [path, { mode, oid }] of files) {
    const at = path.indexOf("/");
    if (at === -1) direct.push({ mode, oid, name: path });
    else {
      const dir = path.slice(0, at);
      if (!below.has(dir)) below.set(dir, new Map());
      below.get(dir)!.set(path.slice(at + 1), { mode, oid });
    }
  }
  for (const [name, inside] of below) direct.push({ mode: MODE.tree, oid: writeTree(objects, inside), name });
  return objects.write("tree", treeBody(direct));
};

/** Every file in a tree and the trees inside it. */
export const readTree = (objects: ObjectStore, oid: string | null, prefix = "", files: FileMap = new Map()): FileMap => {
  if (oid === null) return files;
  for (const e of objects.tree(oid)) {
    if (e.mode === MODE.tree) readTree(objects, e.oid, `${prefix}${e.name}/`, files);
    else files.set(prefix + e.name, { mode: e.mode, oid: e.oid });
  }
  return files;
};
