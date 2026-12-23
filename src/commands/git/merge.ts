/** git merge, and the three-way join that cherry-pick, revert, rebase and stash use too. */
import { compareFiles, findRenames } from "@/lib/git/changes";
import { formatDate } from "@/lib/git/dates";
import { Failed, Fatal, plural } from "@/lib/git/errors";
import { cleanMessage, withTrailer } from "@/lib/git/message";
import { commonFiles, mergeFiles, TreeMerge, TreeMergeOptions, treeOf } from "@/lib/git/mergeTrees";
import { countChanges, stat, summary } from "@/lib/git/patch";
import { subjectOf } from "@/lib/git/pretty";
import { upstreamOf } from "@/lib/git/remotes";
import type { Repo } from "@/lib/git/repo";
import { branchNamed, refNamed, tryCommit, tryRevision } from "@/lib/git/revision";
import type { FileMap } from "@/lib/git/stage";
import { isAncestor, mergeBases, walk } from "@/lib/git/walk";
import { moveTo, removeWork, writeWork } from "@/lib/git/worktree";
import type { Running } from "@/lib/process";
import { commit, COMMIT_STATES, makeCommit, plain, unmergedStop } from "./commit";
import type { Git, Sub } from "./context";
import type { Args } from "./options";
import { parseArgs } from "./options";

/** Files staged and not committed: a join would mix them with its own result. */
export const stagedPaths = (repo: Repo): string[] => compareFiles(repo.headFiles(), repo.stage().files()).map((c) => (c.new ?? c.old)!.path);

/** Join three sets of files into the working tree and the index. */
export const joinInto = (git: Git, base: FileMap, ours: FileMap, theirs: FileMap, o: TreeMergeOptions): TreeMerge => {
  const { repo } = git;
  const joined = mergeFiles(repo, base, ours, theirs, o);
  moveTo(repo, ours, joined.files, { action: "merge" });
  if (joined.conflicts.size > 0) {
    const stage = repo.stage();
    for (const [path, versions] of joined.conflicts) stage.conflict(path, versions);
    repo.saveStage(stage);
  }
  return joined;
};

/** Go back to the last commit, but leave alone the files the merge did not touch. */
export const undoJoin = (repo: Repo, to: string | null = repo.head): void => {
  const stage = repo.stage();
  const [head, goal] = [repo.headFiles(), repo.filesOf(to)];
  for (const path of new Set([...stage.names(), ...head.keys(), ...goal.keys()])) {
    const [index, next] = [stage.get(path), goal.get(path)];
    if (index && next && index.oid === next.oid && index.mode === next.mode) continue;
    if (next) writeWork(repo, path, next);
    else removeWork(repo, path);
  }
  stage.fill(goal);
  repo.saveStage(stage);
};

/** What changed between two commits, counted, as merge and pull tell it. */
export const changeSummary = (git: Git, from: string | null, to: string): string => {
  const { repo } = git;
  const changes = findRenames(repo, compareFiles(repo.filesOf(from), repo.filesOf(to)));
  return stat(countChanges(repo, changes, { paint: plain }), { paint: git.paint, width: git.columns }) + summary(changes);
};

export const conflictNote = (repo: Repo): string => `\n# Conflicts:\n${repo.stage().conflicts().map((p) => `#\t${p}\n`).join("")}`;

/** "branch 'topic'", "tag 'v1.0'", "commit 'abc123'": what a merge says it merged. */
const describe = (repo: Repo, word: string): [kind: string, name: string] => {
  const ref = refNamed(repo, word);
  if (ref?.startsWith("refs/heads/")) return ["branch", ref.slice(11)];
  if (ref?.startsWith("refs/remotes/")) return ["remote-tracking branch", ref.slice(13)];
  if (ref?.startsWith("refs/tags/")) return ["tag", ref.slice(10)];
  return ["commit", word];
};

const joinWords = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

/** "Merge branch 'topic' into dev" */
export const mergeSubject = (repo: Repo, words: string[], from = ""): string => {
  const groups = new Map<string, string[]>();
  for (const word of words) {
    const [kind, name] = describe(repo, word);
    groups.set(kind, [...(groups.get(kind) ?? []), `'${name}'`]);
  }
  const parts = [...groups].map(([kind, names]) => `${names.length > 1 ? (kind === "branch" ? "branches" : kind.endsWith("branch") ? `${kind}es` : `${kind}s`) : kind} ${joinWords(names)}`);
  return `Merge ${parts.join(", ")}${from}${intoText(repo)}`;
};
export const intoText = (repo: Repo): string => {
  const quiet = repo.config.all("merge.suppressdest");
  const usual = quiet.length > 0 ? quiet : ["master", "main"];
  return repo.branch === null ? " into HEAD" : usual.includes(repo.branch) ? "" : ` into ${repo.branch}`;
};

/** The subjects of what comes in, for --log. */
const logOf = (repo: Repo, words: string[], limit: number): string =>
  words.map((word) => {
    const commits = walk(repo, { include: [tryCommit(repo, word)!], exclude: [repo.head!] }).filter((w) => w.commit.parents.length < 2);
    return `\n* ${describe(repo, word)[1]}:${commits.length > limit ? ` (${commits.length} commits)` : ""}\n${commits.slice(0, limit).map((w) => `  ${subjectOf(w.commit.message)}\n`).join("")}${commits.length > limit ? "  ...\n" : ""}`;
  }).join("");

const CONTINUE_EDITOR = "\n# Please enter a commit message to explain why this merge is necessary,\n# especially if it merges an updated upstream into a topic branch.\n#\n# Lines starting with '#' will be ignored, and an empty message aborts\n# the commit.\n";

export interface MergePlan {
  /** What is merged, as typed. */
  words: string[];
  oids: string[];
  message: string;
  /** Said in the log of HEAD: "merge topic". */
  action: string;
}

/** Merge commits into HEAD. `git pull` comes here too. */
export function* mergeInto(git: Git, a: Args, { words, oids, message, action }: MergePlan): Running<number> {
  const { repo } = git;
  const { config } = repo;
  const quiet = a.has("quiet");
  const showStat = !quiet && !a.has("n") && !a.no("stat") && config.bool("merge.stat", true);
  const say = (text: string) => void (quiet || git.out(text));
  const [oid] = oids;
  const head = repo.head;
  const ffSetting = config.get("merge.ff");
  const ff = a.latest("ff", "ff-only") === "ff-only" || (!a.has("ff") && !a.no("ff") && ffSetting === "only") ? "only" : a.no("ff") || (!a.has("ff") && ffSetting === "false") ? "no" : "yes";

  if (!head) {
    moveTo(repo, new Map(), repo.filesOf(oid), { action: "merge" });
    repo.refs.update("HEAD", oid, "initial pull");
    return 0;
  }
  const strategy = a.text("strategy") ?? (oids.length > 1 ? "octopus" : "ort");
  if (!/^(ort|recursive|ours|octopus|resolve|subtree)$/.test(strategy)) throw new Failed(`Could not find merge strategy '${strategy}'.\nAvailable strategies are: octopus ours recursive resolve subtree.\n`);
  if (oids.every((o) => isAncestor(repo, o, head))) {
    repo.setState("ORIG_HEAD", `${head}\n`);
    say(`Already up to date.${a.has("squash") ? " (nothing to squash)" : ""}\n`);
    return 0;
  }
  const bases = mergeBases(repo, head, oid);
  if (bases.length === 0 && !a.has("allow-unrelated-histories")) throw new Fatal("refusing to merge unrelated histories");
  repo.setState("ORIG_HEAD", `${head}\n`);

  // ---- Nothing of ours since: the branch only moves forward
  if (oids.length === 1 && bases[0] === head && (ff !== "no" || a.has("squash"))) {
    say(`Updating ${repo.short(head)}..${repo.short(oid)}\n`);
    moveTo(repo, repo.headFiles(), repo.filesOf(oid), { action: "merge" });
    say("Fast-forward\n");
    if (a.has("squash")) {
      say("Squash commit -- not updating HEAD\n");
      repo.setState("SQUASH_MSG", squashText(git, head, oids));
    } else repo.refs.update("HEAD", oid, `${action}: Fast-forward`);
    if (showStat) git.out(changeSummary(git, head, oid));
    if (!a.has("squash")) yield* git.hook("post-merge", ["0"]);
    return 0;
  }
  if (ff === "only") {
    git.hint("diverging", 'Diverging branches can\'t be fast-forwarded, you need to either:\n\n\tgit merge --no-ff\n\nor:\n\n\tgit rebase\n\nDisable this message with "git config advice.diverging false"');
    throw new Fatal("Not possible to fast-forward, aborting.");
  }

  repo.who("committer");
  // ---- A real merge
  const wanted = a.all("strategy-option").filter((x) => /^(ours|theirs)$/.test(x)).pop() as "ours" | "theirs" | undefined;
  const parents = [head];
  let files: FileMap;
  if (strategy === "ours") {
    files = repo.headFiles();
    parents.push(...oids);
  } else if (oids.length > 1) {
    files = repo.headFiles();
    let at = head;
    for (const [i, other] of oids.entries()) {
      if (isAncestor(repo, other, at)) {
        say(`Already up to date with ${words[i]}\n`);
        continue;
      }
      if (parents.length === 1 && isAncestor(repo, head, other) && at === head) {
        say(`Fast-forwarding to: ${words[i]}\n`);
        const lost = [...repo.filesOf(other).keys()].find((p) => !repo.stage().has(p) && repo.workEntry(p));
        if (lost) {
          git.err(`error: Untracked working tree file '${lost}' would be overwritten by merge.\nMerge with strategy octopus failed.\n`);
          return 2;
        }
        files = repo.filesOf(other);
        parents[0] = other;
        at = other;
        continue;
      }
      say(`Trying simple merge with ${words[i]}\n`);
      const joined = mergeFiles(repo, commonFiles(repo, at, other).files, files, repo.filesOf(other), { labels: { ours: "HEAD", theirs: words[i] } });
      if (joined.conflicts.size > 0) {
        git.out(`${joined.messages}Automated merge did not work.\nShould not be doing an octopus.\n`);
        git.err("Merge with strategy octopus failed.\n");
        return 2;
      }
      files = joined.files;
      parents.push(other);
      at = makeCommit(repo, { tree: treeOf(repo, files), parents: [at, other], message: "octopus\n" });
    }
    moveTo(repo, repo.headFiles(), files, { action: "merge" });
  } else {
    const staged = stagedPaths(repo);
    if (staged.length > 0) {
      git.err(`error: Your local changes to the following files would be overwritten by merge:\n  ${staged.join("\n  ")}\nMerge with strategy ort failed.\n`);
      return 2;
    }
    const base = commonFiles(repo, head, oid);
    const label = words[0].startsWith("refs/") ? oid : words[0];
    let joined: TreeMerge;
    try {
      joined = joinInto(git, base.files, repo.headFiles(), repo.filesOf(oid), { labels: { ours: "HEAD", base: base.label, theirs: label }, favor: wanted });
    } catch (e) {
      if (!(e instanceof Failed)) throw e;
      git.err(`${e.text}Merge with strategy ort failed.\n`);
      return 2;
    }
    git.out(joined.messages);
    files = joined.files;
    parents.push(oid);
    if (joined.conflicts.size > 0) {
      if (a.has("squash")) repo.setState("SQUASH_MSG", squashText(git, head, oids));
      else {
        repo.setState("MERGE_HEAD", `${oid}\n`);
        repo.setState("MERGE_MODE", ff === "no" ? "no-ff" : "");
      }
      repo.setState("MERGE_MSG", `${a.has("squash") ? "" : message}${conflictNote(repo)}`);
      if (a.has("squash")) git.out("Squash commit -- not updating HEAD\n");
      git.out("Automatic merge failed; fix conflicts and then commit the result.\n");
      return 1;
    }
  }

  if (a.has("squash") || a.no("commit")) {
    if (a.has("squash")) {
      repo.setState("SQUASH_MSG", squashText(git, head, oids));
      say("Squash commit -- not updating HEAD\n");
    } else {
      repo.setState("MERGE_HEAD", parents.slice(1).map((p) => `${p}\n`).join(""));
      repo.setState("MERGE_MODE", ff === "no" ? "no-ff" : "");
      repo.setState("MERGE_MSG", message);
    }
    say("Automatic merge went well; stopped before committing as requested\n");
    return 0;
  }

  let text = message;
  const edits = a.has("edit") || (!a.no("edit") && !a.has("message", "file") && git.live && git.env.GIT_MERGE_AUTOEDIT !== "no");
  repo.setState("MERGE_HEAD", parents.slice(1).map((p) => `${p}\n`).join(""));
  const file = `${repo.gitDir}/MERGE_MSG`;
  repo.files.write(file, `${text}${edits ? CONTINUE_EDITOR : ""}`);
  if (!a.has("no-verify") && !(yield* git.hook("pre-merge-commit"))) return stopped(git, 1);
  if (edits) {
    yield* git.edit(file);
    text = cleanMessage(repo.files.read(file) ?? "", "strip");
    if (!text) {
      git.err("error: Empty commit message.\nNot committing merge; use 'git commit' to complete the merge.\n");
      return 1;
    }
    repo.files.write(file, text);
  }
  if (!a.has("no-verify") && !(yield* git.hook("commit-msg", [".git/MERGE_MSG"]))) return stopped(git, 1);
  text = cleanMessage(repo.files.read(file) ?? "", "whitespace");
  const made = makeCommit(repo, { tree: treeOf(repo, files), parents, message: text });
  const how = `Merge made by the '${strategy === "recursive" ? "ort" : strategy}' strategy.`;
  repo.refs.update("HEAD", made, `${action}: ${how}`);
  repo.clearState(...COMMIT_STATES);
  say(`${how}\n`);
  if (showStat) git.out(changeSummary(git, head, made));
  yield* git.hook("post-merge", ["0"]);
  return 0;
}

const stopped = (git: Git, code: number): number => {
  git.err("Not committing merge; use 'git commit' to complete the merge.\n");
  return code;
};

const squashText = (git: Git, head: string, oids: string[]): string => {
  const { repo } = git;
  const list = walk(repo, { include: oids, exclude: [head] }).map(({ commit: c }) => c).filter((c) => c.parents.length < 2);
  return `Squashed commit of the following:\n${list.map((c) => `\ncommit ${c.oid}\nAuthor: ${c.author.name} <${c.author.email}>\nDate:   ${formatDate(c.author)}\n\n${c.message.trimEnd().split("\n").map((l) => `    ${l}`).join("\n")}\n`).join("")}`;
};

export const merge: Sub = {
  name: "merge",
  about: "Join two or more development histories together",
  usage: ["git merge [<options>] [<commit>...]", "git merge --abort", "git merge --continue"],
  options: [["-n", "do not show a diffstat at the end of the merge"], ["--[no-]stat", "show a diffstat at the end of the merge"], ["--[no-]log[=<n>]", "add (at most <n>) entries from shortlog to merge commit message"], ["--[no-]squash", "create a single commit instead of doing a merge"], ["--[no-]commit", "perform a commit if the merge succeeds (default)"], ["-e, --[no-]edit", "edit message before committing"], ["--[no-]ff", "allow fast-forward (default)"], ["--ff-only", "abort if fast-forward is not possible"], ["-s, --[no-]strategy <strategy>", "merge strategy to use"], ["-X, --[no-]strategy-option <option=value>", "option for selected merge strategy"], ["-m, --[no-]message <message>", "merge commit message (for a non-fast-forward merge)"], ["-F, --[no-]file <path>", "read message from file"], ["-q, --[no-]quiet", "be more quiet"], ["--abort", "abort the current in-progress merge"], ["--quit", "--abort but leave index and working tree alone"], ["--continue", "continue the current in-progress merge"], ["--[no-]allow-unrelated-histories", "allow merging unrelated histories"], ["--[no-]signoff", "add a Signed-off-by trailer"], ["--no-verify", "bypass pre-merge-commit and commit-msg hooks"]],
  details: "If the branch you are on has nothing new, it only moves forward (fast-forward). If both have commits, git joins them in a merge commit. Where both changed the same lines it stops and marks the conflict: edit the file, git add it, and git commit.",
  examples: [["git merge topic", "bring topic into this branch"], ["git merge --no-ff topic", "with a merge commit even when it is not needed"], ["git merge --abort", "forget a merge with conflicts"], ["git merge --squash topic", "all of its changes as one commit of yours"]],
  *run(a, git): Running<number | void> {
    const repo = git.toChange;
    const merging = repo.state("MERGE_HEAD") !== null;
    if (a.has("abort", "continue", "quit")) {
      const verb = a.latest("abort", "continue", "quit")!;
      if (a.words.length > 0) throw new Failed(`fatal: --${verb} expects no arguments\n`, 129);
      if (verb === "quit") {
        repo.clearState(...COMMIT_STATES);
        return;
      }
      if (!merging) throw new Fatal(verb === "abort" ? "There is no merge to abort (MERGE_HEAD missing)." : "There is no merge in progress (MERGE_HEAD missing).");
      if (verb === "continue") return yield* commit.run(parseArgs([], { usage: commit.usage, options: commit.options! }), git, []) as Running<number>;
      undoJoin(repo);
      repo.refs.update("HEAD", repo.head!, "reset: moving to HEAD");
      repo.clearState(...COMMIT_STATES);
      return;
    }
    if (repo.stage().conflicts().length > 0) throw unmergedStop(git, "Merging");
    if (merging) {
      git.err("fatal: You have not concluded your merge (MERGE_HEAD exists).\n");
      git.err("Please, commit your changes before you merge.\n");
      return 128;
    }
    if (repo.state("CHERRY_PICK_HEAD") !== null) throw new Fatal("You have not concluded your cherry-pick (CHERRY_PICK_HEAD exists).\nPlease, commit your changes before you merge.");
    if (a.has("squash") && a.no("ff")) throw new Fatal("options '--squash' and '--no-ff.' cannot be used together");

    let words = a.words.map((w) => branchNamed(repo, w));
    if (words.length === 0) {
      const up = repo.branch ? upstreamOf(repo, repo.branch) : null;
      if (!repo.branch) throw new Fatal("No current branch.");
      if (!repo.config.get(`branch.${repo.branch}.remote`)) throw new Fatal("No remote for the current branch.");
      if (!up?.ref) throw new Fatal("No default upstream defined for the current branch.");
      words = [up.ref.replace(/^refs\/(heads|remotes)\//, "")];
    }
    const oids = words.map((w) => {
      const oid = tryRevision(repo, w) && tryCommit(repo, w);
      if (oid) return oid;
      const like = repo.refs.list("refs/remotes/").map(([r]) => r.slice(13)).filter((r) => r.endsWith(`/${w}`));
      throw new Failed(`merge: ${w} - not something we can merge\n${like.length > 0 ? `\nDid you mean ${plural(like.length, "this", "one of these")}?\n${like.map((l) => `\t${l}\n`).join("")}` : ""}`);
    });

    let message = a.all("message").join("\n\n");
    if (a.text("file") !== undefined) {
      const read = git.session.readForRedirect(a.text("file")!);
      if ("error" in read) throw new Fatal(`could not read file '${a.text("file")}': ${read.error}`);
      message = read.content;
    }
    if (!a.has("message", "file")) {
      message = mergeSubject(repo, words);
      for (const w of words) {
        const at = repo.refs.get(`refs/tags/${w}`);
        if (at && repo.objects.get(at).type === "tag") message += `\n\n${repo.objects.tag(at).message.trimEnd()}`;
      }
    }
    if (a.has("log") || repo.config.get("merge.log")) message += `\n${logOf(repo, words, a.number("log") ?? 20)}`;
    if (message && !message.endsWith("\n")) message += "\n";
    if (a.has("signoff")) message = withTrailer(message, `Signed-off-by: ${repo.who("committer").name} <${repo.who("committer").email}>`);
    return yield* mergeInto(git, a, { words, oids, message, action: `merge ${words.join(" ")}` });
  },
};
