/** The state of the working tree: what `git status` tells, in all its forms. */
import { compareFiles, FileChange, findRenames, pathOf, workChanges } from "./changes";
import { plural, quotePath, quoteSpaces } from "./errors";
import type { Paint } from "./patch";
import { fromPrefix, Ignore, Pathspec, untracked } from "./paths";
import { shortRef } from "./refs";
import { upstreamOf } from "./remotes";
import type { Repo } from "./repo";
import { tryCommit } from "./revision";
import type { Stage } from "./stage";
import { aheadBehind } from "./walk";

export interface Status {
  branch: string | null;
  /** There is a commit. */
  started: boolean;
  staged: FileChange[];
  unstaged: FileChange[];
  conflicts: { path: string; code: string }[];
  untracked: string[];
  ignored: string[];
}

/** AA, UU, DU...: who has the file in a conflict. */
const CODES = ["", "DD", "AU", "UD", "UA", "DU", "AA", "UU"];
const conflictCode = (stage: Stage, path: string) => {
  const [base, ours, theirs] = [1, 2, 3].map((n) => Number(stage.get(path, n) !== undefined));
  return CODES[base + ours * 2 + theirs * 4];
};
const LONG: Record<string, string> = { DD: "both deleted:", AU: "added by us:", UD: "deleted by them:", UA: "added by them:", DU: "deleted by us:", AA: "both added:", UU: "both modified:" };

export const statusOf = (repo: Repo, options: { spec?: Pathspec; untracked?: "no" | "normal" | "all"; ignored?: boolean; renames?: boolean } = {}): Status => {
  const stage = repo.stage();
  const { spec } = options;
  const conflicts = stage.conflicts().filter((p) => !spec || spec.matches(p));
  const inConflict = new Set(stage.conflicts());
  const free = (c: FileChange) => !inConflict.has(pathOf(c));
  const head = repo.headFiles();
  const index = new Map([...stage.files()].filter(([, e]) => !e.intent));
  let staged = compareFiles(head, index, { spec }).filter(free);
  if (options.renames ?? true) staged = findRenames(repo, staged);
  const others = options.untracked === "no" ? { files: [], ignored: [] } : untracked(repo, stage, { each: options.untracked === "all", ignored: options.ignored, spec, ignore: new Ignore(repo) });
  return {
    branch: repo.branch,
    started: repo.head !== null,
    staged,
    unstaged: workChanges(repo, stage, spec).filter(free),
    conflicts: conflicts.map((path) => ({ path, code: conflictCode(stage, path) })),
    untracked: others.files,
    ignored: others.ignored,
  };
};

export const isClean = (s: Status) => s.staged.length + s.unstaged.length + s.conflicts.length === 0;

// ---- The short form -----------------------------------------------------------------------

export const shortStatus = (s: Status, paint: Paint, show: (path: string) => string = (p) => p): string => {
  const rows = new Map<string, { x: string; y: string; from?: string }>();
  const row = (path: string) => rows.get(path) ?? rows.set(path, { x: " ", y: " " }).get(path)!;
  for (const c of s.staged) {
    row(pathOf(c)).x = c.status;
    if (c.status === "R") row(pathOf(c)).from = c.old!.path;
  }
  for (const c of s.unstaged) row(pathOf(c)).y = c.status;
  for (const { path, code } of s.conflicts) [row(path).x, row(path).y] = code;
  const name = (p: string) => quoteSpaces(show(p));
  const colours = (x: string, y: string, path: string) => (s.conflicts.some((c) => c.path === path) ? paint("status.unmerged", x + y) : (x === " " ? x : paint("status.added", x)) + (y === " " ? y : paint("status.changed", y)));
  const known = [...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, { x, y, from }]) => `${colours(x, y, path)} ${from ? `${name(from)} -> ` : ""}${name(path)}\n`);
  return known.join("") + s.untracked.map((p) => `${paint("status.untracked", "??")} ${name(p)}\n`).join("") + s.ignored.map((p) => `${paint("status.untracked", "!!")} ${name(p)}\n`).join("");
};

/** "## main...origin/main [ahead 1]" */
export const branchLine = (repo: Repo, paint: Paint): string => {
  const { branch } = repo;
  if (!branch) return `## ${paint("status.nobranch", "HEAD (no branch)")}\n`;
  let text = `## ${repo.head ? "" : "No commits yet on "}${paint("status.localbranch", branch)}`;
  const up = upstreamOf(repo, branch);
  if (up?.ref) {
    const theirs = repo.refs.get(up.ref);
    text += `...${paint("status.remotebranch", shortRef(up.ref))}`;
    if (!theirs) text += " [gone]";
    else if (repo.head) {
      const [ahead, behind] = aheadBehind(repo, repo.head, theirs);
      const parts = [ahead && `ahead ${paint("status.localbranch", String(ahead))}`, behind && `behind ${paint("status.remotebranch", String(behind))}`].filter(Boolean);
      if (parts.length > 0) text += ` [${parts.join(", ")}]`;
    }
  }
  return `${text}\n`;
};

// ---- The long form ---------------------------------------------------------------------------

/** "Your branch is ahead of 'origin/main' by 1 commit." and what to do about it. */
export const trackingText = (repo: Repo, branch: string, hints = true): string => {
  const up = upstreamOf(repo, branch);
  if (!up?.ref) return "";
  const name = shortRef(up.ref);
  const mine = repo.refs.get(`refs/heads/${branch}`);
  const theirs = repo.refs.get(up.ref);
  const hint = (text: string) => (hints ? `  (${text})\n` : "");
  if (!theirs) return `Your branch is based on '${name}', but the upstream is gone.\n${hint('use "git branch --unset-upstream" to fixup')}`;
  if (!mine) return "";
  const [ahead, behind] = aheadBehind(repo, mine, theirs);
  if (!ahead && !behind) return `Your branch is up to date with '${name}'.\n`;
  if (!behind) return `Your branch is ahead of '${name}' by ${ahead} ${plural(ahead, "commit")}.\n${hint('use "git push" to publish your local commits')}`;
  if (!ahead) return `Your branch is behind '${name}' by ${behind} ${plural(behind, "commit")}, and can be fast-forwarded.\n${hint('use "git pull" to update your local branch')}`;
  return `Your branch and '${name}' have diverged,\nand have ${ahead} and ${behind} different commits each, respectively.\n${hint('use "git pull" if you want to integrate the remote branch with yours')}`;
};

/** Where HEAD was put when it left the branches: "abc1234", or the name that was typed. */
export const detachedAt = (repo: Repo): { name: string; moved: boolean } | null => {
  const entry = repo.refs.history("HEAD").find((e) => /^checkout: moving from /.test(e.message));
  const to = entry?.message.match(/ to (\S+)$/)?.[1];
  if (!entry || !to) return null;
  const tag = [`refs/tags/${to}`, `refs/remotes/${to}`].some((r) => { const at = repo.refs.get(r); return at !== null && repo.objects.commitOf(at) === entry.oid; });
  return { name: tag ? to : repo.short(entry.oid), moved: repo.head !== entry.oid };
};

/** A commit of a todo list as `git status` shows it: with a short id. */
const todoLine = (repo: Repo, line: string) => line.replace(/^(\w+ (?:-[cC] )?)([0-9a-f]{7,40})\b/, (_, verb, oid) => verb + repo.short(tryCommit(repo, oid) ?? oid));

export interface RebaseState {
  dir: string;
  onto: string;
  branch: string | null;
  interactive: boolean;
  done: string[];
  todo: string[];
}
export const rebaseState = (repo: Repo): RebaseState | null => {
  const dir = "rebase-merge";
  const onto = repo.state(`${dir}/onto`)?.trim();
  if (!onto) return null;
  const list = (name: string) => (repo.state(`${dir}/${name}`) ?? "").split("\n").filter((l) => l && !l.startsWith("#"));
  const head = repo.state(`${dir}/head-name`)?.trim() ?? "";
  return { dir, onto, branch: head.startsWith("refs/heads/") ? head.slice(11) : null, interactive: repo.state(`${dir}/interactive`) !== null, done: list("done"), todo: list("git-rebase-todo") };
};

/** The merge, rebase or bisect that is half done, with the way on. */
const progress = (repo: Repo, s: Status, line: (text: string) => string, hints: boolean): string => {
  const hint = (text: string) => (hints ? line(`  (${text})`) : "");
  const conflicts = s.conflicts.length > 0;
  let out = "";
  const rebase = rebaseState(repo);
  if (rebase) {
    const { done, todo, interactive, branch, onto } = rebase;
    if (interactive) {
      if (done.length === 0) out += line("No commands done.");
      else {
        out += line(done.length === 1 ? `Last command done (1 command done):` : `Last commands done (${done.length} commands done):`);
        out += done.slice(-2).map((l) => line(`   ${todoLine(repo, l)}`)).join("");
        if (done.length > 2) out += hint(`see more in file ${repo.gitDir.endsWith("/.git") ? ".git" : repo.gitDir}/rebase-merge/done`);
      }
      if (todo.length === 0) out += line("No commands remaining.");
      else {
        out += line(todo.length === 1 ? "Next command to do (1 remaining command):" : `Next commands to do (${todo.length} remaining commands):`);
        out += todo.slice(0, 2).map((l) => line(`   ${todoLine(repo, l)}`)).join("");
        out += hint('use "git rebase --edit-todo" to view and edit');
      }
    }
    const what = branch ? ` branch '${branch}' on '${repo.short(onto)}'` : "";
    if (conflicts) {
      out += line(`You are currently rebasing${what}.`) + hint('fix conflicts and then run "git rebase --continue"') + hint('use "git rebase --skip" to skip this patch') + hint('use "git rebase --abort" to check out the original branch');
    } else if (repo.state("MERGE_MSG") !== null || !interactive) {
      out += line(`You are currently rebasing${what}.`) + hint('all conflicts fixed: run "git rebase --continue"');
    } else {
      out += line(`You are currently editing a commit while rebasing${what}.`);
      out += hint('use "git commit --amend" to amend the current commit') + hint('use "git rebase --continue" once you are satisfied with your changes');
    }
    return out + line("");
  }
  if (repo.state("MERGE_HEAD") !== null) {
    out += conflicts ? line("You have unmerged paths.") + hint('fix conflicts and run "git commit"') + hint('use "git merge --abort" to abort the merge') : line("All conflicts fixed but you are still merging.") + hint('use "git commit" to conclude merge');
    return out + line("");
  }
  for (const [file, verb, doing] of [["CHERRY_PICK_HEAD", "cherry-pick", "cherry-picking"], ["REVERT_HEAD", "revert", "reverting"]] as const) {
    const oid = repo.state(file)?.trim();
    if (oid) {
      out += line(`You are currently ${doing} commit ${repo.short(oid)}.`);
      out += hint(conflicts ? `fix conflicts and run "git ${verb} --continue"` : `all conflicts fixed: run "git ${verb} --continue"`);
      out += hint(`use "git ${verb} --skip" to skip this patch`) + hint(`use "git ${verb} --abort" to cancel the ${verb} operation`) + line("");
    }
  }
  const start = repo.state("BISECT_START")?.trim();
  if (start) out += line(`You are currently bisecting, started from branch '${start}'.`) + hint('use "git bisect reset" to get back to the original branch') + line("");
  return out;
};

export interface LongOptions {
  paint: Paint;
  hints?: boolean;
  /** Before every line, for the text of a commit message. */
  comment?: string;
  prefix?: string;
  untracked?: "no" | "normal" | "all";
  amending?: boolean;
  /** For a commit that could not be made. */
  committing?: boolean;
  /** Whether the end says what to do next; the text of a message does not. */
  advice?: boolean;
}

export const longStatus = (repo: Repo, s: Status, o: LongOptions): string => {
  const { paint, hints = true, comment = "", prefix = "" } = o;
  const line = (text: string) => (comment ? (text === "" ? `${comment}\n` : `${comment}${text.startsWith("\t") ? "" : " "}${text}\n`) : `${text}\n`);
  const hint = (text: string) => (hints ? line(`  (${text})`) : "");
  const show = (path: string) => quotePath(fromPrefix(path, prefix));
  const rebase = rebaseState(repo);

  let out = "";
  if (s.branch) out += line(`On branch ${s.branch}`);
  else if (rebase) out += line(`${paint("status.nobranch", `${rebase.interactive ? "interactive rebase" : "rebase"} in progress; onto `)}${repo.short(rebase.onto)}`);
  else {
    const at = detachedAt(repo);
    out += at ? line(`${paint("status.nobranch", at.moved ? "HEAD detached from " : "HEAD detached at ")}${at.name}`) : line("Not currently on any branch.");
  }
  if (s.branch) {
    const tracking = trackingText(repo, s.branch, hints);
    if (tracking) out += tracking.trimEnd().split("\n").map(line).join("") + line("");
  }
  out += progress(repo, s, line, hints);
  if (!s.started && !o.amending) out += line("") + line(comment || o.committing ? "Initial commit" : "No commits yet") + line("");

  const LABELS: Record<string, string> = { A: "new file:", M: "modified:", D: "deleted:", R: "renamed:", C: "copied:", T: "typechange:" };
  const change = (slot: string) => (c: FileChange) => line(`\t${paint(slot, `${LABELS[c.status].padEnd(12)}${c.status === "R" || c.status === "C" ? `${show(c.old!.path)} -> ` : ""}${show(pathOf(c))}`)}`);
  // Taking something out of a merge that is half done is not what git would advise.
  const joining = repo.state("MERGE_HEAD") !== null || (repo.state("CHERRY_PICK_HEAD") !== null && !rebase);
  const unstage = joining ? "" : hint(s.started ? 'use "git restore --staged <file>..." to unstage' : 'use "git rm --cached <file>..." to unstage');
  if (s.staged.length > 0) {
    out += line("Changes to be committed:");
    out += unstage;
    out += s.staged.map(change("status.added")).join("") + line("");
  }
  if (s.conflicts.length > 0) {
    const codes = s.conflicts.map((c) => c.code);
    const deleted = codes.some((c) => c === "UD" || c === "DU");
    const both = codes.includes("DD");
    out += line("Unmerged paths:");
    out += unstage;
    const others = codes.some((c) => !["UD", "DU", "DD"].includes(c));
    out += hint(both && !deleted && !others ? 'use "git rm <file>..." to mark resolution' : deleted || both ? 'use "git add/rm <file>..." as appropriate to mark resolution' : 'use "git add <file>..." to mark resolution');
    out += s.conflicts.map((c) => line(`\t${paint("status.unmerged", `${LONG[c.code].padEnd(17)}${show(c.path)}`)}`)).join("") + line("");
  }
  if (s.unstaged.length > 0) {
    out += line("Changes not staged for commit:");
    out += hint(s.unstaged.some((c) => c.status === "D") ? 'use "git add/rm <file>..." to update what will be committed' : 'use "git add <file>..." to update what will be committed');
    out += hint('use "git restore <file>..." to discard changes in working directory');
    out += s.unstaged.map(change("status.changed")).join("") + line("");
  }
  const others = (title: string, verb: string, paths: string[]) => (paths.length === 0 ? "" : line(title) + hint(`use "git ${verb} <file>..." to include in what will be committed`) + paths.map((p) => line(`\t${paint("status.untracked", show(p))}`)).join("") + line(""));
  out += others("Untracked files:", "add", s.untracked) + others("Ignored files:", "add -f", s.ignored);
  if (o.untracked === "no" && s.staged.length > 0 && hints) out += line(`Untracked files not listed (use -u option to show untracked files)`);

  if (o.advice === false || s.staged.length > 0) return out;
  const add = (text: string) => (hints ? ` (${text})` : "");
  if (o.amending) return `${out}No changes\n`;
  if (s.unstaged.length + s.conflicts.length > 0) return `${out}no changes added to commit${add('use "git add" and/or "git commit -a"')}\n`;
  if (s.untracked.length > 0) return `${out}nothing added to commit but untracked files present${add('use "git add" to track')}\n`;
  if (!s.started) return `${out}nothing to commit${add('create/copy files and use "git add" to track')}\n`;
  if (o.untracked === "no") return `${out}nothing to commit${add("use -u to show untracked files")}\n`;
  return `${out}nothing to commit, working tree clean\n`;
};
