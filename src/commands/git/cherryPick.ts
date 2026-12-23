/** cherry-pick and revert: one commit or several, stopping at conflicts and going on after them. */
import { Failed, Fatal } from "@/lib/git/errors";
import { cleanMessage, withTrailer } from "@/lib/git/message";
import type { Commit, Ident } from "@/lib/git/objects";
import { treeOf } from "@/lib/git/mergeTrees";
import { subjectOf } from "@/lib/git/pretty";
import { rangeOf } from "@/lib/git/ranges";
import type { Repo } from "@/lib/git/repo";
import { revision } from "@/lib/git/revision";
import { longStatus, statusOf } from "@/lib/git/status";
import { walk } from "@/lib/git/walk";
import type { Running } from "@/lib/process";
import { commit, COMMIT_STATES, commitNews, makeCommit, unmergedStop } from "./commit";
import type { Git, Sub } from "./context";
import { undoJoin } from "./merge";
import type { Args, Row } from "./options";
import { parseArgs, usageText } from "./options";
import { applyCommit, nothingStaged, oneLine } from "./pickCommit";

type Verb = "cherry-pick" | "revert";
const HEAD_FILE = { "cherry-pick": "CHERRY_PICK_HEAD", revert: "REVERT_HEAD" } as const;

interface Plan {
  noCommit: boolean;
  record: boolean;
  edit: boolean;
  signoff: boolean;
  allowEmpty: boolean;
  keepEmpty: boolean;
  ff: boolean;
  mainline?: number;
  favor?: "ours" | "theirs";
}

const planOf = (git: Git, a: Args, verb: Verb): Plan => ({
  noCommit: a.has("no-commit"),
  record: a.has("x"),
  edit: a.has("edit") || (verb === "revert" && !a.no("edit") && git.live),
  signoff: a.has("signoff"),
  allowEmpty: a.has("allow-empty", "keep-redundant-commits"),
  keepEmpty: a.has("keep-redundant-commits"),
  ff: a.has("ff"),
  mainline: a.number("mainline"),
  favor: a.all("strategy-option").filter((x) => /^(ours|theirs)$/.test(x)).pop() as Plan["favor"],
});

const messageFor = (repo: Repo, c: Commit, verb: Verb, plan: Plan): string => {
  let text = c.message;
  if (verb === "revert") {
    const subject = subjectOf(c.message);
    const again = subject.match(/^Revert "(.*)"$/) && !subject.startsWith('Revert "Revert "');
    text = `${again ? `Reapply ${subject.slice(7)}` : `Revert "${subject}"`}\n\nThis reverts commit ${c.oid}${c.parents.length > 1 ? `, reversing\nchanges made to ${c.parents[(plan.mainline ?? 1) - 1]}` : ""}.\n`;
  } else if (plan.record) text = withTrailer(text, `(cherry picked from commit ${c.oid})`);
  if (plan.signoff) text = withTrailer(text, `Signed-off-by: ${repo.who("committer").name} <${repo.who("committer").email}>`);
  return text;
};

const stopHints = (verb: Verb) => `After resolving the conflicts, mark them with\n"git add/rm <pathspec>", then run\n"git ${verb} --continue".\nYou can instead skip this commit with "git ${verb} --skip".\nTo abort and get back to the state before "git ${verb}",\nrun "git ${verb} --abort".`;

const EMPTY = "The previous cherry-pick is now empty, possibly due to conflict resolution.\nIf you wish to commit it anyway, use:\n\n    git commit --allow-empty\n\nOtherwise, please use 'git cherry-pick --skip'\n";

/** Commit what was applied, as its author wrote it. */
function* finish(git: Git, message: string, author: Ident | undefined, verb: Verb, edit: boolean): Running<void> {
  const { repo } = git;
  if (edit) {
    yield* commit.run(parseArgs(["--edit"], { usage: commit.usage, options: commit.options! }), git, []) as Running<number>;
    return;
  }
  if (!(yield* git.hook("prepare-commit-msg", [".git/MERGE_MSG", "message"]))) throw new Failed("", 1);
  const text = cleanMessage(message, "whitespace");
  const oid = makeCommit(repo, { tree: treeOf(repo, repo.stage().files()), parents: [repo.head!], message: text, author });
  repo.refs.update("HEAD", oid, `${verb}: ${text.split("\n")[0]}`);
  repo.clearState(...COMMIT_STATES);
  yield* git.hook("post-commit");
  git.out(commitNews(git, oid, { date: true }));
}

const saveTodo = (repo: Repo, verb: Verb, list: Commit[]): void => {
  if (list.length === 0) repo.clearState("sequencer");
  else repo.setState("sequencer/todo", list.map((c) => `${verb === "revert" ? "revert" : "pick"} ${repo.short(c.oid)} ${subjectOf(c.message)}\n`).join(""));
};

function* pickAll(git: Git, list: Commit[], verb: Verb, plan: Plan): Running<number> {
  const { repo } = git;
  const many = list.length > 1 || (repo.state("sequencer/todo") !== null && !plan.noCommit);
  for (const [i, c] of list.entries()) {
    if (many) saveTodo(repo, verb, list.slice(i));
    if (plan.ff && verb === "cherry-pick" && c.parents[0] === repo.head && !plan.noCommit) {
      undoJoin(repo, c.oid);
      repo.refs.update("HEAD", c.oid, "cherry-pick: fast-forward");
      continue;
    }
    const message = messageFor(repo, c, verb, plan);
    const clean = applyCommit(git, c, message, { revert: verb === "revert", mainline: plan.mainline, favor: plan.favor, verb, onIndex: plan.noCommit });
    if (!clean) {
      if (!plan.noCommit) repo.setState(HEAD_FILE[verb], `${c.oid}\n`);
      git.err(`error: could not ${verb === "revert" ? "revert" : "apply"} ${oneLine(repo, c)}\n`);
      git.hint("mergeConflict", plan.noCommit ? "after resolving the conflicts, mark the corrected paths\nwith 'git add <paths>' or 'git rm <paths>'" : stopHints(verb));
      return 1;
    }
    if (plan.noCommit) {
      if (verb === "revert") repo.setState("REVERT_HEAD", `${c.oid}\n`);
      continue;
    }
    const wasEmpty = c.parents.length > 0 && repo.objects.commit(c.parents[0]).tree === c.tree;
    if (nothingStaged(repo) && !(wasEmpty ? plan.allowEmpty : plan.keepEmpty)) {
      // Only a pick is left half done here.
      if (verb === "cherry-pick") repo.setState(HEAD_FILE[verb], `${c.oid}\n`);
      git.out(longStatus(repo, statusOf(repo), { paint: git.paint, prefix: repo.prefix }));
      if (verb === "cherry-pick") git.err(EMPTY);
      return 1;
    }
    if (verb === "cherry-pick") repo.setState(HEAD_FILE[verb], `${c.oid}\n`);
    yield* finish(git, message, verb === "cherry-pick" ? c.author : undefined, verb, plan.edit);
  }
  if (many) saveTodo(repo, verb, []);
  return 0;
}

/** --continue, --skip, --abort, --quit. */
function* goOn(git: Git, how: string, verb: Verb, plan: Plan): Running<number> {
  const { repo } = git;
  const current = repo.state(HEAD_FILE[verb])?.trim();
  const todo = (repo.state("sequencer/todo") ?? "").split("\n").filter(Boolean).map((l) => repo.objects.commit(revision(repo, l.split(" ")[1])));
  if (how === "quit") {
    repo.clearState("sequencer", HEAD_FILE[verb]);
    return 0;
  }
  if (!current && todo.length === 0) throw new Failed(how === "skip" ? `error: no ${verb} in progress\nfatal: ${verb} failed\n` : `error: no cherry-pick or revert in progress\nfatal: ${verb} failed\n`, 128);
  if (how === "abort") {
    const start = repo.state("sequencer/head")?.trim() || repo.head!;
    undoJoin(repo, start);
    repo.setState("ORIG_HEAD", `${repo.head}\n`);
    repo.refs.update("HEAD", start, `reset: moving to ${start}`);
    repo.clearState("sequencer", ...COMMIT_STATES);
    return 0;
  }
  if (how === "skip") {
    undoJoin(repo);
    repo.clearState(...COMMIT_STATES);
  } else if (current) {
    if (repo.stage().conflicts().length > 0) throw unmergedStop(git, "Committing");
    const words = ["--cleanup=strip", plan.edit || git.live ? "--edit" : "--no-edit"];
    const status = (yield* commit.run(parseArgs(words, { usage: commit.usage, options: commit.options! }), git, words) as Running<number>) ?? 0;
    if (status !== 0) return status;
  }
  const rest = todo.slice(1);
  if (rest.length === 0) {
    repo.clearState("sequencer");
    return 0;
  }
  return yield* pickAll(git, rest, verb, plan);
}

/** The commits the words name: ranges from the oldest, single ones as they come. */
const commitsOf = (repo: Repo, words: string[], oldestFirst: boolean): Commit[] => {
  const range = rangeOf(repo, words, [], null);
  if (range.exclude.length === 0) return range.include.map((o) => repo.objects.commit(o));
  const list = walk(repo, { include: range.include, exclude: range.exclude, order: "topo" }).map((w) => w.commit);
  return oldestFirst ? list.reverse() : list;
};

const ROWS: Row[] = [["--quit", "end revert or cherry-pick sequence"], ["--continue", "resume revert or cherry-pick sequence"], ["--abort", "cancel revert or cherry-pick sequence"], ["--skip", "skip current commit and continue"], ["-n, --no-commit", "don't automatically commit"], ["-e, --[no-]edit", "edit the commit message"], ["-s, --[no-]signoff", "add a Signed-off-by trailer"], ["-m, --[no-]mainline <parent-number>", "select mainline parent"], ["-X, --[no-]strategy-option <option>", "option for merge strategy"]];

function* start(git: Git, a: Args, verb: Verb, sub: Sub): Running<number> {
  const repo = git.toChange;
  const plan = planOf(git, a, verb);
  const how = a.latest("quit", "continue", "abort", "skip");
  if (how) return yield* goOn(git, how, verb, plan);
  if (a.words.length === 0) throw new Failed(usageText(sub.usage, sub.options!), 129);
  if (repo.stage().conflicts().length > 0) {
    git.err(`error: ${verb === "revert" ? "Reverting" : "Cherry-picking"} is not possible because you have unmerged files.\n`);
    git.hint("resolveConflict", "Fix them up in the work tree, and then use 'git add/rm <file>'\nas appropriate to mark resolution and make a commit.");
    throw new Fatal(`${verb} failed`);
  }
  const list = commitsOf(repo, a.words, verb === "cherry-pick");
  if (list.length === 0) throw new Failed("error: empty commit set passed\nfatal: " + verb + " failed\n", 128);
  if (!repo.head) {
    if (verb === "revert") throw new Failed("error: can't revert as initial commit\nfatal: revert failed\n", 128);
    undoJoin(repo, list[0].oid);
    repo.refs.update("HEAD", list[0].oid, "cherry-pick: fast-forward");
    return list.length > 1 ? yield* pickAll(git, list.slice(1), verb, plan) : 0;
  }
  if (list.length > 1 && repo.state("sequencer/todo") !== null) throw new Failed(`error: a cherry-pick or revert is already in progress\nhint: try "git cherry-pick (--continue | --abort | --quit)"\nfatal: ${verb} failed\n`, 128);
  repo.who("committer");
  if (list.length > 1) repo.setState("sequencer/head", `${repo.head}\n`);
  return yield* pickAll(git, list, verb, plan);
}

export const cherryPick: Sub = {
  name: "cherry-pick",
  about: "Apply the changes introduced by some existing commits",
  usage: ["git cherry-pick [--edit] [-n] [-m <parent-number>] [-s] [-x] [--ff]\n                       [-S[<keyid>]] <commit>...", "git cherry-pick (--continue | --skip | --abort | --quit)"],
  options: [...ROWS, ["-x", "append commit name"], ["--[no-]ff", "allow fast-forward"], ["--[no-]allow-empty", "preserve initially empty commits"], ["--[no-]keep-redundant-commits", "keep redundant, empty commits"]],
  details: "It copies a commit to the branch you are on: the same changes and author, with a new id.",
  examples: [["git cherry-pick 1a2b3c4", "bring one commit from another branch"], ["git cherry-pick main~3..main", "several, in order"], ["git cherry-pick --abort", "forget it after a conflict"]],
  *run(a, git): Running<number | void> {
    return yield* start(git, a, "cherry-pick", cherryPick);
  },
};

export const revert: Sub = {
  name: "revert",
  about: "Revert some existing commits",
  usage: ["git revert [--[no-]edit] [-n] [-m <parent-number>] [-s] [-S[<keyid>]] <commit>...", "git revert (--continue | --skip | --abort | --quit)"],
  options: ROWS,
  details: "It makes a new commit that undoes an old one. The history does not change, so it is safe for commits that others already have.",
  examples: [["git revert HEAD", "undo the last commit"], ["git revert --no-edit 1a2b3c4", "an older one, with the usual message"], ["git revert -m 1 HEAD", "undo a merge"]],
  *run(a, git): Running<number | void> {
    return yield* start(git, a, "revert", revert);
  },
};
