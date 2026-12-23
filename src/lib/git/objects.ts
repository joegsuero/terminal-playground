/**
 * Git's objects: blobs, trees, commits and tags, named by the SHA-1 of the
 * same bytes the real git hashes. They are kept as plain text in
 * .git/objects, one file each, or many together in a pack.
 */
import { Fatal } from "./errors";
import type { Files } from "./files";
import { byteLength, sha1, utf8 } from "./sha1";

export type ObjectType = "blob" | "tree" | "commit" | "tag";
export interface GitObject {
  type: ObjectType;
  /** The content. Trees are lines of "MODE OID NAME", with the NUL-free order of git. */
  body: string;
}

export interface Ident {
  name: string;
  email: string;
  /** Seconds since 1970. */
  time: number;
  /** "+0100" */
  zone: string;
}

export interface Commit {
  oid: string;
  tree: string;
  parents: string[];
  author: Ident;
  committer: Ident;
  message: string;
}

export interface Tag {
  oid: string;
  object: string;
  type: ObjectType;
  tag: string;
  tagger?: Ident;
  message: string;
}

export interface TreeEntry {
  mode: string;
  oid: string;
  name: string;
}

export const ZERO = "0".repeat(40);
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const hexBytes = (hex: string) => Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));

const joinBytes = (parts: Uint8Array[]): Uint8Array => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
};

export const parseTree = (body: string): TreeEntry[] =>
  body.split("\n").filter(Boolean).map((l) => {
    const [mode, oid] = l.split(" ", 2);
    return { mode, oid, name: l.slice(mode.length + oid.length + 2) };
  });

/** The bytes git hashes, without the header. */
const bytesOf = ({ type, body }: GitObject): Uint8Array =>
  type === "tree" ? joinBytes(parseTree(body).flatMap((e) => [utf8(`${e.mode} ${e.name}\0`), hexBytes(e.oid)])) : utf8(body);

export const objectSize = (o: GitObject): number => bytesOf(o).length;

export const hashObject = (type: ObjectType, body: string): string => {
  const bytes = bytesOf({ type, body });
  return sha1(joinBytes([utf8(`${type} ${bytes.length}\0`), bytes]));
};

/** Directories sort as if their name ended in "/". */
const treeKey = (e: TreeEntry) => (e.mode === "40000" ? `${e.name}/` : e.name);
export const treeBody = (entries: TreeEntry[]): string =>
  [...entries].sort((a, b) => (treeKey(a) < treeKey(b) ? -1 : 1)).map((e) => `${e.mode} ${e.oid} ${e.name}\n`).join("");

export const identText = (i: Ident) => `${i.name} <${i.email}> ${i.time} ${i.zone}`;
export const parseIdent = (text: string): Ident => {
  const m = text.match(/^(.*?) ?<(.*?)> (-?\d+) ([-+]\d{4})$/);
  return m ? { name: m[1], email: m[2], time: Number(m[3]), zone: m[4] } : { name: text, email: "", time: 0, zone: "+0000" };
};

/** Header lines up to the blank one, and what follows. */
const headers = (body: string): [Map<string, string[]>, string] => {
  const end = body.indexOf("\n\n");
  const head = new Map<string, string[]>();
  for (const line of body.slice(0, end === -1 ? undefined : end).split("\n")) {
    const at = line.indexOf(" ");
    if (at < 1) continue;
    head.set(line.slice(0, at), [...(head.get(line.slice(0, at)) ?? []), line.slice(at + 1)]);
  }
  return [head, end === -1 ? "" : body.slice(end + 2)];
};

export const commitBody = (c: Omit<Commit, "oid">): string =>
  [`tree ${c.tree}`, ...c.parents.map((p) => `parent ${p}`), `author ${identText(c.author)}`, `committer ${identText(c.committer)}`, "", c.message].join("\n");

const parseCommit = (oid: string, body: string): Commit => {
  const [head, message] = headers(body);
  return { oid, tree: head.get("tree")![0], parents: head.get("parent") ?? [], author: parseIdent(head.get("author")![0]), committer: parseIdent(head.get("committer")![0]), message };
};

export const tagBody = (t: Omit<Tag, "oid">): string => [`object ${t.object}`, `type ${t.type}`, `tag ${t.tag}`, `tagger ${identText(t.tagger!)}`, "", t.message].join("\n");
const parseTag = (oid: string, body: string): Tag => {
  const [head, message] = headers(body);
  const tagger = head.get("tagger")?.[0];
  return { oid, object: head.get("object")![0], type: head.get("type")![0] as ObjectType, tag: head.get("tag")![0], tagger: tagger ? parseIdent(tagger) : undefined, message };
};

/** Where an object is in a pack. */
type PackIndex = Map<string, { type: ObjectType; from: number; length: number }>;
const packIndexes = new Map<string, PackIndex>();
const parsePackIndex = (text: string): PackIndex => {
  let index = packIndexes.get(text);
  if (!index) {
    index = new Map(text.split("\n").filter(Boolean).map((l) => l.split(" ")).map(([oid, type, from, length]) => [oid, { type: type as ObjectType, from: Number(from), length: Number(length) }]));
    if (packIndexes.size > 50) packIndexes.clear();
    packIndexes.set(text, index);
  }
  return index;
};

/** Commits by id: they never change. */
const commits = new Map<string, Commit>();

/** The objects of one repository. */
export class ObjectStore {
  /** @param dir the "objects" directory */
  constructor(
    private files: Files,
    readonly dir: string
  ) {}

  private cut?: Set<string>;
  /** Commits whose parents were left out: what `clone --depth` does. */
  get shallow(): Set<string> {
    return (this.cut ??= new Set((this.files.read(`${this.dir.slice(0, this.dir.lastIndexOf("/"))}/shallow`) ?? "").split("\n").filter(Boolean)));
  }

  private loosePath(oid: string) {
    return `${this.dir}/${oid.slice(0, 2)}/${oid.slice(2)}`;
  }

  /** The packs: name without extension, and what each holds. */
  packs(): { path: string; index: PackIndex }[] {
    return this.files.list(`${this.dir}/pack`).filter((n) => n.endsWith(".idx")).map((n) => ({ path: `${this.dir}/pack/${n.slice(0, -4)}`, index: parsePackIndex(this.files.read(`${this.dir}/pack/${n}`) ?? "") }));
  }

  has(oid: string): boolean {
    return this.files.exists(this.loosePath(oid)) || this.packs().some((p) => p.index.has(oid));
  }

  find(oid: string): GitObject | null {
    if (oid.length !== 40) return null;
    const text = this.files.read(this.loosePath(oid));
    if (text !== null) {
      const end = text.indexOf("\n");
      return { type: text.slice(0, end) as ObjectType, body: text.slice(end + 1) };
    }
    for (const { path, index } of this.packs()) {
      const at = index.get(oid);
      if (at) return { type: at.type, body: (this.files.read(`${path}.pack`) ?? "").slice(at.from, at.from + at.length) };
    }
    return oid === EMPTY_TREE ? { type: "tree", body: "" } : null;
  }

  get(oid: string): GitObject {
    const o = this.find(oid);
    if (!o) throw new Fatal(`bad object ${oid}`);
    return o;
  }

  write(type: ObjectType, body: string): string {
    const oid = hashObject(type, body);
    if (!this.has(oid)) this.files.write(this.loosePath(oid), `${type}\n${body}`);
    return oid;
  }

  /** Many objects in one file: what a clone brings, and what `git gc` leaves. */
  writePack(objects: Map<string, GitObject>): void {
    if (objects.size === 0) return;
    let pack = "PACK\n";
    let index = "";
    for (const [oid, { type, body }] of objects) {
      index += `${oid} ${type} ${pack.length} ${body.length}\n`;
      pack += body;
    }
    const path = `${this.dir}/pack/pack-${sha1(utf8([...objects.keys()].sort().join("")))}`;
    this.files.write(`${path}.pack`, pack);
    this.files.write(`${path}.idx`, index);
  }

  loose(): string[] {
    return this.files.list(this.dir).filter((d) => d.length === 2).flatMap((d) => this.files.list(`${this.dir}/${d}`).map((n) => d + n));
  }

  /** Every object there is. */
  all(): string[] {
    return [...new Set([...this.loose(), ...this.packs().flatMap((p) => [...p.index.keys()])])].sort();
  }

  commit(oid: string): Commit {
    if (this.shallow.has(oid)) return { ...parseCommit(oid, this.get(oid).body), parents: [] };
    const known = commits.get(oid);
    if (known) return known;
    const o = this.get(oid);
    if (o.type !== "commit") throw new Fatal(`bad object ${oid}`);
    const c = parseCommit(oid, o.body);
    if (commits.size > 5000) commits.clear();
    commits.set(oid, c);
    return c;
  }

  tag(oid: string): Tag {
    return parseTag(oid, this.get(oid).body);
  }

  tree(oid: string): TreeEntry[] {
    return parseTree(this.get(oid).body);
  }

  blob(oid: string): string {
    return this.get(oid).body;
  }

  size(oid: string): number {
    const o = this.get(oid);
    return o.type === "tree" ? objectSize(o) : byteLength(o.body);
  }

  /** Follow tags to what they mark. */
  peel(oid: string): string {
    for (let o = this.get(oid); o.type === "tag"; o = this.get(oid)) oid = parseTag(oid, o.body).object;
    return oid;
  }

  /** The commit an id or a tag stands for, or null if it is not one. */
  commitOf(oid: string): string | null {
    const at = this.peel(oid);
    return this.get(at).type === "commit" ? at : null;
  }
}
