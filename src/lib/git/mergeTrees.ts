/** Joining two histories file by file: what git's "ort" strategy does. */
import { compareFiles, findRenames } from "./changes";
import { MODE } from "./files";
import { merge3, MergeOptions } from "./merge3";
import { isBinary } from "./patch";
import type { Repo } from "./repo";
import type { FileMap, Staged } from "./stage";
import { writeTree } from "./stage";
import { mergeBases } from "./walk";

export interface TreeMerge {
  /** The files of the result. Those in conflict are as the user will see them. */
  files: FileMap;
  /** The versions of each file in conflict, for the index. */
  conflicts: Map<string, [base?: Staged, ours?: Staged, theirs?: Staged]>;
  /** What git says, in its order. */
  messages: string;
}

export interface TreeMergeOptions {
  labels: { ours: string; theirs: string; base?: string };
  favor?: MergeOptions["favor"];
  style?: MergeOptions["style"];
}

const same = (a?: Staged, b?: Staged) => a?.oid === b?.oid && a?.mode === b?.mode;

export const mergeFiles = (repo: Repo, base: FileMap, ours: FileMap, theirs: FileMap, o: TreeMergeOptions): TreeMerge => {
  const { labels } = o;
  const style = o.style ?? (repo.config.get("merge.conflictstyle") as MergeOptions["style"]) ?? "merge";
  const files: FileMap = new Map();
  const conflicts: TreeMerge["conflicts"] = new Map();
  const said = new Map<string, string>();
  const say = (path: string, text: string) => said.set(path, (said.get(path) ?? "") + text);

  /** One file, from its three versions. Undefined when it is gone. */
  const join = (path: string, b?: Staged, x?: Staged, y?: Staged): Staged | undefined => {
    if (same(x, y)) return x;
    if (same(b, x)) return y;
    if (same(b, y)) return x;
    if (!x || !y) {
      if (!x && !y) return undefined;
      const [kept, left, gone] = x ? [x, labels.ours, labels.theirs] : [y!, labels.theirs, labels.ours];
      if (b && kept.oid === b.oid && kept.mode === b.mode) return undefined;
      say(path, `CONFLICT (modify/delete): ${path} deleted in ${gone} and modified in ${left}.  Version ${left} of ${path} left in tree.\n`);
      conflicts.set(path, [b, x, y]);
      return kept;
    }
    const mode = x.mode === (b?.mode ?? x.mode) ? y.mode : x.mode;
    if (x.oid === y.oid) return { oid: x.oid, mode };
    if (b && b.oid === x.oid) return { oid: y.oid, mode };
    if (b && b.oid === y.oid) return { oid: x.oid, mode };
    const texts = [b, x, y].map((v) => (v ? repo.objects.blob(v.oid) : ""));
    if (texts.some(isBinary) || [x, y].some((v) => v.mode === MODE.link)) {
      if (o.favor === "ours" || o.favor === "theirs") return { oid: (o.favor === "ours" ? x : y).oid, mode };
      say(path, `warning: Cannot merge binary files: ${path} (${labels.ours} vs. ${labels.theirs})\nAuto-merging ${path}\nCONFLICT (content): Merge conflict in ${path}\n`);
      conflicts.set(path, [b, x, y]);
      return { oid: x.oid, mode };
    }
    const joined = merge3(texts[0], texts[1], texts[2], { labels: { ours: labels.ours, base: labels.base, theirs: labels.theirs }, style, favor: o.favor });
    say(path, `Auto-merging ${path}\n`);
    if (joined.conflicts > 0) {
      say(path, `CONFLICT (${b ? "content" : "add/add"}): Merge conflict in ${path}\n`);
      conflicts.set(path, [b, x, y]);
    }
    return { oid: repo.objects.write("blob", joined.text), mode };
  };

  // Files one side moved: the other side's changes follow them.
  const renamesTo = (side: FileMap) => new Map(findRenames(repo, compareFiles(base, side), { skipEmpty: true }).filter((c) => c.status === "R").map((c) => [c.old!.path, c.new!.path]));
  const [mine, others] = [renamesTo(ours), renamesTo(theirs)];
  const done = new Set<string>();
  const put = (path: string, entry: Staged | undefined) => {
    if (entry) files.set(path, { oid: entry.oid, mode: entry.mode });
  };
  for (const old of new Set([...mine.keys(), ...others.keys()])) {
    const [a, b] = [mine.get(old), others.get(old)];
    done.add(old);
    if (a && b && a !== b) {
      const merged = join(a, base.get(old), ours.get(a), theirs.get(b))!;
      said.delete(a);
      say(old, `CONFLICT (rename/rename): ${old} renamed to ${a} in ${labels.ours} and to ${b} in ${labels.theirs}.\n`);
      conflicts.set(old, [base.get(old)]);
      conflicts.set(a, [undefined, { ...merged, mode: ours.get(a)!.mode }]);
      conflicts.set(b, [undefined, undefined, { ...merged, mode: theirs.get(b)!.mode }]);
      put(a, merged);
      put(b, merged);
      done.add(a).add(b);
      continue;
    }
    const now = (a ?? b)!;
    const [x, y] = [a ? ours.get(now) : ours.get(old), b ? theirs.get(now) : theirs.get(old)];
    const added = a && !b ? theirs.get(now) : b && !a ? ours.get(now) : undefined;
    done.add(now);
    if (added && !base.has(now)) {
      // The other side has a file of its own with that name.
      const moved = join(now, base.get(old), x, y);
      put(now, a ? join(now, undefined, moved, added) : join(now, undefined, added, moved));
      continue;
    }
    if (!x || !y) {
      const [renamed, gone, side] = x ? [x, labels.theirs, labels.ours] : [y!, labels.ours, labels.theirs];
      say(now, `CONFLICT (rename/delete): ${old} renamed to ${now} in ${side}, but deleted in ${gone}.\n`);
      if (renamed.oid !== base.get(old)!.oid) say(now, `CONFLICT (modify/delete): ${now} deleted in ${gone} and modified in ${side}.  Version ${side} of ${now} left in tree.\n`);
      conflicts.set(now, [base.get(old), x, y]);
      put(now, renamed);
      continue;
    }
    put(now, join(now, base.get(old), x, y));
  }
  for (const path of new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])) {
    if (!done.has(path)) put(path, join(path, base.get(path), ours.get(path), theirs.get(path)));
  }

  // A file and a directory of the same name: the file steps aside.
  const dirs = new Set([...files.keys()].flatMap((p) => p.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  for (const path of [...files.keys()].filter((p) => dirs.has(p))) {
    const mineIsFile = ours.has(path);
    const label = (mineIsFile ? labels.ours : labels.theirs).replace(/\//g, "_");
    const aside = `${path}~${label}`;
    say(path, `CONFLICT (file/directory): directory in the way of ${path} from ${mineIsFile ? labels.ours : labels.theirs}; moving it to ${aside} instead.\n`);
    const entry = files.get(path)!;
    files.delete(path);
    conflicts.delete(path);
    files.set(aside, entry);
    conflicts.set(aside, [base.get(path), mineIsFile ? entry : undefined, mineIsFile ? undefined : entry]);
  }
  return { files, conflicts, messages: [...said].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, t]) => t).join("") };
};

/** The files two commits come from. When there are several common ancestors, they are merged first. */
export const commonFiles = (repo: Repo, one: string, two: string): { files: FileMap; label: string } => {
  const bases = mergeBases(repo, one, two);
  if (bases.length === 0) return { files: new Map(), label: "empty tree" };
  if (bases.length === 1) return { files: repo.filesOf(bases[0]), label: repo.short(bases[0]) };
  let files = repo.filesOf(bases[0]);
  for (const other of bases.slice(1)) files = mergeFiles(repo, commonFiles(repo, bases[0], other).files, files, repo.filesOf(other), { labels: { ours: "Temporary merge branch 1", theirs: "Temporary merge branch 2" } }).files;
  return { files, label: "merged common ancestors" };
};

export const treeOf = (repo: Repo, files: FileMap): string => writeTree(repo.objects, files);
