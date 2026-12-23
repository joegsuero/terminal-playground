/** git diff: the working tree, the index and commits, two at a time. */
import { compareFiles, FileChange, pathOf, workChanges } from "@/lib/git/changes";
import { combinedFile } from "@/lib/git/combined";
import { Failed, Fatal } from "@/lib/git/errors";
import { MODE } from "@/lib/git/files";
import { ZERO } from "@/lib/git/objects";
import { Pathspec } from "@/lib/git/paths";
import { rangeOf } from "@/lib/git/ranges";
import type { Repo } from "@/lib/git/repo";
import type { FileMap } from "@/lib/git/stage";
import { readTree } from "@/lib/git/stage";
import { mergeBases } from "@/lib/git/walk";
import type { Git, Sub } from "./context";
import { DIFF_OPTIONS, DiffView, diffView, drawChanges, refine } from "./diffOptions";
import { usageText } from "./options";

/** The tracked files as they are in the working tree now. */
export const trackedNow = (repo: Repo, spec?: Pathspec): FileMap => {
  const files: FileMap = new Map();
  for (const path of repo.stage().names()) {
    if (spec && !spec.matches(path)) continue;
    const file = repo.workFile(path);
    if (file) files.set(path, file);
  }
  return files;
};

/**
 * Files in conflict. A patch shows both sides against what is there now; where
 * that cannot be, git says they are unmerged and compares one side.
 */
const conflictsOf = (repo: Repo, view: DiffView, side: 0 | 1 | 2 | 3, spec?: Pathspec): { text: string; changes: FileChange[] } => {
  const stage = repo.stage();
  let text = "";
  const changes: FileChange[] = [];
  for (const path of stage.conflicts()) {
    if (spec && !spec.matches(path)) continue;
    const work = repo.workFile(path);
    const now = work && { ...work, path, work: true };
    const [ours, theirs] = [stage.get(path, 2), stage.get(path, 3)];
    if (!side && ours && theirs && now && view.kinds.has("patch")) {
      text += combinedFile(repo, path, [ours, theirs].map((s) => ({ ...s, path })), now, view);
      continue;
    }
    changes.push({ status: "U", new: { path, oid: ZERO, mode: "000000" } });
    const one = stage.get(path, side || 2);
    if (one) changes.push(...compareFiles(new Map([[path, one]]), new Map(work && [[path, work]]), { work: true }));
  }
  return { text, changes };
};
const byPath = (a: FileChange, b: FileChange) => (pathOf(a) < pathOf(b) ? -1 : pathOf(a) > pathOf(b) ? 1 : 0);

/** Two files that need not be in a repository. */
const betweenFiles = (git: Git, words: string[]): FileChange[] => {
  const { session } = git;
  const repo = git.repo;
  const [a, b] = words.map((w) => {
    if (w === "/dev/null") return undefined;
    const abs = session.resolvePath(w);
    const file = repo.files.stat(abs);
    if (!file) throw new Failed(`error: Could not access '${w}'\n`);
    return { oid: repo.objects.write("blob", file.content), mode: file.kind === "dir" ? MODE.file : file.mode, path: w.replace(/^\//, "") };
  });
  if (a?.oid === b?.oid && a?.mode === b?.mode) return [];
  return [{ status: a ? (b ? "M" : "D") : "A", old: a, new: b }];
};

export const diff: Sub = {
  name: "diff",
  about: "Show changes between commits, commit and working tree, etc",
  usage: ["git diff [<options>] [<commit>] [--] [<path>...]", "git diff [<options>] --cached [--merge-base] [<commit>] [--] [<path>...]", "git diff [<options>] [--merge-base] <commit> [<commit>...] <commit> [--] [<path>...]", "git diff [<options>] <commit>...<commit> [--] [<path>...]", "git diff [<options>] <blob> <blob>", "git diff [<options>] --no-index [--] <path> <path>"],
  options: [["--cached", "compare what is staged with the last commit"], ["--staged", "same as --cached"], ["--merge-base", "compare with the common ancestor"], ["--no-index", "compare two files that git does not track"], ["-1, --base", "in a conflict, compare with the common ancestor"], ["-2, --ours", "in a conflict, compare with our side"], ["-3, --theirs", "in a conflict, compare with their side"], [], ...DIFF_OPTIONS],
  examples: [["git diff", "what you have not staged yet"], ["git diff --staged", "what the next commit will have"], ["git diff main..topic --stat", "how two branches differ, in short"], ["git diff HEAD~2 -- notes.md", "one file, since two commits ago"], ["git diff --word-diff", "words instead of lines"]],
  loose: true,
  pages: true,
  run(a, git) {
    if (!git.maybeRepo && !a.has("no-index")) throw new Failed(`error: ${a.unknown[0] ? `invalid option: ${a.unknown[0]}` : a.has("staged", "cached") ? `unknown option \`${a.has("staged") ? "staged" : "cached"}'` : "Not a git repository. Use --no-index to compare two paths outside a working tree"}\nusage: git diff --no-index [<options>] <path> <path>\n`, 129);
    if (a.unknown.length > 0) throw new Failed(`error: invalid option: ${a.unknown[0]}\n${usageText(diff.usage, [])}`.replace(/\n\n$/, "\n"), 129);
    const { repo } = git;
    const view = diffView(git, a);
    const cached = a.has("cached", "staged");
    const range = a.has("no-index") ? null : rangeOf(repo, a.rest, a.after, null);
    const spec = range && range.paths.length > 0 ? new Pathspec(repo, range.paths) : undefined;
    const filesAt = (oid: string): FileMap => {
      const tree = repo.objects.peel(oid);
      return readTree(repo.objects, repo.objects.get(tree).type === "commit" ? repo.objects.commit(tree).tree : tree);
    };

    let changes: FileChange[];
    let from: FileMap | undefined;
    let conflicts = "";
    const named = range?.named ?? [];
    if (!range) {
      if (a.words.length !== 2) throw new Failed("usage: git diff --no-index [<options>] <path> <path>\n", 129);
      changes = betweenFiles(git, a.words);
    } else if (named.length === 2 && named.every((n) => repo.objects.get(repo.objects.peel(n.oid)).type === "blob")) {
      const side = ({ word, oid }: (typeof named)[number]) => ({ oid, mode: MODE.file as string, path: word.slice(word.indexOf(":") + 1) });
      changes = named[0].oid === named[1].oid ? [] : [{ status: "M", old: side(named[0]), new: side(named[1]) }];
    } else if (cached) {
      if (named.length > 1) throw new Failed(usageText(diff.usage, []), 129);
      const base = named[0]?.oid ?? repo.head;
      from = base ? filesAt(a.has("merge-base") ? mergeBases(repo, base, repo.head!)[0] : base) : new Map();
      const stage = repo.stage();
      const inConflict = new Set(stage.conflicts());
      changes = compareFiles(from, new Map([...stage.files()].filter(([, e]) => !e.intent)), { spec }).filter((c) => !inConflict.has(pathOf(c)));
      changes.push(...stage.conflicts().filter((p) => !spec || spec.matches(p)).map((path): FileChange => ({ status: "U", new: { path, oid: ZERO, mode: "000000" } })));
    } else if (named.length === 0) {
      const stage = git.work.stage();
      const inConflict = conflictsOf(repo, view, a.has("base") ? 1 : a.has("ours") ? 2 : a.has("theirs") ? 3 : 0, spec);
      changes = [...workChanges(repo, stage, spec), ...inConflict.changes];
      conflicts = inConflict.text;
      from = stage.files();
    } else if (named.length === 1) {
      const base = named[0].oid;
      from = filesAt(a.has("merge-base") ? mergeBases(repo, base, git.work.head!)[0] : base);
      changes = compareFiles(from, trackedNow(git.work, spec), { spec, work: true });
    } else {
      if (named.length > 2) throw new Fatal("this playground compares two commits at a time");
      let [x, y] = [named[0].oid, named[1].oid];
      if (range.sides || a.has("merge-base")) x = mergeBases(repo, repo.objects.commitOf(x)!, repo.objects.commitOf(y)!)[0] ?? x;
      // "^A B" is A..B, whichever is written first.
      if (named[1].hidden && !named[0].hidden) [x, y] = [y, x];
      from = filesAt(x);
      changes = compareFiles(from, filesAt(y), { spec });
    }

    const shown = refine(repo, changes.sort(byPath), view, from);
    if (!a.has("quiet")) git.out(conflicts + drawChanges(repo, shown, view));
    return (a.has("exit-code", "quiet") && shown.length > 0) || (view.kinds.has("check") && drawChanges(repo, shown, { ...view, kinds: new Set(["check"]) })) ? (view.kinds.has("check") ? 2 : 1) : 0;
  },
};
