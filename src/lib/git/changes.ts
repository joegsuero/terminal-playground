/** What changed between two sets of files, and which of them only moved. */
import { MODE } from "./files";
import type { Pathspec } from "./paths";
import type { Repo } from "./repo";
import type { FileMap, Staged } from "./stage";
import { utf8 } from "./sha1";
import { splitLines } from "./xdiff";

export interface Version extends Staged {
  path: string;
  /** It is in the working tree, and may not be stored as an object. */
  work?: boolean;
}

export interface FileChange {
  status: "A" | "M" | "D" | "R" | "C" | "T" | "U";
  old?: Version;
  new?: Version;
  /** Likeness of a moved or copied file, up to 60000 as git counts it. */
  score?: number;
}

export const MAX_SCORE = 60_000;
export const pathOf = (c: FileChange) => (c.new ?? c.old)!.path;
export const percent = (c: FileChange) => Math.floor(((c.score ?? 0) * 100) / MAX_SCORE);

export const textOf = (repo: Repo, v?: Version): string => {
  if (!v) return "";
  if (v.mode === MODE.commit) return `Subproject commit ${v.oid}\n`;
  const file = v.work ? repo.workEntry(v.path) : null;
  return file ? file.content : repo.objects.find(v.oid)?.body ?? "";
};

const kindOf = (mode: string) => mode.slice(0, 2);

export const compareFiles = (from: FileMap, to: FileMap, options: { spec?: Pathspec; work?: boolean } = {}): FileChange[] => {
  const changes: FileChange[] = [];
  for (const path of [...new Set([...from.keys(), ...to.keys()])].sort()) {
    if (options.spec && !options.spec.matches(path)) continue;
    const [a, b] = [from.get(path), to.get(path)];
    if (a && b && a.oid === b.oid && a.mode === b.mode) continue;
    changes.push({
      status: !a ? "A" : !b ? "D" : kindOf(a.mode) !== kindOf(b.mode) ? "T" : "M",
      old: a && { ...a, path },
      new: b && { ...b, path, work: options.work },
    });
  }
  return changes;
};

/** What the index has and the working tree does not. Files in conflict are left to the caller. */
export const workChanges = (repo: Repo, stage = repo.stage(), spec?: Pathspec): FileChange[] => {
  const tracked = stage.files();
  const work: FileMap = new Map();
  for (const path of tracked.keys()) {
    if (spec && !spec.matches(path)) continue;
    const file = repo.workFile(path);
    if (file) work.set(path, file);
  }
  return compareFiles(tracked, work, { spec, work: true }).map((c): FileChange => (c.old?.intent && c.new ? { status: "A", new: c.new } : c)).filter((c) => !(c.old?.intent && !c.new));
};

// ---- Renames --------------------------------------------------------------------------

export interface RenameOptions {
  copies?: boolean;
  /** Files that did not change may be the source of a copy too (-C -C). */
  unchanged?: FileMap;
  /** The least likeness, up to 60000. */
  minimum?: number;
  /** Merges do not take one empty file for another. */
  skipEmpty?: boolean;
}

const baseOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const EMPTY_BLOB = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

/** Bytes of each piece of a text: a line, or 64 bytes of a long one. */
const piecesOf = (text: string): { size: number; pieces: Map<string, number> } => {
  const pieces = new Map<string, number>();
  // A character for each byte: git counts bytes.
  const bytes = /[^\0-\x7f]/.test(text) ? Array.from(utf8(text), (b) => String.fromCharCode(b)).join("") : text;
  for (const line of splitLines(bytes)) {
    for (let i = 0; i < line.length; i += 64) {
      const piece = line.slice(i, i + 64);
      pieces.set(piece, (pieces.get(piece) ?? 0) + piece.length);
    }
  }
  return { size: bytes.length, pieces };
};

/** Turn deleted and added files that are alike into renames. */
export const findRenames = (repo: Repo, changes: FileChange[], options: RenameOptions = {}): FileChange[] => {
  const { copies = false, minimum = MAX_SCORE / 2, skipEmpty = false } = options;
  const targets = changes.filter((c) => c.status === "A" && !(skipEmpty && c.new!.oid === EMPTY_BLOB));
  interface Source {
    file: Version;
    used: number;
    deleted: boolean;
  }
  const sources: Source[] = changes.filter((c) => c.old && (c.status === "D" || (copies && c.status !== "A" && c.status !== "U"))).map((c) => ({ file: c.old!, used: 0, deleted: c.status === "D" }));
  if (copies && options.unchanged) {
    const known = new Set(changes.map((c) => c.old?.path));
    for (const [path, e] of options.unchanged) if (!known.has(path)) sources.push({ file: { ...e, path }, used: 0, deleted: false });
  }
  if (targets.length === 0 || sources.length === 0) return changes;

  const pairs = new Map<FileChange, { source: Source; score: number }>();
  const pair = (target: FileChange, source: Source, score: number) => {
    source.used++;
    pairs.set(target, { source, score });
  };
  const sameKind = (a: Version, b: Version) => kindOf(a.mode) === kindOf(b.mode);

  for (const t of targets) {
    let best: Source | undefined;
    let bestScore = -1;
    for (const s of sources) {
      if (s.file.oid !== t.new!.oid || !sameKind(s.file, t.new!) || (s.used && !copies)) continue;
      const score = Number(!s.used) + Number(baseOf(s.file.path) === baseOf(t.new!.path));
      if (score > bestScore) [best, bestScore] = [s, score];
    }
    if (best) pair(t, best, MAX_SCORE);
  }

  if (minimum < MAX_SCORE) {
    const known = new Map<Version, ReturnType<typeof piecesOf>>();
    const pieces = (v: Version) => {
      if (!known.has(v)) known.set(v, piecesOf(textOf(repo, v)));
      return known.get(v)!;
    };
    const likeness = (s: Source, t: FileChange): number => {
      if (!sameKind(s.file, t.new!) || kindOf(s.file.mode) !== "10") return 0;
      const [a, b] = [pieces(s.file), pieces(t.new!)];
      const most = Math.max(a.size, b.size);
      if (most * (MAX_SCORE - minimum) < Math.abs(a.size - b.size) * MAX_SCORE || b.size === 0) return 0;
      let copied = 0;
      for (const [piece, n] of a.pieces) copied += Math.min(n, b.pieces.get(piece) ?? 0);
      return Math.floor((copied * MAX_SCORE) / most);
    };
    const open = () => targets.filter((t) => !pairs.has(t));
    if (!copies) {
      // A file that kept its name and changed directory is tried first.
      const only = <T>(list: T[], name: (x: T) => string) => new Map(list.filter((x) => list.filter((y) => name(y) === name(x)).length === 1).map((x) => [name(x), x]));
      const from = only(sources.filter((s) => !s.used), (s) => baseOf(s.file.path));
      for (const [name, t] of only(open(), (c) => baseOf(c.new!.path))) {
        const s = from.get(name);
        const score = s ? likeness(s, t) : 0;
        if (s && score >= minimum + (MAX_SCORE - minimum) / 2) pair(t, s, score);
      }
    }
    const scores = open().flatMap((t) => sources.filter((s) => copies || !s.used).map((s) => ({ s, t, score: likeness(s, t), named: Number(baseOf(s.file.path) === baseOf(t.new!.path)) })));
    scores.sort((a, b) => b.score - a.score || b.named - a.named);
    for (const again of copies ? [false, true] : [false]) {
      for (const { s, t, score } of scores) if (score >= minimum && !pairs.has(t) && (again || !s.used)) pair(t, s, score);
    }
  }

  const moved = new Set<string>();
  const renamed = changes.map((c): FileChange => {
    const found = pairs.get(c);
    if (!found) return c;
    const { source, score } = found;
    // Of several copies of a file that is gone, the last one is the rename.
    const last = --source.used === 0 && source.deleted;
    if (last) moved.add(source.file.path);
    return { status: last ? "R" : "C", old: source.file, new: c.new, score };
  });
  return renamed.filter((c) => !(c.status === "D" && moved.has(c.old!.path)));
};
