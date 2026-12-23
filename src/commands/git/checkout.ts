/** Going from one commit to another, and getting files back: switch, checkout, restore, reset and clean. */
import { createBranch, localBranch, onlyRemoteBranch } from "@/lib/git/branches";
import { compareFiles, pathOf, workChanges } from "@/lib/git/changes";
import { Failed, Fatal, quotePath } from "@/lib/git/errors";
import { fromPrefix, Ignore, inRepo, Pathspec, untracked } from "@/lib/git/paths";
import { subjectOf } from "@/lib/git/pretty";
import type { Repo } from "@/lib/git/repo";
import { ambiguous, branchNamed, tryCommit, tryRevision } from "@/lib/git/revision";
import { mergeFiles } from "@/lib/git/mergeTrees";
import { rebaseState, trackingText } from "@/lib/git/status";
import type { FileMap } from "@/lib/git/stage";
import { readTree } from "@/lib/git/stage";
import { walkFrom } from "@/lib/git/walk";
import { moveTo, removeWork, writeWork } from "@/lib/git/worktree";
import type { Running } from "@/lib/process";
import { COMMIT_STATES } from "./commit";
import type { Git, Sub } from "./context";
import { trackedNow } from "./diff";
import type { Args, Row } from "./options";
import { pick, stagePicked } from "./pick";

const nowAt = (repo: Repo, oid: string) => `HEAD is now at ${repo.short(oid)} ${subjectOf(repo.objects.commit(oid).message)}\n`;

const ADVICE = (name: string) => `Note: switching to '${name}'.

You are in 'detached HEAD' state. You can look around, make experimental
changes and commit them, and you can discard any commits you make in this
state without impacting any branches by switching back to a branch.

If you want to create a new branch to retain commits you create, you may
do so (now or later) by using -c with the switch command. Example:

  git switch -c <new-branch-name>

Or undo this operation with:

  git switch -

Turn off this advice by setting config variable advice.detachedHead to false

`;

/** What is lost sight of when HEAD leaves a commit that no branch has. */
const leaving = (git: Git, old: string, next: string | null): string => {
  const { repo } = git;
  const kept = walkFrom(repo, [...repo.refs.list().map(([, oid]) => repo.objects.commitOf(oid)).filter((o): o is string => o !== null), ...(next ? [next] : [])]);
  const lost = [...walkFrom(repo, [old])].filter((o) => !kept.has(o));
  if (lost.length === 0) return `Previous HEAD position was ${repo.short(old)} ${subjectOf(repo.objects.commit(old).message)}\n`;
  const n = lost.length;
  const rows = lost.slice(0, n === 5 ? 5 : 4).map((o) => `  ${repo.short(o)} ${subjectOf(repo.objects.commit(o).message)}\n`).join("");
  const more = n > 5 ? ` ... and ${n - 4} more.\n` : "";
  return `Warning: you are leaving ${n} commit${n === 1 ? "" : "s"} behind, not connected to\nany of your branches:\n\n${rows}${more}\nIf you want to keep ${n === 1 ? "it" : "them"} by creating a new branch, this may be a good time\nto do so with:\n\n git branch <new-branch-name> ${repo.short(old)}\n\n`;
};

/** Files that keep changes of the user's: "M\tnotes.md". */
const kept = (repo: Repo): string => {
  const now = repo.head ? repo.headFiles() : new Map();
  return compareFiles(now, trackedNow(repo)).map((c) => `${c.status}\t${quotePath((c.new ?? c.old)!.path)}\n`).join("");
};

interface Target {
  /** The word the user typed. */
  word: string;
  oid: string | null;
  branch: string | null;
}

export interface GoOptions {
  force?: boolean;
  merge?: boolean;
  quiet?: boolean;
  /** Said once HEAD is there. */
  arrived?: string;
  /** Do not explain what a detached HEAD is. */
  calm?: boolean;
  /** Local changes are not listed. */
  silent?: boolean;
}

/** Move HEAD, the index and the working tree to a branch or a commit. */
const go = (git: Git, to: Target, o: GoOptions): void => {
  const { repo } = git;
  const old = repo.head;
  const from = repo.branch ?? old ?? "";
  const wasDetached = repo.branch === null;
  if (to.oid && to.oid !== old) {
    if (o.merge) mergeLocal(repo, to);
    else moveTo(repo, repo.headFiles(), repo.filesOf(to.oid), { force: o.force, action: "checkout" });
  } else if (o.force && to.oid) moveTo(repo, repo.headFiles(), repo.filesOf(to.oid), { force: true, action: "checkout" });
  const message = `checkout: moving from ${from} to ${to.word}`;
  // Branches come first: where HEAD was is not lost if one of them has it.
  const goodbye = wasDetached && old && (to.oid !== old || to.branch !== null) && to.oid !== old ? leaving(git, old, to.oid) : "";
  if (to.branch !== null) repo.refs.setHead({ ref: `refs/heads/${to.branch}` }, message);
  else repo.refs.setHead({ oid: to.oid! }, message);
  repo.clearState(...COMMIT_STATES);
  if (o.quiet) return;
  if (!o.force && !o.silent) git.out(kept(repo));
  if (goodbye) git.err(goodbye);
  if (to.branch === null) {
    if (!wasDetached && !o.calm && git.config.bool("advice.detachedhead", true)) git.err(ADVICE(to.word));
    git.err(nowAt(repo, to.oid!));
    return;
  }
  git.err(o.arrived ?? (from === to.branch && !wasDetached ? `Already on '${to.branch}'\n` : `Switched to branch '${to.branch}'\n`));
};

/** checkout -m: the user's changes are merged with the files of the other branch. */
const mergeLocal = (repo: Repo, to: Target): void => {
  const mine = trackedNow(repo);
  for (const path of mine.keys()) repo.storeFile(path);
  const next = repo.filesOf(to.oid);
  const merged = mergeFiles(repo, repo.headFiles(), next, mine, { labels: { ours: to.word, theirs: "local" } });
  moveTo(repo, repo.headFiles(), merged.files, { force: true, action: "checkout" });
  const stage = repo.stage();
  stage.fill(next);
  for (const [path, versions] of merged.conflicts) stage.conflict(path, versions);
  repo.saveStage(stage);
};

/** A merge, a rebase... that has to end before going anywhere else. */
const busy = (repo: Repo): string | null => {
  if (rebaseState(repo)) return "rebasing";
  if (repo.state("MERGE_HEAD") !== null) return "merging";
  if (repo.state("CHERRY_PICK_HEAD") !== null) return "cherry-picking";
  if (repo.state("REVERT_HEAD") !== null) return "reverting";
  return repo.state("BISECT_LOG") !== null ? "bisecting" : null;
};
const QUIT: Record<string, string> = { merging: "merge", "cherry-picking": "cherry-pick", reverting: "revert", rebasing: "rebase", bisecting: "bisect reset" };

const conflicted = (git: Git): void => {
  const paths = git.repo.stage().conflicts();
  if (paths.length === 0) return;
  git.out(paths.map((p) => `${p}: needs merge\n`).join(""));
  throw new Failed("error: you need to resolve your current index first\n");
};

/** Make a branch and go to it: switch -c and checkout -b. */
const goNew = (git: Git, a: Args, name: string, start: string | undefined, o: GoOptions & { reset: boolean; track?: boolean; verb: "switch" | "checkout" }): void => {
  const { repo } = git;
  if (!repo.head && start === undefined) {
    repo.refs.setSymbolic("HEAD", `refs/heads/${name}`);
    if (!o.quiet) git.err(`Switched to a new branch '${name}'\n`);
    return;
  }
  const word = start === undefined ? "HEAD" : branchNamed(repo, start);
  const existed = repo.refs.get(`refs/heads/${name}`) !== null;
  const oid = tryCommit(repo, word);
  if (!oid) throw new Fatal(o.verb === "switch" ? `invalid reference: ${word}` : `'${word}' is not a commit and a branch '${name}' cannot be created from it`);
  if (existed && !o.reset) throw new Fatal(`a branch named '${name}' already exists`);
  const onIt = repo.branch === name;
  if (oid !== repo.head || o.force) moveTo(repo, repo.headFiles(), repo.filesOf(oid), { force: o.force, action: "checkout" });
  const from = repo.branch ?? repo.head!;
  const { said } = createBranch(repo, name, word, { force: o.reset, track: o.track });
  if (!o.quiet) git.out(said);
  repo.refs.setHead({ ref: `refs/heads/${name}` }, `checkout: moving from ${from} to ${name}`);
  if (o.quiet) return;
  if (start !== undefined || oid !== repo.head) git.out(kept(repo));
  git.err(existed ? (onIt ? `Reset branch '${name}'\n` : `Switched to and reset branch '${name}'\n`) : `Switched to a new branch '${name}'\n`);
};

/** A branch with no history of its own yet. */
const goOrphan = (git: Git, name: string, start: string | undefined, empty: boolean, quiet: boolean): void => {
  const { repo } = git;
  if (repo.refs.get(`refs/heads/${name}`)) throw new Fatal(`a branch named '${name}' already exists`);
  if (start !== undefined || empty) {
    const files = start === undefined ? new Map() : repo.filesOf(tryCommit(repo, start));
    moveTo(repo, repo.headFiles(), files, { action: "checkout" });
  }
  repo.refs.setSymbolic("HEAD", `refs/heads/${name}`);
  if (!quiet) git.err(`Switched to a new branch '${name}'\n`);
};

const NEW: Row[] = [["--[no-]conflict <style>", "conflict style (merge, diff3, or zdiff3)"], ["-q, --[no-]quiet", "suppress progress reporting"], ["-t, --[no-]track[=(direct|inherit)]", "set branch tracking configuration"], ["-f, --[no-]force", "force checkout (throw away local modifications)"], ["--[no-]orphan <new-branch>", "new unborn branch"], ["-m, --[no-]merge", "perform a 3-way merge with the new branch"], ["-d, --[no-]detach", "detach HEAD at named commit"], ["--[no-]guess", "second guess 'git switch <no-such-branch>'"]];

const styleOf = (a: Args): string | undefined => {
  const style = a.text("conflict");
  if (style !== undefined && !/^(merge|z?diff3)$/.test(style)) throw new Fatal(`unknown conflict style '${style}'`);
  return style;
};
const trackOf = (a: Args) => (a.no("track") ? false : a.has("track") || undefined);

/** Go where a word says. Null when it is not a commit nor a branch. */
const goNamed = (git: Git, a: Args, word: string, o: GoOptions & { detach?: boolean; branchOnly?: boolean; guess?: boolean }): boolean => {
  const { repo } = git;
  const branch = o.detach ? null : localBranch(repo, word);
  if (branch) {
    go(git, { word: branch, oid: repo.refs.get(`refs/heads/${branch}`), branch }, o);
    if (!o.quiet) git.out(trackingText(repo, branch));
    return true;
  }
  if (!o.detach && o.guess !== false && tryRevision(repo, word) === null) {
    const remote = onlyRemoteBranch(repo, word);
    if (remote) {
      goNew(git, a, word, remote.slice(13), { ...o, reset: false, track: true, verb: "switch" });
      return true;
    }
  }
  const named = branchNamed(repo, word);
  const oid = tryCommit(repo, named);
  if (!oid) return false;
  if (o.branchOnly && !o.detach) {
    const kind = repo.refs.get(`refs/tags/${word}`) ? "tag " : repo.refs.get(`refs/remotes/${word}`) ? "remote branch " : "commit ";
    const own = /^(HEAD|@)$/.test(word) && repo.branch;
    git.err(`fatal: a branch is expected, got ${own ? `'refs/heads/${own}'` : `${kind}'${word}'`}\n`);
    git.hint("suggestDetachingHead", "If you want to detach HEAD at the commit, try again with the --detach option.");
    throw new Failed("", 128);
  }
  // "-" back to a commit: its id is what the log keeps.
  go(git, { word: named, oid, branch: null }, { ...o, calm: o.detach });
  return true;
};

/** Tell the post-checkout hook where HEAD was and where it is. */
const withHook = (run: Sub["run"]): Sub["run"] =>
  function* (a, git, words) {
    const before = git.repo.head ?? "0".repeat(40);
    const result = run(a, git, words);
    const code = ((typeof result === "object" ? yield* result : result) as number | undefined) ?? 0;
    const byBranch = !(a.after?.length || (git.repo.head === before && a.has("patch")));
    if (code === 0) yield* git.hook("post-checkout", [before, git.repo.head ?? "0".repeat(40), byBranch ? "1" : "0"]);
    return code;
  };

export const switchTo: Sub = {
  name: "switch",
  about: "Switch branches",
  usage: ["git switch [<options>] [<branch>]"],
  options: [["-c, --[no-]create <branch>", "create and switch to a new branch"], ["-C, --[no-]force-create <branch>", "create/reset and switch to a branch"], ["--[no-]discard-changes", "throw away local modifications"], ...NEW],
  details: "Changes you have not committed come with you, unless the other branch has a different version of those files. Then git stops: commit or stash them first.",
  examples: [["git switch topic", "go to a branch"], ["git switch -c topic", "make one here and go to it"], ["git switch -", "back to the branch before"], ["git switch --detach v1.0", "look at an old commit"]],
  run: withHook((a, git) => {
    const repo = git.toChange;
    const force = a.has("force", "discard-changes");
    const o = { force, merge: a.has("merge"), quiet: a.has("quiet") };
    const doing = busy(repo);
    if (doing) throw new Fatal(`cannot switch branch while ${doing}\nConsider "git ${QUIT[doing]}${doing === "bisecting" ? "" : " --quit"}" or "git worktree add".`);
    if (a.words.length > 1) throw new Fatal(a.has("create", "force-create") ? `only one reference expected, ${a.words.length} given.` : "only one reference expected");
    if (!force) conflicted(git);
    const name = a.text("create") ?? a.text("force-create");
    if (name !== undefined) return goNew(git, a, name, a.words[0], { ...o, reset: a.has("force-create"), track: trackOf(a), verb: "switch" });
    if (a.text("orphan") !== undefined) return goOrphan(git, a.text("orphan")!, undefined, true, o.quiet);
    const [word] = a.words;
    if (word === undefined) {
      if (a.has("detach") && repo.head) return void goNamed(git, a, "HEAD", { ...o, detach: true });
      throw new Fatal("missing branch or commit argument");
    }
    if (a.has("track") && !localBranch(repo, word)) return goNew(git, a, word.replace(/^(refs\/)?remotes\//, "").replace(/^[^/]*\//, ""), word, { ...o, reset: false, track: true, verb: "switch" });
    if (word !== "-" && repo.head === null && !tryCommit(repo, word) && !onlyRemoteBranch(repo, word)) throw new Fatal(`invalid reference: ${word}`);
    if (!goNamed(git, a, word, { ...o, detach: a.has("detach"), branchOnly: true, guess: !a.no("guess") })) throw new Fatal(`invalid reference: ${branchNamed(repo, word)}`);
  }),
};

const noSuchPath = (word: string) => `error: pathspec '${word}' did not match any file(s) known to git\n`;

/** Put files back as the index or a commit has them. Returns how many were written. */
const takeFiles = (git: Git, words: string[], from: FileMap | null, o: { index: boolean; work: boolean; overlay: boolean; side?: 2 | 3; merge?: boolean; style?: string; ignoreUnmerged?: boolean }): number => {
  const { repo } = git;
  const stage = repo.stage();
  const spec = new Pathspec(repo, words);
  const source = from ?? stage.files();
  const known = new Set([...source.keys(), ...(from && o.overlay ? [] : stage.names())]);
  const lost = spec.unmatched(from && o.overlay ? source.keys() : known);
  if (lost.length > 0) throw new Failed(lost.map(noSuchPath).join(""));
  let count = 0;
  const unmerged: string[] = [];
  for (const path of [...known].sort()) {
    if (!spec.matches(path)) continue;
    if (!from && stage.isConflicted(path)) {
      if (o.merge) {
        const [b, x, y] = [1, 2, 3].map((n) => stage.get(path, n));
        const joined = mergeFiles(repo, new Map(b && [[path, b]]), new Map(x && [[path, x]]), new Map(y && [[path, y]]), { labels: { ours: "ours", base: "base", theirs: "theirs" }, style: o.style as "diff3" | undefined });
        const entry = joined.files.get(path);
        if (entry) writeWork(repo, path, entry);
        count++;
      } else if (o.side) {
        const version = stage.get(path, o.side);
        if (!version) throw new Failed(`error: path '${path}' does not have ${o.side === 2 ? "our" : "their"} version\n`);
        writeWork(repo, path, version);
        count++;
      } else if (!o.ignoreUnmerged) unmerged.push(path);
      continue;
    }
    const entry = source.get(path);
    if (o.work) {
      const now = repo.workFile(path);
      if (!entry) removeWork(repo, path);
      else if (now?.oid !== entry.oid || now.mode !== entry.mode) {
        writeWork(repo, path, entry);
        count++;
      } else if (from && (stage.get(path)?.oid !== entry.oid)) count++;
    }
    if (o.index) {
      if (entry) stage.add(path, entry);
      else stage.remove(path);
    }
  }
  if (unmerged.length > 0) throw new Failed(unmerged.map((p) => `error: path '${p}' is unmerged\n`).join(""));
  if (o.index) repo.saveStage(stage);
  return count;
};

const treeNamed = (repo: Repo, word: string): { files: FileMap; tree: string } => {
  const oid = tryRevision(repo, `${word}^{tree}`);
  if (!oid) throw new Fatal(`could not resolve ${word}`);
  return { files: readTree(repo.objects, oid), tree: oid };
};

export const checkout: Sub = {
  name: "checkout",
  about: "Switch branches or restore working tree files",
  usage: ["git checkout [<options>] <branch>", "git checkout [<options>] [<branch>] -- <file>..."],
  options: [["-b <branch>", "create and checkout a new branch"], ["-B <branch>", "create/reset and checkout a branch"], ...NEW, ["-2, --ours", "checkout our version for unmerged files"], ["-3, --theirs", "checkout their version for unmerged files"], ["-p, --[no-]patch", "select hunks interactively"], ["--[no-]overlay", "use overlay mode (default)"]],
  details: "The older command that does two things: switch branches and bring files back. git switch and git restore do one each.",
  examples: [["git checkout topic", "go to a branch"], ["git checkout -b topic", "make one and go to it"], ["git checkout -- notes.md", "throw away the changes to a file"], ["git checkout v1.0", "look at an old commit"]],
  run: withHook(function* (a, git): Running<number | void> {
    const repo = git.toChange;
    const o = { force: a.has("force"), merge: a.has("merge"), quiet: a.has("quiet") };
    const name = a.text("b") ?? a.text("B");
    if (name !== undefined) {
      if (a.words.length > 1) throw new Fatal("Cannot update paths and switch to branch '" + name + "' at the same time.");
      if (!o.force) conflicted(git);
      return goNew(git, a, name, a.words[0], { ...o, reset: a.has("B"), track: trackOf(a), verb: "checkout" });
    }
    if (a.text("orphan") !== undefined) return goOrphan(git, a.text("orphan")!, a.words[0], false, o.quiet);

    // The first word is a commit or a path; "--" settles it.
    const [word, ...others] = a.rest;
    const isPath = (w: string) => {
      try {
        const path = inRepo(repo, w);
        return repo.stage().has(path) || repo.stage().hasUnder(path) || path === "" || repo.files.exists(repo.abs(path));
      } catch {
        return false;
      }
    };
    const rev = word !== undefined && tryRevision(repo, branchNamed(repo, word)) !== null;
    let source: string | null = null;
    let paths: string[] | null = a.after;
    if (a.after && word !== undefined) {
      if (!rev) throw new Fatal(`invalid reference: ${word}`);
      source = word;
    } else if (!a.after && word !== undefined) {
      if (rev && others.length > 0) [source, paths] = [word, others];
      else if (!rev && !(onlyRemoteBranch(repo, word) && others.length === 0 && !isPath(word))) paths = a.rest;
      else if (rev && others.length === 0 && isPath(word) && !localBranch(repo, word) && !/^HEAD$/.test(word)) throw new Fatal(`ambiguous argument '${word}': both revision and filename\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'`);
    }
    if (a.has("patch")) {
      const spec = new Pathspec(repo, paths ?? []);
      const from = source ?? (rev && !paths ? word : null);
      return yield* discard(git, from ? repo.filesOf(tryCommit(repo, from)) : null, spec);
    }
    if (paths && paths.length > 0) {
      const side = a.has("ours") ? 2 : a.has("theirs") ? 3 : undefined;
      const from = source ? treeNamed(repo, branchNamed(repo, source)) : null;
      const style = styleOf(a);
      if (o.merge || style !== undefined) {
        const again = takeFiles(git, paths, null, { index: false, work: true, overlay: true, merge: true, style });
        if (!o.quiet) git.err(`Recreated ${again} merge conflict${again === 1 ? "" : "s"}\n`);
        return;
      }
      const n = takeFiles(git, paths, from?.files ?? null, { index: from !== null, work: true, overlay: true, side, ignoreUnmerged: o.force });
      // With "--" it was clear what was wanted, and git says nothing.
      if (!o.quiet && !a.after) git.err(`Updated ${n} path${n === 1 ? "" : "s"} from ${from ? repo.short(from.tree) : "the index"}\n`);
      return;
    }
    if (!o.force) conflicted(git);
    if (word === undefined) {
      if (a.has("detach") && repo.head) return void goNamed(git, a, "HEAD", { ...o, detach: true, calm: true });
      if (o.force && repo.head) moveTo(repo, repo.headFiles(), repo.headFiles(), { force: true, action: "checkout" });
      else if (repo.head) git.out(kept(repo));
      if (repo.branch) git.out(trackingText(repo, repo.branch));
      return;
    }
    if (a.has("track") && !localBranch(repo, word)) return goNew(git, a, word.replace(/^(refs\/)?remotes\//, "").replace(/^[^/]*\//, ""), word, { ...o, reset: false, track: true, verb: "checkout" });
    if (!goNamed(git, a, word, { ...o, detach: a.has("detach"), calm: a.has("detach"), guess: !a.no("guess") })) throw new Failed(noSuchPath(word));
  }),
};

/** restore -p and checkout -p: throw away the hunks the user picks. */
function* discard(git: Git, from: FileMap | null, spec: Pathspec): Running<void> {
  const { repo } = git;
  const changes = from ? compareFiles(from, trackedNow(repo, spec), { spec, work: true }) : workChanges(repo, repo.stage(), spec);
  if (changes.length === 0) {
    git.err("No changes.\n");
    return;
  }
  for (const c of changes) if (c.new) repo.storeFile(c.new.path);
  // What is not picked stays: it is what the old file gets.
  for (const { change, text, mode, gone } of yield* pick(git, changes, "discard")) {
    const path = pathOf(change);
    if (gone) removeWork(repo, path);
    else writeWork(repo, path, { mode, oid: "" }, text);
  }
}

export const restore: Sub = {
  name: "restore",
  about: "Restore working tree files",
  usage: ["git restore [<options>] [--source=<branch>] <file>..."],
  options: [["-s, --[no-]source <tree-ish>", "which tree-ish to checkout from"], ["-S, --[no-]staged", "restore the index"], ["-W, --[no-]worktree", "restore the working tree (default)"], ["--[no-]ignore-unmerged", "ignore unmerged entries"], ["--[no-]overlay", "use overlay mode"], ["-q, --[no-]quiet", "suppress progress reporting"], ["-m, --[no-]merge", "perform a 3-way merge with the new branch"], ["--[no-]conflict <style>", "conflict style (merge, diff3, or zdiff3)"], ["-2, --ours", "checkout our version for unmerged files"], ["-3, --theirs", "checkout their version for unmerged files"], ["-p, --[no-]patch", "select hunks interactively"]],
  details: "Without --staged it throws away the changes in your files, and git keeps no copy of them.",
  examples: [["git restore notes.md", "throw away the changes you have not staged"], ["git restore --staged notes.md", "undo git add; the file does not change"], ["git restore --source=HEAD~2 notes.md", "as it was two commits ago"]],
  *run(a, git): Running<number | void> {
    const repo = git.toChange;
    const index = a.has("staged");
    const work = a.has("worktree") || !index;
    if (a.words.length === 0 && !a.has("patch")) throw new Fatal("you must specify path(s) to restore");
    if (a.has("ours", "theirs") && index) throw new Fatal("'--ours' or '--theirs' cannot be used with --staged");
    const name = a.text("source") ?? (index ? "HEAD" : undefined);
    const from = name === undefined ? null : name === "HEAD" && !repo.head ? new Map() : treeNamed(repo, name).files;
    if (a.has("patch")) {
      const spec = new Pathspec(repo, a.words);
      if (index) return yield* unstage(git, from!, spec);
      return yield* discard(git, from, spec);
    }
    takeFiles(git, a.words, from, { index, work, overlay: a.has("overlay"), side: a.has("ours") ? 2 : a.has("theirs") ? 3 : undefined, merge: a.has("merge") || a.has("conflict"), style: styleOf(a), ignoreUnmerged: a.has("ignore-unmerged") });
  },
};

/** reset -p and restore --staged -p: take hunks out of the index. */
function* unstage(git: Git, from: FileMap, spec: Pathspec): Running<void> {
  const { repo } = git;
  const changes = compareFiles(from, repo.stage().files(), { spec });
  if (changes.length === 0) {
    git.err("No changes.\n");
    return;
  }
  stagePicked(git, yield* pick(git, changes, "reset"));
}

export const reset: Sub = {
  name: "reset",
  about: "Reset current HEAD to the specified state",
  usage: ["git reset [--mixed | --soft | --hard | --merge | --keep] [-q] [<commit>]", "git reset [-q] [<tree-ish>] [--] <pathspec>...", "git reset --patch [<tree-ish>] [--] [<pathspec>...]"],
  options: [["-q, --[no-]quiet", "be quiet, only report errors"], ["--[no-]refresh", "skip refreshing the index after reset"], ["--mixed", "reset HEAD and index"], ["--soft", "reset only HEAD"], ["--hard", "reset HEAD, index and working tree"], ["--merge", "reset HEAD, index and working tree"], ["--keep", "reset HEAD but keep local changes"], ["-p, --[no-]patch", "select hunks interactively"], ["-N, --[no-]intent-to-add", "record only the fact that removed paths will be added later"]],
  details: "It moves the branch you are on. --soft leaves the changes staged, --mixed (the usual one) leaves them in your files, and --hard throws them away. The commits left behind are still in git reflog.",
  examples: [["git reset notes.md", "undo git add"], ["git reset --soft HEAD~1", "undo the last commit, keep its changes staged"], ["git reset --hard", "back to the last commit: what was not committed is lost"], ["git reset --hard HEAD@{1}", "undo a reset"]],
  *run(a, git): Running<number | void> {
    const { repo } = git;
    const mode = a.latest("mixed", "soft", "hard", "merge", "keep") ?? "mixed";
    let rev = "HEAD";
    let paths = a.words;
    if (a.rest.length > 0) {
      const oid = tryRevision(repo, branchNamed(repo, a.rest[0]));
      const path = () => {
        const p = inRepo(repo, a.rest[0]);
        return repo.workTree !== null && (repo.stage().has(p) || repo.files.exists(repo.abs(p)));
      };
      if (oid) [rev, paths] = [branchNamed(repo, a.rest[0]), [...a.rest.slice(1), ...(a.after ?? [])]];
      else if (a.after || !path()) throw a.after ? new Fatal(`ambiguous argument '${a.rest[0]}': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'`) : ambiguous(a.rest[0]);
    }
    const oid = rev === "HEAD" && !repo.head ? null : tryRevision(repo, rev);
    if (!oid && rev !== "HEAD") throw new Fatal(`Failed to resolve '${rev}' as a valid revision.`);
    const byPath = paths.length > 0 || a.after !== null;
    if (a.has("patch")) {
      const from = oid ? readTree(repo.objects, tryRevision(repo, `${rev}^{tree}`)) : new Map();
      return yield* unstage(git, from, new Pathspec(repo, paths));
    }
    const said = a.latest("mixed", "soft", "hard", "merge", "keep");
    if (byPath) {
      if (said === "mixed") git.err("warning: --mixed with paths is deprecated; use 'git reset -- <paths>' instead.\n");
      else if (said) throw new Fatal(`Cannot do ${said} reset with paths.`);
    }
    const files = (): FileMap => (oid ? readTree(repo.objects, tryRevision(repo, `${rev}^{tree}`)) : new Map());
    const unstagedNow = (): string => {
      const changes = workChanges(repo, repo.stage());
      return changes.length === 0 ? "" : `Unstaged changes after reset:\n${changes.map((c) => `${c.status}\t${quotePath((c.new ?? c.old)!.path)}\n`).join("")}`;
    };
    if (byPath) {
      const spec = new Pathspec(repo, paths);
      const stage = repo.stage();
      const from = files();
      for (const path of new Set([...from.keys(), ...stage.names()])) {
        if (!spec.matches(path)) continue;
        const entry = from.get(path);
        if (entry) stage.add(path, entry);
        else stage.remove(path);
      }
      repo.saveStage(stage);
      if (!a.has("quiet")) git.out(unstagedNow());
      return;
    }
    const commit = oid && repo.objects.commitOf(oid);
    if (oid && !commit) throw new Fatal(`Could not parse object '${rev}'.`);
    if (mode === "soft" && repo.stage().conflicts().length > 0) throw new Fatal("Cannot do a soft reset in the middle of a merge.");
    if (mode !== "soft" && mode !== "mixed") {
      const to = files();
      if (mode === "hard") moveTo(repo, repo.headFiles(), to, { force: true, action: "reset" });
      else resetKeeping(repo, to, mode as "merge" | "keep", rev);
    } else if (mode === "mixed") {
      const stage = repo.stage();
      const before = stage.files();
      const to = files();
      stage.fill(to);
      if (a.has("intent-to-add")) for (const path of before.keys()) if (!to.has(path)) stage.add(path, { mode: before.get(path)!.mode, oid: "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391", intent: true });
      repo.saveStage(stage);
    }
    if (commit) {
      if (repo.head) repo.setState("ORIG_HEAD", `${repo.head}\n`);
      repo.refs.update("HEAD", commit, `reset: moving to ${rev}`);
      if (mode === "hard" && !a.has("quiet")) git.out(nowAt(repo, commit));
    }
    if (mode === "mixed" && !a.has("quiet") && repo.workTree) git.out(unstagedNow());
    if (mode !== "soft") repo.clearState(...COMMIT_STATES);
  },
};

/** --keep and --merge: go to other files, but not over changes that are not committed. */
const resetKeeping = (repo: Repo, to: FileMap, mode: "merge" | "keep", rev: string): void => {
  const stage = repo.stage();
  const head = repo.headFiles();
  const refuse = (path: string) => new Failed(`error: Entry '${path}' not uptodate. Cannot merge.\nfatal: Could not reset index file to revision '${rev}'.\n`, 128);
  const next: [string, boolean][] = [];
  for (const path of new Set([...stage.names(), ...to.keys()])) {
    const [index, now, old, goal] = [stage.get(path), repo.workFile(path), head.get(path), to.get(path)];
    const edited = index !== undefined && now !== null && now.oid !== index.oid;
    const base = mode === "merge" ? index : old;
    if (base?.oid === goal?.oid && base?.mode === goal?.mode) continue;
    if (edited || (mode === "keep" && now && now.oid !== old?.oid)) throw refuse(path);
    next.push([path, goal !== undefined]);
  }
  for (const [path, stays] of next) {
    if (stays) writeWork(repo, path, to.get(path)!);
    else removeWork(repo, path);
  }
  stage.fill(to);
  repo.saveStage(stage);
};

export const clean: Sub = {
  name: "clean",
  about: "Remove untracked files from the working tree",
  usage: ["git clean [-d] [-f] [-n] [-q] [-e <pattern>] [-x | -X] [--] [<pathspec>...]"],
  options: [["-q, --[no-]quiet", "do not print names of files removed"], ["-n, --[no-]dry-run", "dry run"], ["-f, --[no-]force", "force"], ["-d", "remove whole directories"], ["-e, --[no-]exclude <pattern>", "add <pattern> to ignore rules"], ["-x", "remove ignored files, too"], ["-X", "remove only ignored files"]],
  details: "The files it removes were never in git, so there is no way to get them back. Look first with -n.",
  examples: [["git clean -n", "what it would remove"], ["git clean -fd", "remove untracked files and directories"], ["git clean -fX", "only what .gitignore hides, like builds"]],
  run(a, git) {
    const repo = git.toChange;
    if (!a.has("force", "dry-run") && repo.config.bool("clean.requireforce", true)) throw new Fatal(`clean.requireForce ${repo.config.get("clean.requireforce") ? "set" : "defaults"} to true and neither -i, -n, nor -f given; refusing to clean`);
    if (a.has("x") && a.has("X")) throw new Fatal("options '-x' and '-X' cannot be used together");
    const spec = a.words.length > 0 ? new Pathspec(repo, a.words) : undefined;
    const ignore = new Ignore(repo, a.all("exclude"));
    const found = untracked(repo, repo.stage(), { spec, ignored: true, ignore });
    const extra = new Ignore(repo, a.all("exclude"), true);
    const prefix = repo.prefix;
    const chosen = a.has("X") ? found.ignored : a.has("x") ? [...found.files, ...found.ignored.filter((p) => !extra.has(p.replace(/\/$/, ""), p.endsWith("/")))] : found.files;
    // Ignored files inside a directory keep it, unless they go too.
    const whole = a.has("x") || a.has("X") ? chosen : chosen.flatMap((p) => (p.endsWith("/") ? freeInside(repo, p, ignore) : [p]));
    for (const path of [...new Set(whole)].sort()) {
      if (prefix && !path.startsWith(prefix)) continue;
      const isDir = path.endsWith("/");
      if (isDir && !a.has("d") && !(spec && spec.matches(path.slice(0, -1)))) continue;
      if (isDir && repo.files.exists(`${repo.abs(path.slice(0, -1))}/.git`)) {
        if (!a.has("quiet")) git.out(`${a.has("dry-run") ? "Would skip" : "Skipping"} repository ${path}\n`);
        continue;
      }
      const name = quotePath(fromPrefix(path, prefix));
      if (a.has("dry-run")) {
        git.out(`Would remove ${name}\n`);
        continue;
      }
      if (!a.has("quiet")) git.out(`Removing ${name}\n`);
      const wrong = repo.files.remove(repo.abs(path.replace(/\/$/, "")));
      if (wrong) git.err(`warning: failed to remove ${name}: ${wrong}\n`);
    }
  },
};

/** What can go of an untracked directory: all of it, or what is not ignored inside. */
const freeInside = (repo: Repo, dir: string, ignore: Ignore): string[] => {
  if (keptInside(repo, dir, ignore).length === 0) return [dir];
  return repo.files.list(repo.abs(dir.slice(0, -1))).flatMap((name) => {
    const path = dir + name;
    const isDir = repo.files.isDir(repo.abs(path));
    if (ignore.has(path, isDir)) return [];
    return isDir ? freeInside(repo, `${path}/`, ignore) : [path];
  });
};

const keptInside = (repo: Repo, dir: string, ignore: Ignore): string[] => untracked(repo, repo.stage(), { spec: new Pathspec(repo, [`:/${dir}`]), each: true, ignored: true, ignore }).ignored;
