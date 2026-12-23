/** git stash: put changes away, and bring them back. */
import { compareFiles } from "@/lib/git/changes";
import { Failed, Fatal } from "@/lib/git/errors";
import { mergeFiles, treeOf } from "@/lib/git/mergeTrees";
import { Pathspec, untracked } from "@/lib/git/paths";
import { subjectOf } from "@/lib/git/pretty";
import type { Repo } from "@/lib/git/repo";
import { longStatus, statusOf } from "@/lib/git/status";
import type { FileMap } from "@/lib/git/stage";
import { moveTo, removeWork, writeWork } from "@/lib/git/worktree";
import type { Running } from "@/lib/process";
import { makeCommit } from "./commit";
import type { Git, Sub } from "./context";
import { trackedNow } from "./diff";
import { DIFF_OPTIONS, changesBetween, diffView, drawChanges } from "./diffOptions";
import { LIMIT_OPTIONS, LOOK_OPTIONS, showReflog } from "./log";
import type { Args, Row } from "./options";
import { parseArgs, usageText } from "./options";
import { pick } from "./pick";
import { switchTo } from "./checkout";

const STASH = "refs/stash";

export interface Stashed {
  oid: string;
  base: FileMap;
  index: FileMap;
  work: FileMap;
  others: FileMap | null;
  baseOid: string;
}

const PUSH: Row[] = [["-k, --[no-]keep-index", "keep index"], ["-S, --[no-]staged", "stash staged changes only"], ["-p, --[no-]patch", "stash in patch mode"], ["-q, --[no-]quiet", "quiet mode"], ["-u, --[no-]include-untracked", "include untracked files in stash"], ["-a, --[no-]all", "include ignore files"], ["-m, --[no-]message <message>", "stash message"]];

const plainEntries = (files: FileMap): FileMap => new Map([...files].filter(([, e]) => !e.intent).map(([p, e]) => [p, { mode: e.mode, oid: e.oid }]));

/** Make the commit a stash is. Null when there is nothing to put away. */
export const makeStash = (repo: Repo, message: string | null, o: { spec?: Pathspec; others?: "untracked" | "all"; staged?: boolean; work?: FileMap } = {}): Stashed | null => {
  const head = repo.head!;
  const base = repo.headFiles();
  const wanted = (path: string) => !o.spec || o.spec.matches(path);
  const index = plainEntries(repo.stage().files());
  const now = o.work ?? (o.staged ? index : trackedNow(repo));
  for (const path of now.keys()) if (!o.staged && !o.work) repo.storeFile(path);
  const work: FileMap = new Map(o.work ?? index);
  if (!o.work) {
    for (const path of new Set([...base.keys(), ...now.keys()])) {
      if (!wanted(path)) continue;
      const e = now.get(path);
      if (e) work.set(path, e);
      else work.delete(path);
    }
  }
  const found = o.others ? untracked(repo, repo.stage(), { each: true, spec: o.spec, ignored: o.others === "all" }) : { files: [], ignored: [] };
  const others: FileMap = new Map([...found.files, ...found.ignored].filter((p) => !p.endsWith("/")).map((p) => [p, repo.storeFile(p)!]));
  if (compareFiles(base, work).length === 0 && compareFiles(base, index, { spec: o.spec }).length === 0 && others.size === 0) return null;

  const who = repo.who("author", false);
  const about = `${repo.branch ?? "(no branch)"}: ${repo.short(head)} ${subjectOf(repo.objects.commit(head).message)}`;
  const make = (files: FileMap, parents: string[], text: string) => makeCommit(repo, { tree: treeOf(repo, files), parents, message: text, author: who, committer: repo.who("committer", false) });
  const indexed = make(index, [head], `index on ${about}\n`);
  const extra = others.size > 0 ? make(others, [], `untracked files on ${about}\n`) : null;
  const text = message === null ? `WIP on ${about}` : `On ${repo.branch ?? "(no branch)"}: ${message}`;
  const oid = make(work, [head, indexed, ...(extra ? [extra] : [])], text);
  return { oid, base, index, work, others: extra ? others : null, baseOid: head };
};

export const stashMessage = (repo: Repo, oid: string) => repo.objects.commit(oid).message.replace(/\n$/, "");

const push = function* (git: Git, a: Args, words: string[]): Running<number> {
  const repo = git.toChange;
  if (!repo.head) throw new Failed("You do not have the initial commit yet\n");
  if (repo.stage().conflicts().length > 0) {
    git.out(repo.stage().conflicts().map((p) => `${p}: needs merge\n`).join(""));
    return 1;
  }
  const spec = words.length > 0 ? new Pathspec(repo, words) : undefined;
  const others = a.has("all") ? "all" : a.has("include-untracked") ? "untracked" : undefined;
  if (spec && !others) {
    const lost = spec.unmatched([...repo.stage().names(), ...repo.headFiles().keys()]);
    if (lost.length > 0) throw new Failed(`${lost.map((w) => `error: pathspec ':(,prefix:0)${w}' did not match any file(s) known to git\n`).join("")}Did you forget to 'git add'?\n`);
  }
  const message = a.text("message") ?? null;
  const said = (oid: string) => {
    repo.refs.update(STASH, oid, stashMessage(repo, oid));
    if (!a.has("quiet")) git.out(`Saved working directory and index state ${stashMessage(repo, oid)}\n`);
  };

  if (a.has("patch")) {
    const now = trackedNow(repo, spec);
    for (const path of now.keys()) repo.storeFile(path);
    const changes = compareFiles(repo.headFiles(), now, { spec, work: true }).filter((c) => c.old);
    if (changes.length === 0) {
      git.err("No local changes to save\n");
      return 1;
    }
    const work = repo.headFiles();
    const kept = new Map<string, { text: string; mode: string }>();
    for (const p of yield* pick(git, changes, "stash")) {
      const path = (p.change.new ?? p.change.old)!.path;
      if (p.gone) work.delete(path);
      else work.set(path, { mode: p.mode, oid: repo.objects.write("blob", p.text) });
      // What was not chosen stays in the file.
      const [base, chosen, mine] = [repo.headFiles().get(path), work.get(path), now.get(path)];
      const rest = mergeFiles(repo, new Map(chosen && [[path, chosen]]), new Map(base && [[path, base]]), new Map(mine && [[path, mine]]), { labels: { ours: "", theirs: "" }, favor: "theirs" }).files.get(path);
      kept.set(path, { text: rest ? repo.objects.blob(rest.oid) : "", mode: rest?.mode ?? "100644" });
    }
    if (kept.size === 0) {
      git.err("No changes selected\n");
      return 1;
    }
    const made = makeStash(repo, message, { work })!;
    said(made.oid);
    for (const [path, { text, mode }] of kept) writeWork(repo, path, { mode, oid: "" }, text);
    return 0;
  }

  const made = makeStash(repo, message, { spec, others, staged: a.has("staged") });
  if (!made) {
    if (!a.has("quiet")) git.out("No local changes to save\n");
    return 0;
  }
  said(made.oid);

  // ---- And the files go back to the last commit
  const stage = repo.stage();
  const wanted = (path: string) => !spec || spec.matches(path);
  const keep = a.has("keep-index");
  for (const path of new Set([...made.base.keys(), ...stage.names()])) {
    if (!wanted(path)) continue;
    const goal = keep ? made.index.get(path) : made.base.get(path);
    if (a.has("staged")) {
      const [mine, old] = [made.index.get(path), made.base.get(path)];
      if (mine?.oid === old?.oid && mine?.mode === old?.mode) continue;
    }
    const now = repo.workFile(path);
    if (goal && (now?.oid !== goal.oid || now.mode !== goal.mode)) writeWork(repo, path, goal);
    if (!goal && now) removeWork(repo, path);
    if (goal) stage.add(path, goal);
    else stage.remove(path);
  }
  for (const path of made.others?.keys() ?? []) removeWork(repo, path);
  repo.saveStage(stage);
  return 0;
};

/** The entry "stash@{1}", "1" or nothing (the last one) stands for. */
const entryOf = (repo: Repo, word: string | undefined): { oid: string; n: number; name: string } => {
  const history = repo.refs.history(STASH);
  const m = (word ?? "0").match(/^(?:(refs\/)?stash@\{)?(\d+)\}?$/) ?? (word === "stash" ? ["", "", "0"] : null);
  if (history.length === 0 && word === undefined) throw new Failed("No stash entries found.\n");
  if (!m) {
    const oid = repo.refs.expand(word!) ? repo.refs.get(repo.refs.expand(word!)!) : null;
    if (oid) return { oid, n: -1, name: word! };
    throw new Failed(`error: ${word} is not a valid reference\n`);
  }
  const n = Number(m[2]);
  if (history.length === 0) throw new Failed(`error: ${/^\d+$/.test(word!) ? `${STASH}@{${word}}` : word} is not a valid reference\n`);
  if (n >= history.length) throw new Fatal(`log for 'stash' only has ${history.length} entries`);
  return { oid: history[n].oid, n, name: word !== undefined && /^\d+$/.test(word) ? `${STASH}@{${word}}` : word?.includes("@") ? word : `${STASH}@{${n}}` };
};

export const readStash = (repo: Repo, oid: string): Stashed => {
  const c = repo.objects.commit(oid);
  if (c.parents.length < 2) throw new Failed(`error: '${oid}' is not a stash-like commit\n`);
  return { oid, baseOid: c.parents[0], base: repo.filesOf(c.parents[0]), index: repo.filesOf(c.parents[1]), work: repo.filesOf(oid), others: c.parents[2] ? repo.filesOf(c.parents[2]) : null };
};

/** Bring the changes of a stash back. False when some are in conflict. */
export const applyStash = (git: Git, s: Stashed, o: { index?: boolean; quiet?: boolean } = {}): boolean => {
  const { repo } = git;
  if (repo.stage().conflicts().length > 0) {
    git.out(repo.stage().conflicts().map((p) => `${p}: needs merge\n`).join(""));
    throw new Failed("");
  }
  const before = repo.stage();
  const mine = plainEntries(before.files());
  let indexed: FileMap | null = null;
  if (o.index && compareFiles(s.base, s.index).length > 0) {
    const merged = mergeFiles(repo, s.base, mine, s.index, { labels: { ours: "", theirs: "" } });
    if (merged.conflicts.size > 0) throw new Failed("error: conflicts in index. Try without --index.\n");
    indexed = merged.files;
  }
  if (s.others) {
    const inWay = [...s.others].filter(([p]) => repo.workEntry(p));
    if (inWay.length > 0) throw new Failed(`${inWay.map(([p]) => `${p} already exists, no checkout\n`).join("")}error: could not restore untracked files from stash\n`);
  }
  const joined = mergeFiles(repo, s.base, mine, s.work, { labels: { ours: "Updated upstream", base: "Stash base", theirs: "Stashed changes" } });
  moveTo(repo, mine, joined.files, { action: "merge" });
  if (!o.quiet) git.out(compareFiles(s.base, s.work).length === 0 ? "Already up to date.\n" : joined.messages);
  for (const [path, e] of s.others ?? []) writeWork(repo, path, e);
  const stage = repo.stage();
  if (joined.conflicts.size > 0) {
    for (const [path, versions] of joined.conflicts) stage.conflict(path, versions);
    repo.saveStage(stage);
    if (o.index) git.err("Index was not unstashed.\n");
    return false;
  }
  if (indexed) stage.fill(indexed);
  else {
    // Only new files stay staged; the rest goes back to what the index had.
    for (const path of new Set([...joined.files.keys(), ...mine.keys()])) {
      const old = mine.get(path);
      if (old) stage.add(path, old);
      else if (!joined.files.has(path)) stage.remove(path);
    }
  }
  repo.saveStage(stage);
  return true;
};

const drop = (git: Git, entry: { oid: string; n: number; name: string }, quiet: boolean): void => {
  const { repo } = git;
  const history = repo.refs.history(STASH);
  const left = history.filter((_, i) => i !== entry.n);
  if (left.length === 0) repo.refs.delete(STASH);
  else {
    repo.refs.writeHistory(STASH, left.map((e, i) => ({ ...e, old: left[i + 1]?.oid ?? "0".repeat(40) })));
    repo.files.write(`${repo.commonDir}/${STASH}`, `${left[0].oid}\n`);
  }
  if (!quiet) git.out(`Dropped ${entry.name} (${entry.oid})\n`);
};

const status = (git: Git) => git.out(longStatus(git.repo, statusOf(git.repo), { paint: git.paint, prefix: git.repo.prefix }));

export const stash: Sub = {
  name: "stash",
  about: "Stash the changes in a dirty working directory away",
  usage: ["git stash list [<log-options>]", "git stash show [-u | --include-untracked | --only-untracked] [<diff-options>] [<stash>]", "git stash drop [-q | --quiet] [<stash>]", "git stash pop [--index] [-q | --quiet] [<stash>]", "git stash apply [--index] [-q | --quiet] [<stash>]", "git stash branch <branchname> [<stash>]", "git stash [push [-p | --patch] [-S | --staged] [-k | --[no-]keep-index] [-q | --quiet]\n                 [-u | --include-untracked] [-a | --all] [(-m | --message) <message>]\n                 [--] [<pathspec>...]]", "git stash clear", "git stash create [<message>]", "git stash store [(-m | --message) <message>] [-q | --quiet] <commit>"],
  options: PUSH,
  details: "It keeps what you have not committed in a list of its own and leaves the files as in the last commit, so that you can do something else first.",
  examples: [["git stash", "put the changes away"], ["git stash push -m 'half done' -u", "with a name, new files too"], ["git stash list", "what there is"], ["git stash pop", "bring the last one back and take it off the list"], ["git stash show -p stash@{1}", "look inside one"]],
  own: true,
  pages: () => true,
  *run(_, git, words): Running<number | void> {
    const { repo } = git;
    const [first, ...rest] = words;
    const verbs = ["push", "save", "list", "show", "pop", "apply", "drop", "clear", "branch", "create", "store"];
    const verb = first !== undefined && verbs.includes(first) ? first : "push";
    const given = first === verb ? rest : words;
    if (verb === "push" && first !== "push" && first !== undefined && !first.startsWith("-")) throw new Fatal(`subcommand wasn't specified; 'push' can't be assumed due to unexpected token '${first}'`);
    const parse = (options: Row[], loose = false) => {
      const unknown: string[] = [];
      const a = parseArgs(given, { usage: [stash.usage.find((u) => u.startsWith(`git stash ${verb}`)) ?? stash.usage[6]], options, unknown: loose ? (w) => unknown.push(w) : undefined });
      if (unknown.length > 0) throw new Fatal(`unrecognized argument: ${unknown[0]}`);
      return a;
    };
    const few: Row[] = [["-q, --[no-]quiet", "be quiet, only report errors"], ["--[no-]index", "attempt to recreate the index"]];
    switch (verb) {
      case "push":
      case "save": {
        const a = parse(PUSH);
        const message = verb === "save" && a.words.length > 0 ? a.words.join(" ") : undefined;
        if (message !== undefined) a.given.push(["message", message]);
        return yield* push(git, a, verb === "save" ? [] : a.words);
      }
      case "list": {
        const a = parse([...LIMIT_OPTIONS, ...LOOK_OPTIONS, ...DIFF_OPTIONS], true);
        if (repo.refs.history(STASH).length === 0) return;
        if (!a.has("format", "pretty", "oneline")) a.given.push(["format", "format:%gd: %gs"]);
        a.rest = [STASH];
        a.after = null;
        const text = a.text("format") === "format:%gd: %gs";
        showReflog(git, a);
        if (text) git.out("\n");
        return;
      }
      case "show": {
        const a = parse([["-u, --[no-]include-untracked", "include untracked files in the stash"], ["--only-untracked", "only show untracked files in the stash"], ...DIFF_OPTIONS], true);
        const s = readStash(repo, entryOf(repo, a.words[0]).oid);
        const view = diffView(git, a, repo.config.bool("stash.showpatch") ? "patch" : "stat");
        const base = a.has("only-untracked") ? new Map() : s.base;
        const files = a.has("only-untracked") ? s.others ?? new Map() : a.has("include-untracked") ? new Map([...s.work, ...(s.others ?? [])]) : s.work;
        git.out(drawChanges(repo, changesBetween(repo, base, files, view), view));
        return;
      }
      case "pop":
      case "apply": {
        const a = parse(few);
        const entry = entryOf(repo, a.words[0]);
        let clean = false;
        try {
          clean = applyStash(git, readStash(repo, entry.oid), { index: a.has("index"), quiet: a.has("quiet") });
        } catch (e) {
          // Files in the way: git says so, and then how things are.
          if (!(e instanceof Failed) || !/would be overwritten/.test(e.text)) throw e;
          git.err(e.text);
        }
        if (!a.has("quiet")) status(git);
        if (!clean) {
          if (verb === "pop") git.err("The stash entry is kept in case you need it again.\n");
          return 1;
        }
        if (verb === "pop") drop(git, entry, a.has("quiet"));
        return;
      }
      case "drop": {
        const a = parse(few);
        const entry = entryOf(repo, a.words[0]);
        if (entry.n < 0) throw new Failed(`error: '${a.words[0]}' is not a stash reference\n`);
        drop(git, entry, a.has("quiet"));
        return;
      }
      case "clear":
        if (given.length > 0) throw new Failed("error: git stash clear with arguments is unimplemented\n");
        if (repo.refs.get(STASH)) repo.refs.delete(STASH);
        return;
      case "branch": {
        const a = parse([]);
        const [name, word] = a.words;
        if (name === undefined) throw new Failed("No branch name specified\n");
        const entry = entryOf(repo, word);
        const s = readStash(repo, entry.oid);
        const go = ["-c", name, s.baseOid];
        yield* switchTo.run(parseArgs(go, { usage: switchTo.usage, options: switchTo.options! }), git, go) as Running<number>;
        if (applyStash(git, s, { index: true })) {
          status(git);
          if (entry.n >= 0) drop(git, entry, false);
          return;
        }
        status(git);
        return 1;
      }
      case "create": {
        const made = makeStash(repo, given.join(" ") || null);
        if (made) git.out(`${made.oid}\n`);
        return;
      }
      case "store": {
        const a = parse([["-q, --[no-]quiet", "be quiet"], ["-m, --[no-]message <message>", "stash message"]]);
        const oid = repo.refs.expand(a.words[0] ?? "") ? repo.refs.get(a.words[0]) : a.words[0];
        if (!oid || !repo.objects.has(oid)) throw new Failed(usageText([stash.usage[9]], []), 129);
        repo.refs.update(STASH, oid, a.text("message") ?? "Created via \"git stash store\".");
      }
    }
  },
};
