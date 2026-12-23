/** Applying one commit on top of another, or undoing it: what cherry-pick, revert and rebase share. */
import { Failed, Fatal } from "@/lib/git/errors";
import type { Commit } from "@/lib/git/objects";
import { subjectOf } from "@/lib/git/pretty";
import type { Repo } from "@/lib/git/repo";
import { conflictNote, joinInto, stagedPaths } from "./merge";
import type { Git } from "./context";

export interface PickOptions {
  /** Undo it instead. */
  revert?: boolean;
  /** Which parent of a merge is the main line, from 1. */
  mainline?: number;
  favor?: "ours" | "theirs";
  /** What to call it in messages: cherry-pick, revert. */
  verb: string;
  /** Changes in the index are welcome: -n adds to them. */
  onIndex?: boolean;
}

export const oneLine = (repo: Repo, c: Commit) => `${repo.short(c.oid)}... ${subjectOf(c.message)}`;

/** Join the changes of a commit with what is here. True when nothing is in conflict. */
export const applyCommit = (git: Git, c: Commit, message: string, o: PickOptions): boolean => {
  const { repo } = git;
  if (!o.onIndex && stagedPaths(repo).length > 0) {
    git.err(`error: your local changes would be overwritten by ${o.verb}.\n`);
    git.hint("commitBeforeMerge", "commit your changes or stash them to proceed.");
    throw new Fatal(`${o.verb} failed`);
  }
  let parent: string | undefined = c.parents[0];
  if (c.parents.length > 1) {
    if (!o.mainline) throw new Failed(`error: commit ${c.oid} is a merge but no -m option was given.\nfatal: ${o.verb} failed\n`, 128);
    parent = c.parents[o.mainline - 1];
    if (!parent) throw new Failed(`error: commit ${c.oid} does not have parent ${o.mainline}\nfatal: ${o.verb} failed\n`, 128);
  } else if (o.mainline && o.mainline > 1) throw new Failed(`error: mainline was specified but commit ${c.oid} is not a merge.\nfatal: ${o.verb} failed\n`, 128);
  const [before, after] = [repo.filesOf(parent ?? null), repo.filesOf(c.oid)];
  const name = `${repo.short(c.oid)} (${subjectOf(c.message)})`;
  const [base, theirs] = o.revert ? [after, before] : [before, after];
  const labels = o.revert ? { ours: "HEAD", base: name, theirs: `parent of ${name}` } : { ours: "HEAD", base: `parent of ${name}`, theirs: name };
  const ours = o.onIndex ? new Map([...repo.stage().files()].map(([p, e]) => [p, { mode: e.mode, oid: e.oid }])) : repo.headFiles();
  let joined;
  try {
    joined = joinInto(git, base, ours, theirs, { labels, favor: o.favor });
  } catch (e) {
    if (e instanceof Failed && !(e instanceof Fatal)) throw new Failed(`${e.text}fatal: ${o.verb} failed\n`, 128);
    throw e;
  }
  git.out(joined.messages);
  if (joined.conflicts.size === 0) {
    repo.setState("MERGE_MSG", message);
    return true;
  }
  repo.setState("MERGE_MSG", message + conflictNote(repo));
  return false;
};

/** Whether what is staged is what the last commit has. */
export const nothingStaged = (repo: Repo): boolean => stagedPaths(repo).length === 0;
