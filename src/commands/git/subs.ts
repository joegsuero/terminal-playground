/** The list of git's commands: those that run here, and the names of the rest. */
import type { Sub } from "./context";
import { bisect } from "./bisect";
import { branch, forEachRef, showRef, tag } from "./branch";
import { cherryPick, revert } from "./cherryPick";
import { checkout, clean, reset, restore, switchTo } from "./checkout";
import { commit } from "./commit";
import { diff } from "./diff";
import { log, reflog, revList, shortlog, show } from "./log";
import { merge } from "./merge";
import { blame, describe, grep } from "./inspect";
import { catFile, countObjects, hashObject, lsFiles, lsTree, mergeBase, revParse, symbolicRef, updateRef } from "./plumbing";
import { stash } from "./stash";
import { apply, fsck, gc, help, prune, submodule, variable, version, worktree } from "./more";
import { clone, fetch, lsRemote, pull, push, remote } from "./remote";
import { rebase } from "./rebase";
import { config, init } from "./setup";
import { add, checkIgnore, mv, rm, status } from "./work";

const all: Sub[] = [
  { ...add, name: "stage", hidden: true },
  init, config, status, add, rm, mv, checkIgnore, commit, log, show, diff, reflog, shortlog,
  branch, switchTo, checkout, tag, restore, reset, clean, merge, cherryPick, revert, rebase, stash,
  clone, remote, fetch, pull, push, lsRemote,
  blame, describe, grep, bisect,
  apply, worktree, submodule, gc, prune, fsck, help, version, variable,
  catFile, countObjects, forEachRef, hashObject, lsFiles, lsTree, mergeBase, revList, revParse, showRef, symbolicRef, updateRef,
];

export const subs: Record<string, Sub> = Object.fromEntries(all.map((s) => [s.name, s]));

/** Commands of the real git that are not here. A mistake is compared with them too. */
const OTHERS = "am annotate archive bundle bugreport cherry citool column commit-graph commit-tree credential diagnose diff-files diff-index diff-tree difftool fast-export fast-import filter-branch for-each-repo format-patch get-tar-commit-id gui instaweb interpret-trailers mailinfo mailsplit maintenance merge-file merge-tree mergetool mktag mktree multi-pack-index name-rev notes pack-objects prune-packed quiltimport range-diff read-tree repack replace request-pull rerere scalar send-email show-branch show-index sparse-checkout stripspace svn unpack-objects update-index update-server-info verify-commit verify-pack verify-tag web--browse write-tree".split(" ");

export const isGitCommand = (name: string) => OTHERS.includes(name);

/** Commands `git help` lists: part of their name is a very good guess. */
export const COMMON = "add bisect branch clone commit diff fetch grep init log merge mv pull push rebase reset restore rm show status switch tag".split(" ");

/** How far two words are, with git's own prices: swapping is free, leaving out is dear. */
const distance = (from: string, to: string): number => {
  let [before, row]: number[][] = [[], Array.from({ length: to.length + 1 }, (_, j) => j)];
  for (let i = 0; i < from.length; i++) {
    const next = [(i + 1) * 3];
    for (let j = 0; j < to.length; j++) {
      next[j + 1] = row[j] + (from[i] === to[j] ? 0 : 2);
      if (i > 0 && j > 0 && from[i - 1] === to[j] && from[i] === to[j - 1]) next[j + 1] = Math.min(next[j + 1], before[j - 1]);
      next[j + 1] = Math.min(next[j + 1], row[j + 1] + 3, next[j] + 1);
    }
    [before, row] = [row, next];
  }
  return row[to.length];
};

/** The commands a mistyped name may be, as git suggests them. */
export const similar = (typed: string, aliases: string[] = []): string[] => {
  const names = [...new Set([...Object.keys(subs), ...OTHERS, ...aliases])].sort();
  const scored = names.map((name) => ({ name, score: COMMON.includes(name) && name.startsWith(typed) ? 0 : distance(typed, name) + 1 })).sort((a, b) => a.score - b.score);
  const best = scored.find((s) => s.score > 0)?.score ?? 8;
  return best < 7 ? scored.filter((s) => s.score <= best).map((s) => s.name) : [];
};
