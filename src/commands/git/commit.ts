/** git commit, and what other commands need to make a commit of their own. */
import { compareFiles, findRenames, workChanges } from "@/lib/git/changes";
import { formatDate, parseDate } from "@/lib/git/dates";
import { Failed, Fatal } from "@/lib/git/errors";
import { Cleanup, cleanMessage, SCISSORS, withTrailer } from "@/lib/git/message";
import { commitBody, Commit, Ident } from "@/lib/git/objects";
import { countChanges, patch, shortStat, summary } from "@/lib/git/patch";
import { Pathspec } from "@/lib/git/paths";
import { subjectOf } from "@/lib/git/pretty";
import type { Repo } from "@/lib/git/repo";
import { revision } from "@/lib/git/revision";
import { rebaseState, longStatus, shortStatus, branchLine, statusOf } from "@/lib/git/status";
import type { FileMap, Stage } from "@/lib/git/stage";
import { writeTree } from "@/lib/git/stage";
import { walkFrom } from "@/lib/git/walk";
import type { Running } from "@/lib/process";
import type { Git, Sub } from "./context";
import type { Args } from "./options";
import { pick, stagePicked } from "./pick";
import { untrackedMode } from "./work";

export const plain = (_: string, text: string) => text;

/** Store a commit and return its id. */
export const makeCommit = (repo: Repo, c: { tree: string; parents: string[]; message: string; author?: Ident; committer?: Ident }): string => {
  const author = c.author ?? repo.who("author");
  return repo.objects.write("commit", commitBody({ ...c, author, committer: c.committer ?? repo.who("committer") }));
};

/** "[main 1a2b3c4] Subject", and what changed: the news of a commit. */
export const commitNews = (git: Git, oid: string, options: { date?: boolean } = {}): string => {
  const { repo } = git;
  const c = repo.objects.commit(oid);
  const where = repo.branch ?? "detached HEAD";
  let text = `[${where}${c.parents.length === 0 ? " (root-commit)" : ""} ${repo.short(oid)}] ${subjectOf(c.message)}\n`;
  if (c.author.name !== c.committer.name || c.author.email !== c.committer.email) text += ` Author: ${c.author.name} <${c.author.email}>\n`;
  if (options.date) text += ` Date: ${formatDate(c.author)}\n`;
  if (c.parents.length > 1) return text;
  const changes = findRenames(repo, compareFiles(repo.filesOf(c.parents[0] ?? null), repo.filesOf(oid)));
  return changes.length === 0 ? text : text + shortStat(countChanges(repo, changes, { paint: plain })) + summary(changes);
};

const HELP = (how: Cleanup) => `# Please enter the commit message for your changes. Lines starting\n# with '#' will be ${how === "strip" ? "ignored" : "kept; you may remove them yourself if you want to"}, and an empty message aborts the commit.\n`;

export const unmergedStop = (git: Git, verb: string): Failed => {
  git.err(`error: ${verb} is not possible because you have unmerged files.\n`);
  git.hint("resolveConflict", "Fix them up in the work tree, and then use 'git add/rm <file>'\nas appropriate to mark resolution and make a commit.");
  return new Fatal("Exiting because of an unresolved conflict.") as unknown as Failed;
};

const authorFrom = (repo: Repo, given: string, date: Ident): Ident => {
  const m = given.match(/^(.*?)\s*<([^>]*)>\s*$/);
  if (m) return { ...date, name: m[1], email: m[2] };
  const found = repo.head && [...walkFrom(repo, [repo.head])].map((o) => repo.objects.commit(o).author).find((a) => `${a.name} <${a.email}>`.toLowerCase().includes(given.toLowerCase()));
  if (!found) throw new Fatal(`--author '${given}' is not 'Name <email>' and matches no existing author`);
  return { ...date, name: found.name, email: found.email };
};

const dateFrom = (git: Git, given: string): Pick<Ident, "time" | "zone"> => {
  const date = given === "now" ? null : parseDate(given, git.env.TZ);
  if (!date && given !== "now") throw new Fatal(`invalid date format: ${given}`);
  return date ?? git.repo.who("committer", false);
};

export const COMMIT_STATES = ["MERGE_HEAD", "MERGE_MODE", "MERGE_MSG", "CHERRY_PICK_HEAD", "REVERT_HEAD", "SQUASH_MSG", "AUTO_MERGE"];

/** What `git commit -a` does first: the index takes every tracked file as it is. */
const stageTracked = (repo: Repo, stage: Stage, spec?: Pathspec): void => {
  for (const c of workChanges(repo, stage, spec)) {
    const path = (c.new ?? c.old)!.path;
    if (c.new) stage.add(path, repo.storeFile(path)!);
    else stage.remove(path);
  }
  for (const path of stage.conflicts()) {
    if (spec && !spec.matches(path)) continue;
    const file = repo.storeFile(path);
    if (file) stage.add(path, file);
    else stage.remove(path);
  }
};

export const commit: Sub = {
  name: "commit",
  about: "Record changes to the repository",
  usage: ["git commit [-a | --patch] [-s] [-v] [-u<mode>] [--amend]\n                  [--dry-run] [(-c | -C | --squash | --fixup) <commit>]\n                  [-F <file> | -m <msg>] [--reset-author] [--allow-empty]\n                  [--allow-empty-message] [--no-verify] [-e] [--author=<author>]\n                  [--date=<date>] [--cleanup=<mode>] [-i | -o]\n                  [(--trailer <token>[(=|:)<value>])...] [--] [<pathspec>...]"],
  options: [
    ["-q, --[no-]quiet", "suppress summary after successful commit"], ["-v, --[no-]verbose", "show diff in commit message template"],
    [],
    ["Commit message options"],
    ["-F, --[no-]file <file>", "read message from file"], ["--[no-]author <author>", "override author for commit"], ["--[no-]date <date>", "override date for commit"], ["-m, --[no-]message <message>", "commit message"], ["-c, --[no-]reedit-message <commit>", "reuse and edit message from specified commit"], ["-C, --[no-]reuse-message <commit>", "reuse message from specified commit"], ["--[no-]fixup <commit>", "use autosquash formatted message to fixup specified commit"], ["--[no-]squash <commit>", "use autosquash formatted message to squash specified commit"], ["--[no-]reset-author", "the commit is authored by me now (used with -C/-c/--amend)"], ["--trailer <trailer>", "add custom trailer(s)"], ["-s, --[no-]signoff", "add a Signed-off-by trailer"], ["-t, --[no-]template <file>", "use specified template file"], ["-e, --[no-]edit", "force edit of commit"], ["--[no-]cleanup <mode>", "how to strip spaces and #comments from message"],
    [],
    ["Commit contents options"],
    ["-a, --[no-]all", "commit all changed files"], ["-i, --[no-]include", "add specified files to index for commit"], ["-p, --[no-]patch", "interactively add changes"], ["-o, --[no-]only", "commit only specified files"], ["-n, --no-verify", "bypass pre-commit and commit-msg hooks"], ["--[no-]dry-run", "show what would be committed"], ["--[no-]short", "show status concisely"], ["--[no-]branch", "show branch information"], ["--[no-]porcelain", "machine-readable output"], ["--[no-]long", "show status in long format (default)"], ["--[no-]amend", "amend previous commit"], ["--[no-]allow-empty", "ok to record an empty change"], ["--[no-]allow-empty-message", "ok to record a change with an empty message"], ["-u, --[no-]untracked-files[=<mode>]", "show untracked files, optional modes: all, normal, no. (Default: all)"],
  ],
  examples: [["git commit -m 'Fix the total'", "with its message on the line"], ["git commit", "write the message in your editor"], ["git commit -am 'Update prices'", "every tracked file, without git add"], ["git commit --amend --no-edit", "add what is staged to the last commit"], ["git commit --fixup HEAD~2", "a correction for rebase --autosquash"]],
  *run(a, git): Running<number | void> {
    const repo = git.toChange;
    const { objects, refs } = repo;
    const amend = a.has("amend");
    const head = repo.head;
    if (amend && !head) throw new Fatal("You have nothing to amend.");
    const mergeHeads = (repo.state("MERGE_HEAD") ?? "").split("\n").filter(Boolean);
    const cherry = repo.state("CHERRY_PICK_HEAD")?.trim();
    if (amend && mergeHeads.length > 0) throw new Fatal("You are in the middle of a merge -- cannot amend.");
    if (amend && cherry && !rebaseState(repo)) throw new Fatal("You are in the middle of a cherry-pick -- cannot amend.");
    const sources = ["file", "reuse-message", "reedit-message", "message"].filter((n) => (n === "message" ? false : a.has(n)));
    if (sources.length > 1) throw new Fatal(`options '-C' and '${{ file: "-F", "reedit-message": "-c" }[sources[0]] ?? "-C"}' cannot be used together`);
    if (a.has("message") && sources.length > 0 && !a.has("fixup")) throw new Fatal(`options '-m' and '${{ file: "-F", "reuse-message": "-C", "reedit-message": "-c" }[sources[0]]}' cannot be used together`);
    if (a.words.length > 0 && a.has("all")) throw new Fatal(`paths '${a.words[0]} ...' with -a does not make sense`);

    const messageFile = a.text("file");
    if (messageFile !== undefined && messageFile !== "-") readMessage(git, messageFile);

    // ---- What goes in it
    let stage = repo.stage();
    const mode = untrackedMode(a.has("untracked-files") ? a.text("untracked-files") ?? "all" : undefined, repo.config.get("status.showuntrackedfiles"));
    if (a.has("patch")) {
      stagePicked(git, yield* pick(git, workChanges(repo, stage, a.words.length > 0 ? new Pathspec(repo, a.words) : undefined), "add"));
      stage = repo.stage();
    } else if (a.has("all")) stageTracked(repo, stage);
    else if (a.words.length > 0) {
      const spec = new Pathspec(repo, a.words);
      const known = new Set([...stage.names(), ...repo.headFiles().keys()]);
      const lost = spec.unmatched(known);
      if (lost.length > 0) throw new Failed(lost.map((w) => `error: pathspec '${w}' did not match any file(s) known to git\n`).join(""));
      if (!a.has("include")) {
        if (mergeHeads.length > 0) throw new Fatal("cannot do a partial commit during a merge.");
        // Only these files: the others stay as they are in the index, for later.
        stageTracked(repo, stage, spec);
      } else stageTracked(repo, stage, spec);
    }
    const only = a.words.length > 0 && !a.has("include", "patch");
    if (stage.conflicts().length > 0) {
      git.out(stage.conflicts().map((p) => `U\t${p}\n`).join(""));
      throw unmergedStop(git, "Committing");
    }
    const contents = (): FileMap => {
      const files = new Map([...stage.files()].filter(([, e]) => !e.intent));
      if (!only) return files;
      const spec = new Pathspec(repo, a.words);
      const base = repo.headFiles();
      for (const path of new Set([...base.keys(), ...files.keys()])) {
        if (!spec.matches(path)) continue;
        const e = files.get(path);
        if (e) base.set(path, e);
        else base.delete(path);
      }
      return base;
    };

    if (!a.has("no-verify") && !a.has("dry-run")) {
      if (a.has("all") || a.words.length > 0) repo.saveStage(stage);
      if (!(yield* git.hook("pre-commit"))) return 1;
      stage = repo.stage();
    }

    const base = amend ? objects.commit(head!).parents[0] ?? null : head;
    const files = contents();
    const tree = writeTree(objects, files);
    const parents = amend ? objects.commit(head!).parents : [...(head ? [head] : []), ...mergeHeads];
    const same = parents.length < 2 && tree === (base ? objects.commit(base).tree : "4b825dc642cb6eb9a060e54bf8d69288fbee4904");

    /** Status as if the commit were about to be made. */
    const state = () => {
      const s = statusOf(repo, { untracked: mode });
      const from = base ? repo.filesOf(base) : new Map();
      return { ...s, started: amend ? true : s.started, staged: findRenames(repo, compareFiles(from, files)), unstaged: only ? s.unstaged : workChanges(repo, stage) };
    };
    if (a.has("dry-run", "short", "porcelain", "long")) {
      const s = state();
      if (a.has("short", "porcelain")) git.out((a.has("branch") ? branchLine(repo, git.paint) : "") + shortStatus(s, a.has("porcelain") ? plain : git.paint));
      else git.out(longStatus(repo, s, { paint: git.paint, prefix: repo.prefix, untracked: mode, committing: true }));
      return s.staged.length > 0 || parents.length > 1 ? 0 : 1;
    }
    if (same && !a.has("allow-empty") && !(amend && head && parents.length === 0)) {
      const s = state();
      if (cherry) {
        git.out(longStatus(repo, s, { paint: git.paint, prefix: repo.prefix, untracked: mode, committing: true }));
        git.err("The previous cherry-pick is now empty, possibly due to conflict resolution.\nIf you wish to commit it anyway, use:\n\n    git commit --allow-empty\n\nOtherwise, please use 'git cherry-pick --skip'\n");
        return 1;
      }
      git.out(longStatus(repo, s, { paint: git.paint, prefix: repo.prefix, untracked: mode, committing: true, amending: amend }));
      if (amend) git.err('You asked to amend the most recent commit, but doing so would make\nit empty. You can repeat your command with --allow-empty, or you can\nremove the commit entirely with "git reset HEAD^".\n');
      return 1;
    }

    // ---- Who and when
    const reused = a.text("reuse-message") ?? a.text("reedit-message");
    const model: Commit | null = reused !== undefined ? objects.commit(lookUp(repo, reused)) : amend ? objects.commit(head!) : cherry && objects.has(cherry) ? objects.commit(cherry) : null;
    const keeps = model && !a.has("reset-author");
    let author = keeps ? model.author : repo.who("author");
    if (a.text("author") !== undefined) author = authorFrom(repo, a.text("author")!, author);
    if (a.text("date") !== undefined) author = { ...author, ...dateFrom(git, a.text("date")!) };
    repo.who("committer");
    const dated = Boolean(keeps) || a.has("date");

    // ---- What it says
    const given = yield* messageGiven(git, a, model, amend);
    const cleanup = (a.text("cleanup") ?? repo.config.get("commit.cleanup") ?? "default") as Cleanup | "default";
    const file = `${repo.gitDir}/COMMIT_EDITMSG`;
    let text = given.text;
    if (a.has("signoff")) text = withTrailer(text, `Signed-off-by: ${identName(repo)}`);
    for (const t of a.all("trailer")) text = withTrailer(text.trim() ? text : "\n", t.replace(/^([\w-]+)[=:]\s*/, "$1: "));
    const edits = !a.no("edit") && (a.has("edit") || given.edit);
    const how: Cleanup = cleanup === "default" ? (edits ? "strip" : "whitespace") : cleanup === "scissors" && !edits ? "whitespace" : cleanup;
    if (edits) {
      const s = state();
      const about = [
        ...(author.name !== repo.who("committer").name || author.email !== repo.who("committer").email ? [`Author:    ${author.name} <${author.email}>`] : []),
        ...(dated ? [`Date:      ${formatDate(author)}`] : []),
      ];
      const long = longStatus(repo, s, { paint: plain, hints: false, comment: "#", prefix: repo.prefix, untracked: mode, advice: false });
      const kind = mergeHeads.length > 0 ? "merge" : cherry && !rebaseState(repo) ? "cherry-pick" : null;
      const middle = kind ? `#\n# It looks like you may be committing a ${kind}.\n# If this is not correct, please run\n#\tgit update-ref -d ${kind === "merge" ? "MERGE_HEAD" : "CHERRY_PICK_HEAD"}\n# and try again.\n\n` : "";
      const lines = `\n${middle}${HELP(how)}#\n${about.length > 0 ? about.map((l) => `# ${l}\n`).join("") + "#\n" : ""}${long}`;
      const shown = a.has("verbose") || repo.config.bool("commit.verbose") ? `${SCISSORS}\n# Do not modify or remove the line above.\n# Everything below it will be ignored.\n${patch(repo, s.staged, { paint: plain })}` : "";
      repo.files.write(file, `${text && !text.endsWith("\n") ? `${text}\n` : text}${lines}${shown}`);
    } else repo.files.write(file, text && !text.endsWith("\n") ? `${text}\n` : text);
    if (!(yield* git.hook("prepare-commit-msg", [".git/COMMIT_EDITMSG", ...(a.has("message", "file") ? ["message"] : mergeHeads.length > 0 ? ["merge"] : model ? ["commit", ...(amend ? ["HEAD"] : [])] : [])]))) return 1;
    if (edits) {
      try {
        yield* git.edit(file);
      } catch (e) {
        if (e instanceof Failed && /editor/.test(e.text)) throw new Failed(`${e.text}Please supply the message using either -m or -F option.\n`);
        throw e;
      }
    }
    if (!a.has("no-verify") && !(yield* git.hook("commit-msg", [".git/COMMIT_EDITMSG"]))) return 1;
    const message = cleanMessage(repo.files.read(file) ?? "", how);
    if (!message && !a.has("allow-empty-message")) throw new Failed("Aborting commit due to empty commit message.\n");
    if (given.template !== undefined && edits && message === cleanMessage(given.template, how)) throw new Failed("Aborting commit; you did not edit the message.\n");

    // ---- And there it is
    const oid = makeCommit(repo, { tree, parents, message, author });
    const verb = amend ? "commit (amend)" : !head ? "commit (initial)" : mergeHeads.length > 0 ? "commit (merge)" : cherry && !rebaseState(repo) ? "commit (cherry-pick)" : "commit";
    refs.update("HEAD", oid, `${verb}: ${message.split("\n")[0]}`);
    repo.saveStage(stage);
    repo.clearState(...COMMIT_STATES);
    yield* git.hook("post-commit");
    if (amend) yield* git.hook("post-rewrite", ["amend"], `${head} ${oid}\n`);
    if (!a.has("quiet")) git.out(commitNews(git, oid, { date: dated }));
  },
};

const lookUp = (repo: Repo, word: string): string => {
  let oid: string | null = null;
  try {
    oid = repo.objects.commitOf(revision(repo, word));
  } catch (e) {
    if (!(e instanceof Fatal)) throw e;
  }
  if (!oid) throw new Fatal(`could not lookup commit ${word}`);
  return oid;
};

const readMessage = ({ session }: Git, file: string): string => {
  const read = session.readForRedirect(file);
  if ("error" in read) throw new Fatal(`could not read log file '${file}': ${read.error}`);
  return read.content;
};

const identName = (repo: Repo) => {
  const who = repo.who("committer");
  return `${who.name} <${who.email}>`;
};

/** The text a message starts from, and whether the user is to edit it. */
function* messageGiven(git: Git, a: Args, model: Commit | null, amend: boolean): Running<{ text: string; edit: boolean; template?: string }> {
  const { repo, session } = git;
  const typed = a.all("message").join("\n\n");
  for (const kind of ["fixup", "squash"] as const) {
    const target = a.text(kind);
    if (target === undefined) continue;
    const subject = subjectOf(repo.objects.commit(lookUp(repo, target)).message);
    return { text: `${kind}! ${subject}\n${typed ? `\n${typed}` : ""}`, edit: kind === "squash" && !a.has("message") };
  }
  if (a.has("message")) return { text: typed, edit: false };
  const file = a.text("file");
  if (file === "-") return { text: git.io.in?.rest() ?? (yield* git.io.interpreter.typed()), edit: false };
  if (file !== undefined) return { text: readMessage(git, file), edit: false };
  if (model && (a.has("reuse-message", "reedit-message") || amend)) return { text: model.message, edit: !a.has("reuse-message") };
  const waiting = repo.state("MERGE_MSG");
  const squash = repo.state("SQUASH_MSG");
  if (waiting !== null) return { text: (squash ?? "") + waiting, edit: true };
  if (squash !== null) return { text: squash, edit: true };
  const template = a.text("template") ?? repo.config.get("commit.template");
  if (template !== undefined) {
    const read = session.readForRedirect(template);
    if ("error" in read) throw new Fatal(`could not read '${template}': ${read.error}`);
    return { text: read.content, edit: true, template: read.content };
  }
  return { text: "", edit: true };
}
