/** git rebase: take the commits of a branch and put them, one by one, on top of another. */
import { compareFiles, workChanges } from "@/lib/git/changes";
import { localBranch } from "@/lib/git/branches";
import { formatDate } from "@/lib/git/dates";
import { Failed, Fatal } from "@/lib/git/errors";
import { cleanMessage } from "@/lib/git/message";
import { treeOf } from "@/lib/git/mergeTrees";
import type { Commit } from "@/lib/git/objects";
import { patch } from "@/lib/git/patch";
import { bodyOf, subjectOf } from "@/lib/git/pretty";
import { upstreamOf } from "@/lib/git/remotes";
import type { Repo } from "@/lib/git/repo";
import { branchNamed, tryCommit } from "@/lib/git/revision";
import { longStatus, rebaseState, statusOf } from "@/lib/git/status";
import { mergeBases, walk } from "@/lib/git/walk";
import { moveTo } from "@/lib/git/worktree";
import type { Running } from "@/lib/process";
import { COMMIT_STATES, commitNews, makeCommit, plain } from "./commit";
import type { Git, Sub } from "./context";
import { undoJoin, stagedPaths } from "./merge";
import type { Args } from "./options";
import { applyCommit, oneLine } from "./pickCommit";
import { applyStash, makeStash, readStash } from "./stash";
import { runGit } from "./index";

const DIR = "rebase-merge";

const HELP = (from: string, onto: string, n: number) => `
# Rebase ${from} onto ${onto} (${n} command${n === 1 ? "" : "s"})
#
# Commands:
# p, pick <commit> = use commit
# r, reword <commit> = use commit, but edit the commit message
# e, edit <commit> = use commit, but stop for amending
# s, squash <commit> = use commit, but meld into previous commit
# f, fixup [-C | -c] <commit> = like "squash" but keep only the previous
#                    commit's log message, unless -C is used, in which case
#                    keep only this commit's message; -c is same as -C but
#                    opens the editor
# x, exec <command> = run command (the rest of the line) using shell
# b, break = stop here (continue rebase later with 'git rebase --continue')
# d, drop <commit> = remove commit
# l, label <label> = label current HEAD with a name
# t, reset <label> = reset HEAD to a label
# m, merge [-C <commit> | -c <commit>] <label> [# <oneline>]
#         create a merge commit using the original merge commit's
#         message (or the oneline, if no original merge commit was
#         specified); use -c <commit> to reword the commit message
# u, update-ref <ref> = track a placeholder for the <ref> to be updated
#                       to this position in the new commits. The <ref> is
#                       updated at the end of the rebase
#
# These lines can be re-ordered; they are executed from top to bottom.
#
# If you remove a line here THAT COMMIT WILL BE LOST.
#
# However, if you remove everything, the rebase will be aborted.
#
`;

type Verb = "pick" | "reword" | "edit" | "squash" | "fixup" | "exec" | "break" | "drop" | "noop";
const VERBS: Record<string, Verb> = { p: "pick", r: "reword", e: "edit", s: "squash", f: "fixup", x: "exec", b: "break", d: "drop" };
const NOT_HERE = /^(l|label|t|reset|m|merge|u|update-ref)$/;

interface Step {
  verb: Verb;
  oid?: string;
  /** exec: the command. The others: the subject. */
  text: string;
  /** fixup -C and -c: its message takes the place of the other. */
  flag?: "-C" | "-c";
}

const stepLine = (s: Step) => [s.verb, s.flag, s.oid, s.text].filter(Boolean).join(" ");

/** Read a list of steps. What is wrong with it goes in `problems`. */
const parseSteps = (repo: Repo, text: string): { steps: Step[]; problems: string[] } => {
  const steps: Step[] = [];
  const problems: string[] = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const [, word, rest = ""] = line.match(/^(\S+)\s*(.*)$/)!;
    const verb = VERBS[word] ?? (Object.values(VERBS).includes(word as Verb) || word === "noop" ? (word as Verb) : undefined);
    const bad = (why: string) => problems.push(`error: ${why}\nerror: invalid line ${i + 1}: ${line}\n`);
    if (!verb) return bad(NOT_HERE.test(word) ? `this playground does not have the command '${word}'` : `invalid command '${word}'`);
    if (verb === "exec") return rest ? void steps.push({ verb, text: rest }) : bad("missing arguments for exec");
    if (verb === "break" || verb === "noop") return void steps.push({ verb, text: "" });
    const [, flag, name, subject = ""] = rest.match(/^(?:(-[cC])\s+)?(\S+)?\s*(.*)$/)!;
    const oid = name && tryCommit(repo, name);
    if (!name) return bad(`missing arguments for ${verb}`);
    if (!oid) return bad(`could not parse '${name}'`);
    steps.push({ verb, oid, text: subject.replace(/^# /, ""), flag: verb === "fixup" ? (flag as Step["flag"]) : undefined });
  });
  const first = steps.find((s) => !["exec", "break", "drop", "noop"].includes(s.verb));
  if (first && (first.verb === "squash" || first.verb === "fixup") && (repo.state(`${DIR}/done`) ?? "").trim() === "") problems.push(`error: cannot '${first.verb}' without a previous commit\n`);
  return { steps, problems };
};

/** Put the fixup! and squash! commits after the ones they correct. */
const autosquash = (repo: Repo, steps: Step[]): Step[] => {
  const groups: { subject: string; steps: Step[] }[] = [];
  for (const s of steps) {
    const subject = s.oid ? subjectOf(repo.objects.commit(s.oid).message) : "";
    const m = subject.match(/^(fixup|squash|amend)! /);
    if (m && s.verb === "pick") {
      let wanted = subject;
      while (/^(fixup|squash|amend)! /.test(wanted)) wanted = wanted.replace(/^\w+! /, "");
      const target = groups.find((g) => g.subject === wanted) ?? groups.find((g) => /^[0-9a-f]{4,40}$/.test(wanted) && g.steps[0].oid?.startsWith(wanted)) ?? groups.find((g) => g.subject.startsWith(wanted));
      if (target) {
        target.steps.push({ ...s, verb: m[1] === "squash" ? "squash" : "fixup", flag: m[1] === "amend" ? "-C" : undefined });
        continue;
      }
    }
    groups.push({ subject, steps: [s] });
  }
  return groups.flatMap((g) => g.steps);
};

const CLEAR = `\r${" ".repeat(80)}\r`;

class Rebase {
  constructor(
    private git: Git,
    private repo: Repo
  ) {}

  private get(name: string): string {
    return this.repo.state(`${DIR}/${name}`)?.trim() ?? "";
  }
  private put(name: string, text: string) {
    this.repo.setState(`${DIR}/${name}`, text);
  }
  private has(name: string) {
    return this.repo.state(`${DIR}/${name}`) !== null;
  }
  /** What the logs call it: `git pull --rebase` comes here too. */
  private get action() {
    return this.git.env.GIT_REFLOG_ACTION ?? "rebase";
  }
  private get quiet() {
    return this.has("quiet");
  }

  private progress(): void {
    const count = (name: string) => (this.repo.state(`${DIR}/${name}`) ?? "").split("\n").filter((l) => l && !l.startsWith("#")).length;
    const [done, left] = [count("done"), count("git-rebase-todo")];
    if (!this.quiet) this.git.err(`Rebasing (${done}/${done + left})\r`);
  }
  private clear() {
    if (!this.quiet) this.git.err(CLEAR);
  }

  private steps(): Step[] {
    return parseSteps(this.repo, this.repo.state(`${DIR}/git-rebase-todo`) ?? "").steps;
  }
  private saveSteps(steps: Step[]) {
    this.put("git-rebase-todo", steps.map((s) => `${stepLine(s)}\n`).join(""));
  }

  /** Take the next step off the list and write it down as done. */
  private take(): Step | undefined {
    const [next, ...rest] = this.steps();
    if (!next) return undefined;
    this.saveSteps(rest);
    this.repo.files.append(`${this.repo.gitDir}/${DIR}/done`, `${stepLine(next)}\n`);
    return next;
  }

  /** Every step left, until one stops. */
  *run(): Running<number> {
    const { repo, git } = this;
    // An edited list may be wrong.
    const { problems } = parseSteps(repo, repo.state(`${DIR}/git-rebase-todo`) ?? "");
    if (problems.length > 0) {
      git.err(`${problems.join("")}You can fix this with 'git rebase --edit-todo' and then run 'git rebase --continue'.\nOr you can abort the rebase with 'git rebase --abort'.\n`);
      return 1;
    }
    for (let step = this.take(); step; step = this.take()) {
      repo.clearState(`${DIR}/amend`, `${DIR}/message`, `${DIR}/stopped-sha`);
      if (step.verb !== "drop" && step.verb !== "noop") this.progress();
      const stop = yield* this.step(step);
      if (stop !== null) return stop;
    }
    return yield* this.end();
  }

  /** One step. A number when the rebase has to stop there. */
  private *step(s: Step): Running<number | null> {
    const { repo, git } = this;
    if (s.verb === "drop" || s.verb === "noop") return null;
    if (s.verb === "break") {
      this.clear();
      const c = repo.objects.commit(repo.head!);
      git.err(`Stopped at ${repo.short(c.oid)} (${subjectOf(c.message)})\n`);
      return 0;
    }
    if (s.verb === "exec") {
      this.clear();
      git.err(`Executing: ${s.text}\n`);
      const code = yield* git.shell(s.text);
      const dirty = workChanges(repo).length > 0 || stagedPaths(repo).length > 0;
      if (code === 0 && !dirty) return null;
      git.err(`warning: execution ${code === 0 ? "succeeded" : "failed"}: ${s.text}\n${dirty ? "and made changes to the index and/or the working tree.\n" : ""}You can fix the problem, and then run\n\n  git rebase --continue\n\n\n`);
      return 1;
    }
    const c = repo.objects.commit(s.oid!);
    if (s.verb === "squash" || s.verb === "fixup") return yield* this.meld(s, c);
    const forced = this.has("force");
    if (!forced && c.parents.length < 2 && (c.parents[0] ?? this.get("squash-onto")) === repo.head) {
      moveTo(repo, repo.headFiles(), repo.filesOf(c.oid), { action: "rebase" });
      repo.refs.update("HEAD", c.oid, `${this.action}: fast-forward`);
    } else {
      const made = yield* this.apply(s, c);
      if (made !== null) return made;
    }
    if (s.verb === "reword") return yield* this.reword(c);
    if (s.verb === "edit") {
      this.put("amend", `${repo.head}\n`);
      this.put("stopped-sha", `${c.oid}\n`);
      repo.setState("REBASE_HEAD", `${c.oid}\n`);
      this.clear();
      git.err(`Stopped at ${repo.short(c.oid)}...  ${subjectOf(c.message)}\nYou can amend the commit now, with\n\n  git commit --amend \n\nOnce you are satisfied with your changes, run\n\n  git rebase --continue\n`);
      return 0;
    }
    return null;
  }

  /** Join a commit with HEAD. A number when it cannot be done alone; null when it is committed, or was empty. */
  private *apply(s: Step, c: Commit): Running<number | null> {
    const { repo, git } = this;
    const favor = (["ours", "theirs"] as const).find((f) => this.get("strategy-option") === f);
    if (!this.join(c, c.message, favor)) return this.conflict(s, c);
    const wasEmpty = c.parents.length > 0 && repo.objects.commit(c.parents[0]).tree === c.tree;
    if (stagedPaths(repo).length === 0 && !wasEmpty) {
      git.err(`dropping ${c.oid} ${subjectOf(c.message)} -- patch contents already upstream\n`);
      repo.clearState(...COMMIT_STATES);
      return null;
    }
    const oid = makeCommit(repo, { tree: treeOf(repo, repo.stage().files()), parents: repo.head === this.get("squash-onto") ? [] : [repo.head!], message: c.message, author: c.author });
    repo.refs.update("HEAD", oid, `${this.action} (${s.verb}): ${subjectOf(c.message)}`);
    repo.clearState(...COMMIT_STATES);
    return null;
  }

  private join(c: Commit, message: string, favor?: "ours" | "theirs"): boolean {
    try {
      return applyCommit(this.git, c, message, { verb: "rebase", favor });
    } catch (e) {
      // It could not even start: the step is not done.
      if (e instanceof Failed) this.saveSteps([{ verb: "pick", oid: c.oid, text: subjectOf(c.message) }, ...this.steps()]);
      throw e;
    }
  }

  private conflict(s: Step, c: Commit): number {
    const { repo, git } = this;
    this.put("stopped-sha", `${c.oid}\n`);
    repo.setState("REBASE_HEAD", `${c.oid}\n`);
    if (s.verb === "pick" || s.verb === "edit" || s.verb === "reword") repo.setState("CHERRY_PICK_HEAD", `${c.oid}\n`);
    git.err(`error: could not apply ${oneLine(repo, c)}\n`);
    git.hint("mergeConflict", 'Resolve all conflicts manually, mark them as resolved with\n"git add/rm <conflicted_files>", then run "git rebase --continue".\nYou can instead skip this commit: run "git rebase --skip".\nTo abort and get back to the state before "git rebase", run "git rebase --abort".');
    git.err(`Could not apply ${oneLine(repo, c)}\n`);
    return 1;
  }

  /** Let the user write a message, starting from one, with the state of things under it. */
  private *write(text: string): Running<string> {
    const { repo, git } = this;
    const file = `${repo.gitDir}/COMMIT_EDITMSG`;
    const { head } = repo;
    const c = head && repo.objects.commit(head);
    const base = c ? c.parents[0] ?? null : null;
    const files = repo.stage().files();
    const s = { ...statusOf(repo), started: true, staged: compareFiles(repo.filesOf(base), files) };
    const long = longStatus(repo, s, { paint: plain, hints: false, comment: "#", advice: false });
    const date = c ? `# Date:      ${formatDate(c.author)}\n#\n` : "";
    repo.files.write(file, `${text.trimEnd()}\n\n# Please enter the commit message for your changes. Lines starting\n# with '#' will be ignored, and an empty message aborts the commit.\n#\n${date}${long}`);
    yield* git.edit(file);
    const message = cleanMessage(repo.files.read(file) ?? "", "strip");
    if (!message) throw new Failed("Aborting commit due to empty commit message.\n");
    return message;
  }

  /** Give the last commit another content or message, keeping who wrote it. */
  private amend(message: string, verb: string): string {
    const { repo } = this;
    const c = repo.objects.commit(repo.head!);
    const oid = makeCommit(repo, { tree: treeOf(repo, repo.stage().files()), parents: c.parents, message, author: c.author });
    repo.refs.update("HEAD", oid, `${this.action} (${verb}): ${message.split("\n")[0]}`);
    repo.clearState(...COMMIT_STATES);
    return oid;
  }

  private *reword(c: Commit): Running<number | null> {
    const { git, repo } = this;
    try {
      const message = yield* this.write(repo.objects.commit(repo.head!).message);
      const oid = this.amend(message, "reword");
      git.out(commitNews(git, oid, { date: true }));
      return null;
    } catch (e) {
      if (!(e instanceof Failed)) throw e;
      this.put("amend", `${repo.head}\n`);
      git.err(`${e.text}Could not amend commit after successfully picking ${oneLine(repo, c)}\nThis is most likely due to an empty commit message, or the pre-commit hook\nfailed. If the pre-commit hook failed, you may need to resolve the issue before\nyou are able to reword the commit.\n`);
      return 1;
    }
  }

  /** squash and fixup: the changes go into the commit before, and the messages are put together. */
  private *meld(s: Step, c: Commit): Running<number | null> {
    const { repo } = this;
    const head = repo.objects.commit(repo.head!);
    const known = this.repo.state(`${DIR}/message-squash`);
    const n = known === null ? 2 : Number(known.match(/combination of (\d+) commits/)?.[1] ?? 1) + 1;
    const commented = (text: string) => text.trimEnd().split("\n").map((l) => (l ? `# ${l}` : "#")).join("\n");
    let text = known?.replace(/^# This is a combination of \d+ commits\./, `# This is a combination of ${n} commits.`) ?? `# This is a combination of 2 commits.\n# This is the 1st commit message:\n\n${head.message.trimEnd()}\n`;
    if (s.flag) text = `# This is a combination of ${n} commits.\n# This is the 1st commit message:\n\n${(/^amend! /.test(c.message) ? bodyOf(c.message) : c.message).trimEnd()}\n`;
    else if (s.verb === "squash") text += `\n# This is the commit message #${n}:\n\n${/^(squash|fixup)! /.test(c.message) ? `${commented(subjectOf(c.message))}\n\n${bodyOf(c.message)}`.trimEnd() : c.message.trimEnd()}\n`;
    else text += `\n# The commit message #${n} will be skipped:\n\n${commented(c.message)}\n`;
    this.put("message-squash", text);
    if (s.verb === "squash" || s.flag === "-c") this.put("wants-editor", "1\n");
    if (!this.join(c, text)) {
      this.put("amend", `${repo.head}\n`);
      return this.conflict(s, c);
    }
    return yield* this.endMeld(s.verb);
  }

  private *endMeld(verb: string): Running<null> {
    const { repo, git } = this;
    const [next] = this.steps();
    const text = repo.state(`${DIR}/message-squash`)!;
    if (next?.verb === "squash" || next?.verb === "fixup") {
      this.amend(cleanMessage(text, "whitespace"), verb);
      return null;
    }
    const edits = this.has("wants-editor");
    // With only fixups, the message is the one of the first commit.
    const oid = this.amend(edits ? yield* this.write(text) : cleanMessage(text, "strip"), verb);
    if (edits) git.out(commitNews(git, oid, { date: true }));
    repo.clearState(`${DIR}/message-squash`, `${DIR}/wants-editor`);
    return null;
  }

  // ---- Going on --------------------------------------------------------------------------

  *resume(): Running<number> {
    const { repo, git } = this;
    const conflicts = repo.stage().conflicts();
    if (conflicts.length > 0) {
      git.out(conflicts.map((p) => `${p}: needs merge\n`).join(""));
      git.err("You must edit all merge conflicts and then\nmark them as resolved using git add\n");
      return 1;
    }
    if (workChanges(repo).length > 0) throw new Failed("error: cannot rebase: You have unstaged changes.\nerror: Please commit or stash them.\n");
    const staged = stagedPaths(repo).length > 0;
    const cherry = repo.state("CHERRY_PICK_HEAD")?.trim();
    const amend = this.get("amend");
    if (this.has("message-squash") && this.has("stopped-sha") && repo.head === amend) yield* this.endMeld("continue");
    else if (staged) {
      if (amend) {
        if (repo.head !== amend) throw new Failed("error: \nYou have uncommitted changes in your working tree. Please, commit them\nfirst and then run 'git rebase --continue' again.\n");
        const c = repo.objects.commit(repo.head);
        const oid = this.amend(git.live ? yield* this.write(c.message) : c.message, "continue");
        git.out(commitNews(git, oid));
      } else {
        const from = cherry ? repo.objects.commit(cherry) : null;
        const text = cleanMessage(repo.state("MERGE_MSG") ?? from?.message ?? "", "strip");
        const message = git.live ? yield* this.writeNew(repo.state("MERGE_MSG") ?? text) : text;
        const oid = makeCommit(repo, { tree: treeOf(repo, repo.stage().files()), parents: [repo.head!], message, author: from?.author });
        repo.refs.update("HEAD", oid, `${this.action} (continue): ${subjectOf(message)}`);
        git.out(commitNews(git, oid));
      }
    }
    repo.clearState(...COMMIT_STATES, "REBASE_HEAD", `${DIR}/amend`);
    return yield* this.run();
  }

  private *writeNew(text: string): Running<string> {
    const { repo, git } = this;
    const file = `${repo.gitDir}/COMMIT_EDITMSG`;
    const long = longStatus(repo, statusOf(repo), { paint: plain, hints: false, comment: "#", advice: false });
    repo.files.write(file, `${text.trimEnd()}\n\n# Please enter the commit message for your changes. Lines starting\n# with '#' will be ignored, and an empty message aborts the commit.\n#\n${long}`);
    yield* git.edit(file);
    const message = cleanMessage(repo.files.read(file) ?? "", "strip");
    if (!message) throw new Failed("Aborting commit due to empty commit message.\n");
    return message;
  }

  *skip(): Running<number> {
    undoJoin(this.repo);
    this.repo.clearState(...COMMIT_STATES, "REBASE_HEAD", `${DIR}/amend`);
    return yield* this.run();
  }

  /** The branch goes to where HEAD is, and HEAD goes back to the branch. */
  private *end(): Running<number> {
    const { repo, git } = this;
    const name = this.get("head-name");
    const onto = this.get("onto");
    const oid = repo.head!;
    const original = this.get("orig-head");
    if (name.startsWith("refs/")) {
      if (repo.refs.get(name) !== oid) repo.refs.update(name, oid, `${this.action} (finish): ${name} onto ${onto}`);
      repo.refs.setHead({ ref: name }, `${this.action} (finish): returning to ${name}`);
    }
    this.returnStash();
    if (!this.quiet) git.err(`${CLEAR}Successfully rebased and updated ${name.startsWith("refs/") ? name : "detached HEAD"}.\n`);
    yield* git.hook("post-rewrite", ["rebase"], `${original} ${oid}\n`);
    this.forget();
    return 0;
  }

  abort(): number {
    const { repo } = this;
    const [name, original] = [this.get("head-name"), this.get("orig-head")];
    undoJoin(repo, original);
    if (name.startsWith("refs/")) repo.refs.setHead({ ref: name }, `${this.action} (abort): returning to ${name}`);
    else repo.refs.setHead({ oid: original }, `${this.action} (abort): returning to ${original}`);
    this.returnStash();
    this.forget();
    return 0;
  }

  forget(): void {
    this.repo.clearState(DIR, "REBASE_HEAD", ...COMMIT_STATES);
  }

  returnStash(oid = this.get("autostash")): void {
    const { git, repo } = this;
    if (!oid) return;
    if (applyStash(git, readStash(repo, oid), { quiet: true })) git.err("Applied autostash.\n");
    else {
      undoJoin(repo);
      repo.refs.update("refs/stash", oid, "autostash");
      git.err("Applying autostash resulted in conflicts.\nYour changes are safe in the stash.\nYou can run \"git stash pop\" or \"git stash drop\" at any time.\n");
    }
  }

  /** Open the list in the editor. The ids are short there, as people read them. */
  *editSteps(note: string): Running<void> {
    const { repo, git } = this;
    const short = this.steps().map((s) => `${stepLine({ ...s, oid: s.oid && repo.short(s.oid) })}\n`).join("");
    this.put("git-rebase-todo", `${short}${note}`);
    yield* git.edit(`${repo.gitDir}/${DIR}/git-rebase-todo`, true);
    const text = repo.state(`${DIR}/git-rebase-todo`) ?? "";
    const { steps, problems } = parseSteps(repo, text);
    if (problems.length === 0) this.saveSteps(steps);
  }

  // ---- Starting ----------------------------------------------------------------------------

  *start(a: Args): Running<number> {
    const { repo, git } = this;
    const { config } = repo;
    const interactive = a.has("interactive");
    if (repo.stage().conflicts().length > 0) throw new Failed("error: cannot rebase: You have unstaged changes.\nerror: Please commit or stash them.\n");

    // ---- What goes where
    const words = [...a.words];
    let upstreamWord: string | null = null;
    if (!a.has("root")) {
      const given = words.shift();
      if (given !== undefined) upstreamWord = branchNamed(repo, given);
      else {
        const up = repo.branch ? upstreamOf(repo, repo.branch) : null;
        if (!repo.branch) throw new Failed("You are not currently on a branch.\nPlease specify which branch you want to rebase against.\nSee git-rebase(1) for details.\n\n    git rebase '<branch>'\n\n");
        if (!up?.ref) throw new Failed(`There is no tracking information for the current branch.\nPlease specify which branch you want to rebase against.\nSee git-rebase(1) for details.\n\n    git rebase '<branch>'\n\nIf you wish to set tracking information for this branch you can do so with:\n\n    git branch --set-upstream-to=<remote>/<branch> ${repo.branch}\n\n`);
        upstreamWord = up.ref.replace(/^refs\/(remotes|heads)\//, "");
      }
    }
    const upstream = upstreamWord === null ? null : tryCommit(repo, upstreamWord);
    if (upstreamWord !== null && !upstream) throw new Fatal(`invalid upstream '${upstreamWord}'`);
    const [target] = words;
    const branch = target === undefined ? repo.branch : localBranch(repo, target);
    const head = target === undefined ? repo.head : tryCommit(repo, target);
    if (!head) throw new Fatal(target === undefined ? "No such ref: HEAD" : `no such branch/commit '${target}'`);
    const ontoWord = a.text("onto") ?? (a.has("keep-base") ? null : upstreamWord);
    let onto = ontoWord === null ? null : tryCommit(repo, ontoWord);
    if (a.has("keep-base")) [onto] = mergeBases(repo, upstream!, head);
    if (a.text("onto") !== undefined && !onto) throw new Fatal(`Does not point to a valid commit '${a.text("onto")}'`);
    if (a.has("keep-base") && !onto) throw new Fatal(`'${upstreamWord}': need exactly one merge base with branch`);

    // ---- A clean place to work
    const unstaged = workChanges(repo).length > 0;
    const staged = stagedPaths(repo).length > 0;
    let saved: string | null = null;
    if (unstaged || staged) {
      if (!(a.has("autostash") || (!a.no("autostash") && config.bool("rebase.autostash")))) throw new Failed(`error: cannot rebase: ${unstaged ? "You have unstaged changes." : "Your index contains uncommitted changes."}\n${unstaged && staged ? "error: additionally, your index contains uncommitted changes.\n" : ""}error: Please commit or stash them.\n`);
      saved = makeStash(repo, "autostash")!.oid;
      git.err(`Created autostash: ${repo.short(saved)}\n`);
      moveTo(repo, repo.headFiles(), repo.headFiles(), { force: true, action: "reset" });
    }

    const execs = a.all("exec");
    const flat = !interactive && execs.length === 0 && !a.has("force-rebase", "no-ff", "root");
    // What the commits are taken from: with --root, only what the new base has is left out.
    const other = upstream ?? onto;
    const list = walk(repo, { include: [head], exclude: other ? [other] : [], order: "topo" }).map((w) => w.commit).filter((c) => c.parents.length < 2).reverse();
    const linear = onto !== null && mergeBases(repo, onto, head)[0] === onto && walk(repo, { include: [head], exclude: [onto] }).every((w) => w.commit.parents.length < 2);
    const nothing = linear && (!upstream || mergeBases(repo, upstream, head)[0] === onto);
    if (flat && nothing) {
      if (target !== undefined && branch !== repo.branch) this.goTo(head, branch, target);
      if (!a.has("quiet")) git.out(`${branch ? `Current branch ${branch}` : "HEAD"} is up to date.\n`);
      if (saved) this.returnStash(saved);
      return 0;
    }
    if (a.has("force-rebase", "no-ff") && !interactive && nothing && !a.has("quiet")) git.out(`${branch ? `Current branch ${branch}` : "HEAD"} is up to date, rebase forced.\n`);
    if (!(yield* git.hook("pre-rebase", [upstreamWord ?? "--root", ...(target ? [target] : [])])) && !a.has("no-verify")) throw new Fatal("The pre-rebase hook refused to rebase.");

    // Commits the other side already has, under another id.
    const theirs = other && !a.has("reapply-cherry-picks") ? walk(repo, { include: [other], exclude: [head] }).map((w) => changeId(repo, w.commit)) : [];
    const known = new Set(theirs);
    const skipped = list.filter((c) => known.has(changeId(repo, c)));
    if (skipped.length > 0) {
      git.err(skipped.map((c) => `warning: skipped previously applied commit ${repo.short(c.oid)}\n`).join(""));
      git.hint("skippedCherryPicks", 'use --reapply-cherry-picks to include skipped commits\nDisable this message with "git config advice.skippedCherryPicks false"');
    }
    let steps: Step[] = list.filter((c) => !skipped.includes(c)).map((c) => ({ verb: "pick", oid: c.oid, text: subjectOf(c.message) }));
    if (interactive && (a.has("autosquash") || (!a.no("autosquash") && config.bool("rebase.autosquash")))) steps = autosquash(repo, steps);
    if (execs.length > 0) steps = steps.flatMap((s, i) => (["squash", "fixup"].includes(steps[i + 1]?.verb) ? [s] : [s, ...execs.map((text): Step => ({ verb: "exec", text }))]));
    if (steps.length === 0) steps = [{ verb: "noop", text: "" }];

    // ---- Write it all down
    // From the very first commit: an empty one goes under it for a while.
    const root = onto ? null : repo.objects.write("commit", emptyRoot(repo));
    if (root) this.put("squash-onto", `${root}\n`);
    this.put("onto", `${onto ?? root}\n`);
    this.put("orig-head", `${head}\n`);
    this.put("head-name", `${branch ? `refs/heads/${branch}` : "detached HEAD"}\n`);
    this.put("interactive", "");
    if (a.has("quiet")) this.put("quiet", "");
    if (a.has("force-rebase", "no-ff")) this.put("force", "");
    if (saved) this.put("autostash", `${saved}\n`);
    const favor = a.all("strategy-option").pop();
    if (favor) this.put("strategy-option", favor);
    this.saveSteps(steps);
    if (interactive) {
      const range = upstream ? `${repo.short(upstream)}..${repo.short(head)}` : repo.short(head);
      try {
        yield* this.editSteps(HELP(range, repo.short((onto ?? root)!), steps.filter((s) => s.verb !== "noop").length));
      } catch (e) {
        if (!(e instanceof Failed)) throw e;
        this.drop();
        throw e;
      }
      if ((repo.state(`${DIR}/git-rebase-todo`) ?? "").split("\n").every((l) => !l.trim() || l.startsWith("#"))) {
        this.drop();
        throw new Failed("error: nothing to do\n");
      }
    }
    repo.setState("ORIG_HEAD", `${head}\n`);

    // Commits already in their place are not made again.
    let at = (onto ?? root)!;
    steps = this.steps();
    if (parseSteps(repo, repo.state(`${DIR}/git-rebase-todo`)!).problems.length === 0 && !this.has("force")) {
      while (steps.length > 0 && steps[0].verb === "pick" && repo.objects.commit(steps[0].oid!).parents[0] === at) {
        at = steps[0].oid!;
        repo.files.append(`${repo.gitDir}/${DIR}/done`, `${stepLine(steps.shift()!)}\n`);
      }
      this.saveSteps(steps);
    }
    try {
      moveTo(repo, repo.headFiles(), repo.filesOf(at), { action: "checkout" });
    } catch (e) {
      this.drop();
      if (e instanceof Failed) throw new Failed(`${e.text}error: could not detach HEAD\n`);
      throw e;
    }
    repo.refs.setHead({ oid: at }, `${this.action} (start): checkout ${ontoWord ?? at}`);
    return yield* this.run();
  }

  /** Give up before anything moved. */
  private drop(): void {
    const saved = this.get("autostash");
    this.forget();
    if (saved) this.returnStash(saved);
  }

  private goTo(oid: string, branch: string | null, word: string): void {
    const { repo } = this;
    const from = repo.branch ?? repo.head!;
    moveTo(repo, repo.headFiles(), repo.filesOf(oid), { action: "checkout" });
    repo.refs.setHead(branch ? { ref: `refs/heads/${branch}` } : { oid }, `${this.action} (start): checkout ${word}`, repo.refs.get(from) ?? repo.head!);
  }
}

const emptyRoot = (repo: Repo): string => {
  const who = repo.who("committer");
  const line = `${who.name} <${who.email}> ${who.time} ${who.zone}`;
  repo.objects.write("tree", "");
  return `tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904\nauthor ${line}\ncommitter ${line}\n\n`;
};

/** What a commit changes, apart from where: two with the same are the same change. */
const changeId = (repo: Repo, c: Commit): string =>
  patch(repo, compareFiles(repo.filesOf(c.parents[0] ?? null), repo.filesOf(c.oid)), { paint: plain, fullIndex: true }).split("\n").filter((l) => !/^(@@|index )/.test(l)).join("\n");

export const rebase: Sub = {
  name: "rebase",
  about: "Reapply commits on top of another base tip",
  usage: ["git rebase [-i] [options] [--exec <cmd>] [--onto <newbase> | --keep-base] [<upstream> [<branch>]]", "git rebase [-i] [options] [--exec <cmd>] [--onto <newbase>] --root [<branch>]", "git rebase --continue | --abort | --skip | --edit-todo"],
  options: [["--[no-]onto <revision>", "rebase onto given branch instead of upstream"], ["--[no-]keep-base", "use the merge-base of upstream and branch as the current base"], ["--no-verify", "allow pre-rebase hook to run"], ["-q, --[no-]quiet", "be quiet. implies --no-stat"], ["-f, --[no-]force-rebase", "cherry-pick all commits, even if unchanged"], ["--no-ff", "cherry-pick all commits, even if unchanged"], ["--continue", "continue"], ["--skip", "skip current patch and continue"], ["--abort", "abort and check out the original branch"], ["--quit", "abort but keep HEAD where it is"], ["--edit-todo", "edit the todo list during an interactive rebase"], ["--show-current-patch", "show the patch file being applied or merged"], ["-i, --interactive", "let the user edit the list of commits to rebase"], ["--[no-]autosquash", "move commits that begin with squash!/fixup! under -i"], ["--[no-]autostash", "automatically stash/stash pop before and after"], ["-x, --[no-]exec <exec>", "add exec lines after each commit of the editable list"], ["--[no-]root", "rebase all reachable commits up to the root(s)"], ["-X, --[no-]strategy-option <option>", "pass the argument through to the merge strategy"], ["--[no-]reapply-cherry-picks", "apply all changes, even those already present upstream"]],
  details: "The commits are made again with new ids, so do not rebase what others already have. In a conflict, the side called HEAD is the branch you are rebasing onto, and the other is your commit.",
  examples: [["git rebase main", "put this branch on top of main"], ["git rebase -i HEAD~3", "reorder, join, reword or drop the last three commits"], ["git rebase --continue", "after fixing a conflict and git add"], ["git rebase --onto main feature topic", "move topic from feature to main"], ["git rebase -i --autosquash main", "put the fixup! commits in their place"]],
  *run(a, git): Running<number | void> {
    const repo = git.toChange;
    const rebasing = new Rebase(git, repo);
    const how = a.latest("continue", "skip", "abort", "quit", "edit-todo", "show-current-patch");
    const state = rebaseState(repo);
    if (how) {
      if (!state) throw new Fatal("No rebase in progress?");
      if (how === "abort") return rebasing.abort();
      if (how === "quit") return rebasing.forget();
      if (how === "continue") return yield* rebasing.resume();
      if (how === "skip") return yield* rebasing.skip();
      if (how === "edit-todo") return yield* rebasing.editSteps(HELP("", repo.short(state.onto), state.todo.length).replace(/^\n# Rebase[^\n]*\n#\n/, "\n").replace(/# However[^]*$/, `# You are editing the todo file of an ongoing interactive rebase.\n# To continue rebase after editing, run:\n#     git rebase --continue\n#\n`));
      return yield* runGit(["show", "REBASE_HEAD"], git.session, git.io);
    }
    if (state) throw new Fatal(`It seems that there is already a rebase-merge directory, and\nI wonder if you are in the middle of another rebase.  If that is the\ncase, please try\n\tgit rebase (--continue | --abort | --skip)\nIf that is not the case, please\n\trm -fr "${repo.workTree && repo.gitDir === `${repo.workTree}/.git` ? ".git" : repo.gitDir}/rebase-merge"\nand run me again.  I am stopping in case you still have something\nvaluable there.\n`);
    repo.who("committer");
    return yield* rebasing.start(a);
  },
};
