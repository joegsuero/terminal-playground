/** What Tab offers after `git`: its commands, their options, and the branches, tags, remotes and files that are there. */
import type { Line } from "@/lib/complete";
import { pathOf } from "@/lib/git/changes";
import { Config } from "@/lib/git/config";
import { Fatal } from "@/lib/git/errors";
import { Files, MODE } from "@/lib/git/files";
import { READY_URLS } from "@/lib/git/hosted";
import { fromPrefix } from "@/lib/git/paths";
import { remoteNames } from "@/lib/git/remotes";
import { configPaths, discover, Repo } from "@/lib/git/repo";
import { tryRevision } from "@/lib/git/revision";
import { statusOf } from "@/lib/git/status";
import type { ShellSession } from "@/lib/ShellSession";
import { guides } from "./manual";
import { optionWords } from "./options";
import { subs } from "./subs";

type Offer = string[] | "files" | "dirs";

const VERBS: Record<string, string> = {
  bisect: "start bad good new old skip reset log run terms next visualize replay",
  remote: "add rename remove set-url get-url set-branches set-head show prune update",
  stash: "push pop apply list show drop clear branch save create store",
  reflog: "show expire delete exists",
  worktree: "add list prune remove",
  submodule: "status",
};

const SETTINGS = "user.name user.email core.editor core.pager core.excludesFile core.fileMode core.quotePath core.abbrev init.defaultBranch color.ui commit.verbose commit.template diff.algorithm diff.noprefix diff.renames fetch.prune help.autocorrect log.date log.decorate merge.conflictStyle merge.ff pull.rebase pull.ff push.default push.autoSetupRemote push.followTags rebase.autoSquash rebase.autoStash rerere.enabled status.short status.branch tag.sort advice.detachedHead advice.statusHints alias.".split(" ");

const names = (repo: Repo, kind: string) => repo.refs.list(`refs/${kind}/`).map(([ref]) => ref.slice(kind.length + 6));
const heads = (repo: Repo) => names(repo, "heads");
const remoteBranches = (repo: Repo, remote: string) => names(repo, "remotes").filter((n) => n.startsWith(`${remote}/`) && !n.endsWith("/HEAD")).map((n) => n.slice(remote.length + 1));
const refs = (repo: Repo) => [...["HEAD", "FETCH_HEAD", "ORIG_HEAD", "MERGE_HEAD"].filter((h) => repo.refs.get(h)), ...heads(repo), ...names(repo, "tags"), ...names(repo, "remotes")];
/** Branches one can switch to, those that only a remote has included. */
const toSwitch = (repo: Repo) => [...heads(repo), ...remoteNames(repo).flatMap((r) => remoteBranches(repo, r))];

const changed = (repo: Repo, which: "staged" | "work" | "any"): string[] => {
  const s = statusOf(repo, { renames: false });
  const work = [...s.unstaged.map(pathOf), ...s.conflicts.map((c) => c.path)];
  return which === "staged" ? s.staged.map(pathOf) : which === "work" ? work : [...work, ...s.untracked];
};
const tracked = (repo: Repo) => repo.stage().names();

/** Paths as they are typed: from the directory of the shell, one level at a time. */
const typed = (repo: Repo, paths: Iterable<string>, word: string): string[] => {
  const from = word.lastIndexOf("/") + 1;
  return [...new Set([...paths].map((p) => fromPrefix(p, repo.prefix)).filter((p) => p !== "./" && p.startsWith(word.slice(0, from))).map((p) => {
    // Up as far as it takes, and then one level.
    const next = p.indexOf("/", Math.max(from, p.match(/^(\.\.\/)*/)![0].length));
    return (next < 0 ? p : p.slice(0, next + 1)).replace(/[\s'"\\$`&|;<>()*?[\]#~!{}]/g, "\\$&");
  }))];
};

/** A commit, a range of them, or a file of one: `main..to|`, `HEAD:sr|`. */
const revisions = (repo: Repo, word: string): string[] => {
  const range = word.match(/^(.*\.{2,3})(.*)$/);
  if (range) return refs(repo).map((r) => range[1] + r);
  const file = word.match(/^([^:]+):(.*?)([^/]*)$/);
  if (!file) return [...refs(repo), ...(word.startsWith("^") ? refs(repo).map((r) => `^${r}`) : [])];
  const tree = tryRevision(repo, `${file[1]}:${file[2].replace(/\/$/, "")}`);
  if (!tree || repo.objects.get(tree).type !== "tree") return [];
  return repo.objects.tree(tree).map((e) => `${file[1]}:${file[2]}${e.name}${e.mode === MODE.tree ? "/" : ""}`);
};

/** What a command takes, option aside. */
const wordsFor = (name: string, repo: Repo | null, args: string[], word: string, session: ShellSession): Offer => {
  const given = args.filter((a) => !a.startsWith("-"));
  const has = (...flags: string[]) => args.some((a) => flags.includes(a));
  if (VERBS[name] && given.length === 0) return VERBS[name].split(" ");
  switch (name) {
    case "help":
      return [...Object.values(subs).filter((s) => !s.hidden).map((s) => s.name), ...Object.keys(guides)];
    case "clone":
      return given.length === 0 && /^h/.test(word) ? READY_URLS : "files";
    case "init":
      return "dirs";
    case "config": {
      const set = (repo?.config ?? new Config(new Files(session), configPaths(session))).settings.map((s) => s.key);
      return given.length === 0 ? [...set, ...(has("--unset", "--get", "--get-all") ? [] : SETTINGS)] : [];
    }
  }
  if (!repo) return "files";
  const files = (paths: Iterable<string>) => typed(repo, paths, word);
  const afterDashes = args.includes("--");
  switch (name) {
    case "add":
    case "stage":
      return files(changed(repo, has("-u", "--update", "-p", "--patch") ? "work" : "any"));
    case "commit":
      return files([...changed(repo, "work"), ...changed(repo, "staged")]);
    case "rm":
    case "mv":
    case "ls-files":
    case "blame":
      return name === "mv" && given.length > 0 ? "files" : files(tracked(repo));
    case "clean":
      return files(changed(repo, "any").filter((p) => !changed(repo, "work").includes(p)));
    case "restore":
      return files(changed(repo, has("-S", "--staged") ? "staged" : "work"));
    case "switch":
      return has("-c", "-C", "--create", "-d", "--detach") ? refs(repo) : toSwitch(repo);
    case "checkout":
      return afterDashes ? files(changed(repo, "work")) : has("-b", "-B") ? refs(repo) : [...refs(repo), ...toSwitch(repo)];
    case "branch":
      return has("-d", "-D", "-m", "-M", "-c", "--delete", "--move") ? (has("-r", "--remotes") ? names(repo, "remotes") : heads(repo)) : refs(repo);
    case "tag":
      return has("-d", "--delete", "-v") || given.length === 0 ? names(repo, "tags") : refs(repo);
    case "push": {
      if (given.length === 0) return remoteNames(repo);
      if (has("--delete", "-d")) return remoteBranches(repo, given[0]);
      const [from, to] = word.split(/:(.*)/);
      if (to !== undefined) return remoteBranches(repo, given[0]).map((b) => `${from}:${b}`);
      return [...heads(repo), ...names(repo, "tags")].flatMap((r) => [r, `+${r}`]);
    }
    case "fetch":
    case "pull":
    case "ls-remote":
      return given.length === 0 ? remoteNames(repo) : remoteBranches(repo, given[0]);
    case "remote":
      return given[0] === "add" ? [] : remoteNames(repo);
    case "stash":
      return given[0] === "push" ? files(changed(repo, "any")) : repo.refs.history("refs/stash").map((_, i) => `stash@{${i}}`);
    case "worktree":
      return given[0] === "add" && given.length > 1 ? refs(repo) : "dirs";
    case "bisect":
      return given[0] === "run" ? "files" : refs(repo);
    case "apply":
    case "hash-object":
    case "check-ignore":
      return "files";
    case "reset":
      return afterDashes ? files(changed(repo, "staged")) : [...refs(repo), ...files(changed(repo, "staged"))];
    case "diff":
      return afterDashes ? files(tracked(repo)) : [...revisions(repo, word), ...files(changed(repo, has("--staged", "--cached") ? "staged" : "work"))];
    case "grep":
      return given.length === 0 && !has("-e") ? [] : "files";
  }
  return afterDashes ? files(tracked(repo)) : revisions(repo, word);
};

/** Values an option takes. */
const VALUES: Record<string, string[]> = {
  "--format": ["oneline", "short", "medium", "full", "fuller", "reference", "raw", "format:"],
  "--pretty": ["oneline", "short", "medium", "full", "fuller", "reference", "raw", "format:"],
  "--date": ["relative", "iso", "iso-strict", "rfc", "short", "raw", "human", "unix", "local", "format:"],
  "--diff-algorithm": ["myers", "minimal", "patience", "histogram"],
  "--color": ["always", "never", "auto"],
  "--decorate": ["short", "full", "no", "auto"],
};

const OPTIONS = ["-C", "-c", "--version", "--help", "--paginate", "--no-pager", "--git-dir=", "--work-tree="];

export const completeGit = ({ words, word }: Line, session: ShellSession): Offer => {
  let i = 0;
  while (words[i]?.startsWith("-")) i += /^-[Cc]$/.test(words[i]) ? 2 : 1;
  if (i > words.length) return words[words.length - 1] === "-C" ? "dirs" : SETTINGS.map((s) => `${s}=`);
  const files = new Files(session);
  const dir = words[words.indexOf("-C") + 1];
  const where = discover(files, words.indexOf("-C") >= 0 && words.indexOf("-C") < i ? session.resolvePath(dir) : session.cwd);
  const repo = where && new Repo(session, where);
  const config = repo?.config ?? new Config(files, configPaths(session));
  const aliases = config.settings.filter((s) => s.key.startsWith("alias.")).map((s) => s.key.slice(6));
  if (i === words.length) return word.startsWith("-") ? OPTIONS : [...Object.values(subs).filter((s) => !s.hidden).map((s) => s.name), ...aliases];

  let [name, ...args] = words.slice(i);
  const alias = Object.hasOwn(subs, name) ? undefined : config.get(`alias.${name}`);
  if (alias && !alias.startsWith("!")) [name, args] = [alias.split(/\s+/)[0], [...alias.split(/\s+/).slice(1), ...args]];
  const sub = Object.hasOwn(subs, name) ? subs[name] : undefined;
  if (!sub) return "files";
  if (word.startsWith("-") && !args.includes("--")) {
    const [option] = word.split("=");
    if (word.includes("=")) return (VALUES[option] ?? []).map((v) => `${option}=${v}`);
    return [...optionWords(sub.options ?? []), "--help"];
  }
  try {
    const offered = wordsFor(name, repo, args, word, session);
    // As bash does: with nothing of its own to offer, files.
    return Array.isArray(offered) && word !== "" && !offered.some((o) => o.startsWith(word)) ? "files" : offered;
  } catch (e) {
    if (e instanceof Fatal) return "files";
    throw e;
  }
};
