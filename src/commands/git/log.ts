/** Reading the history: log, show, reflog, shortlog and rev-list. */
import type { FileMap } from "@/lib/git/stage";
import { compareFiles } from "@/lib/git/changes";
import { combinedPatch } from "@/lib/git/combined";
import { approxDate, formatDate } from "@/lib/git/dates";
import { namesByCommit } from "@/lib/git/decorate";
import { Failed, Fatal } from "@/lib/git/errors";
import { Graph } from "@/lib/git/graph";
import type { Commit } from "@/lib/git/objects";
import { Pathspec } from "@/lib/git/paths";
import { bodyOf, endsLines, fillFormat, formatNamed, pretty, PrettyOptions, subjectOf } from "@/lib/git/pretty";
import { Range, rangeOf } from "@/lib/git/ranges";
import type { LogEntry } from "@/lib/git/refs";
import { shortRef } from "@/lib/git/refs";
import type { Repo } from "@/lib/git/repo";
import { refNamed, tryRevision } from "@/lib/git/revision";
import { readTree } from "@/lib/git/stage";
import { walk, Walked, walkFrom } from "@/lib/git/walk";
import { escapeRegex, posixSource } from "@/lib/regex";
import type { Git, Sub } from "./context";
import { changesBetween, DIFF_OPTIONS, DiffView, diffView, drawChanges } from "./diffOptions";
import type { Args, Row } from "./options";

const LIMIT_OPTIONS: Row[] = [
  ["Which commits"],
  ["-<n>", "limit the number of commits to output"],
  ["-n, --max-count <n>", "limit the number of commits to output"],
  ["--skip <n>", "skip this many commits before starting to show them"],
  ["--since <date>", "commits more recent than a date"],
  ["--after <date>", "commits more recent than a date"],
  ["--until <date>", "commits older than a date"],
  ["--before <date>", "commits older than a date"],
  ["--author <pattern>", "commits whose author matches"],
  ["--committer <pattern>", "commits whose committer matches"],
  ["--grep <pattern>", "commits whose message matches"],
  ["--all-match", "commits that match every --grep, not just one"],
  ["--invert-grep", "commits whose message does not match"],
  ["-i, --regexp-ignore-case", "ignore case in the patterns"],
  ["-E, --extended-regexp", "patterns are extended regular expressions"],
  ["-F, --fixed-strings", "patterns are plain text"],
  ["--max-parents <n>", "commits with this many parents or fewer"],
  ["--min-parents <n>", "commits with this many parents or more"],
  ["--merges", "only merges"],
  ["--no-merges", "no merges"],
  ["--merge", "during a merge, the commits of both sides that touch the files in conflict"],
  ["--first-parent", "follow only the first parent of merges"],
  ["--reverse", "oldest first"],
  ["--all", "every branch and tag"],
  ["--branches[=<pattern>]", "every branch"],
  ["--tags[=<pattern>]", "every tag"],
  ["--remotes[=<pattern>]", "every remote-tracking branch"],
  ["--glob <pattern>", "every ref that matches"],
  ["--not", "leave out what follows"],
  ["--topo-order", "no parent before its children"],
  ["--date-order", "no parent before its children, by date"],
  ["--full-history", "do not simplify the history of a path"],
  ["--left-right", "mark which side of A...B a commit is on"],
  ["--cherry-pick", "leave out commits that both sides have"],
  [],
];

const LOOK_OPTIONS: Row[] = [
  ["How they look"],
  ["--oneline", "each commit on a line"],
  ["--graph", "draw the history"],
  ["--pretty[=<format>]", "how to write each commit"],
  ["--format <format>", "how to write each commit: oneline, short, full, fuller, or text with %h, %an, %s..."],
  ["--abbrev-commit", "short commit ids"],
  ["--no-abbrev-commit", "whole commit ids"],
  ["--abbrev[=<n>]", "use <n> digits to display object names"],
  ["--date <format>", "relative, short, iso, rfc, raw, human or format:TEXT"],
  ["--relative-date", "same as --date=relative"],
  ["--parents", "show the parents too"],
  [],
];

const LOG_ONLY: Row[] = [
  ["--[no-]decorate[=<style>]", "decorate options"],
  ["--follow", "continue listing the history of a file beyond renames"],
  ["-m", "show merges as a diff with each parent"],
  ["-c", "show merges as a combined diff"],
  ["--cc", "show merges as a dense combined diff"],
  ["-g, --walk-reflogs", "show what HEAD, or a branch, was"],
  [],
];

// ---- Choosing ---------------------------------------------------------------------------

interface Shown extends Walked {
  reflog?: { selector: string; entry: LogEntry };
  mark?: string;
}

/** --author, --grep and the like as one test. */
const matcher = (repo: Repo, a: Args): ((c: Commit) => boolean) => {
  const compile = (p: string) => {
    const source = a.has("fixed-strings") ? escapeRegex(p) : posixSource(p, a.has("extended-regexp"));
    return new RegExp(source, a.has("regexp-ignore-case") ? "im" : "m");
  };
  const [authors, committers, greps] = ["author", "committer", "grep"].map((n) => a.all(n).map(compile));
  const time = (...names: string[]) => {
    const text = names.map((n) => a.text(n)).find((t) => t !== undefined);
    return text === undefined ? undefined : approxDate(text, repo.session.envVars.TZ);
  };
  const [since, until] = [time("since", "after"), time("until", "before")];
  const has = (list: RegExp[], text: string) => list.length === 0 || list.some((r) => r.test(text));
  return (c) =>
    has(authors, `${c.author.name} <${c.author.email}>`) &&
    has(committers, `${c.committer.name} <${c.committer.email}>`) &&
    (greps.length === 0 || (a.has("all-match") ? greps.every((g) => g.test(c.message)) : greps.some((g) => g.test(c.message))) !== a.has("invert-grep")) &&
    (since === undefined || c.committer.time >= since) &&
    (until === undefined || c.committer.time <= until) &&
    c.parents.length <= (a.number("max-parents") ?? Infinity) &&
    c.parents.length >= (a.number("min-parents") ?? 0) &&
    !(a.has("merges") && c.parents.length < 2) &&
    !(a.has("no-merges") && c.parents.length > 1);
};

/** The parents a drawing leads to, even when -n stops before them. */
const drawn = (repo: Repo, a: Args, range: Range): Drawing["graph"] => {
  if (!a.has("graph")) return undefined;
  const hidden = walkFrom(repo, range.exclude);
  const test = matcher(repo, a);
  return (oid) => !hidden.has(oid) && test(repo.objects.commit(oid));
};

const countOf = (a: Args): number => {
  const name = a.latest("<n>", "max-count");
  if (!name) return Infinity;
  // Like the real one, what is not a number is 0.
  const count = parseInt(a.text(name)!, 10) || 0;
  return count < 0 ? Infinity : count;
};

const filesOf = (repo: Repo, oid: string | undefined): FileMap => (oid ? repo.filesOf(oid) : new Map());

/** The commits a log is about, in order. `keep` drops those that show nothing (-S, --diff-filter). */
const choose = (repo: Repo, a: Args, range: Range, keep?: (w: Walked) => boolean): Shown[] => {
  const spec = range.paths.length > 0 ? new Pathspec(repo, range.paths) : undefined;
  const graph = a.has("graph");
  let list: Shown[] = walk(repo, {
    include: range.include,
    exclude: range.exclude,
    spec,
    order: a.has("date-order") ? "date-topo" : graph || a.has("topo-order") ? "topo" : "date",
    firstParent: a.has("first-parent"),
    fullHistory: a.has("full-history"),
    rewrite: graph || a.has("parents"),
  });
  const test = matcher(repo, a);
  list = list.filter((w) => test(w.commit) && (!keep || keep(w)));
  if (range.sides && (a.has("left-right") || a.has("cherry-pick"))) {
    const left = walkFrom(repo, [range.sides[0]]);
    if (a.has("cherry-pick")) {
      const changeOf = (w: Walked) => JSON.stringify(compareFiles(filesOf(repo, w.commit.parents[0]), repo.filesOf(w.commit.oid)).map((c) => [c.old?.oid, c.new?.oid, (c.new ?? c.old)!.path]));
      const [mine, theirs] = [new Set<string>(), new Set<string>()];
      for (const w of list) (left.has(w.commit.oid) ? mine : theirs).add(changeOf(w));
      list = list.filter((w) => !(left.has(w.commit.oid) ? theirs : mine).has(changeOf(w)));
    }
    if (a.has("left-right")) list = list.map((w) => ({ ...w, mark: left.has(w.commit.oid) ? "<" : ">" }));
  }
  const from = a.number("skip") ?? 0;
  list = list.slice(from, from + countOf(a));
  return a.has("reverse") ? list.reverse() : list;
};

/** The history of one file, through its renames: what each commit calls it. */
const following = (repo: Repo, list: Walked[], path: string, view: DiffView): { list: Walked[]; spec: Map<string, Pathspec> } => {
  const spec = new Map<string, Pathspec>();
  const kept = list.filter((w) => {
    const c = w.commit;
    if (c.parents.length > 1) return false;
    const changes = changesBetween(repo, filesOf(repo, c.parents[0]), repo.filesOf(c.oid), { ...view, renames: true, filter: undefined, pick: undefined });
    const hit = changes.find((x) => (x.new ?? x.old)!.path === path);
    if (!hit) return false;
    const names = [hit.old?.path, hit.new?.path].filter((p): p is string => p !== undefined);
    spec.set(c.oid, new Pathspec(repo, [...new Set(names)], ""));
    if (hit.status === "R") path = hit.old!.path;
    return true;
  });
  return { list: kept, spec };
};

// ---- Drawing ------------------------------------------------------------------------------

const lookOf = (git: Git, a: Args, usual = "medium"): PrettyOptions => {
  const { repo } = git;
  const name = a.latest("oneline", "pretty", "format");
  const given = name === "oneline" ? "oneline" : (name && a.text(name)) ?? (name ? "medium" : repo.config.get("format.pretty") ?? usual);
  const format = formatNamed(repo, given);
  const decorate = a.no("decorate") ? "no" : a.has("decorate") ? a.text("decorate") ?? "short" : repo.config.get("log.decorate") ?? "auto";
  return {
    format,
    paint: git.paint,
    coloured: git.coloured,
    date: a.has("relative-date") ? "relative" : a.text("date") ?? repo.config.get("log.date"),
    abbrevCommit: { oneline: true, "abbrev-commit": true, "no-abbrev-commit": false }[a.latest("oneline", "abbrev-commit", "no-abbrev-commit") ?? ""] ?? (usual === "oneline" || repo.config.bool("log.abbrevcommit") || undefined),
    length: a.number("abbrev"),
    names: namesByCommit(repo),
    decorate: decorate === "auto" ? (git.live ? "short" : "no") : decorate === "full" ? "full" : /^(no|false)$/.test(decorate) ? "no" : "short",
  };
};

export interface Drawing {
  look: PrettyOptions;
  view: DiffView;
  /** Draw the history. It says which parents belong to it: not those the range leaves out. */
  graph?: (oid: string) => boolean;
  /** How to show merges: "" for nothing. */
  merges: "" | "each" | "combined" | "dense";
  spec?: (c: Commit) => Pathspec | undefined;
}

/** The changes of a commit in the formats asked for, and the line that goes before them. */
const changesOf = (repo: Repo, c: Commit, { view, merges, spec, look }: Drawing): { before: string; text: string }[] => {
  if (view.kinds.size === 0) return [];
  const wanted = spec?.(c);
  const both = view.kinds.has("patch") && view.kinds.has("stat") ? "---\n" : "\n";
  const before = look.format === "oneline" || /^t?format:$/.test(look.format) ? "" : both;
  const now = repo.filesOf(c.oid);
  if (c.parents.length < 2) {
    const changes = changesBetween(repo, filesOf(repo, c.parents[0]), now, view, wanted);
    return changes.length > 0 ? [{ before, text: drawChanges(repo, changes, view) }] : [];
  }
  if (!merges) return [];
  if (merges === "each") return c.parents.map((p) => ({ before, text: drawChanges(repo, changesBetween(repo, repo.filesOf(p), now, view, wanted), view) })).filter((d) => d.text);
  const first = drawChanges(repo, changesBetween(repo, repo.filesOf(c.parents[0]), now, view, wanted), { ...view, kinds: new Set([...view.kinds].filter((k) => k !== "patch")) });
  const cc = view.kinds.has("patch") ? combinedPatch(repo, c.parents.map((p) => repo.filesOf(p)), now, { ...view, dense: merges === "dense" }, (p) => wanted?.matches(p) ?? true) : "";
  return [{ before: /^t?format:$/.test(look.format) ? "" : "\n", text: first + (first && cc ? "\n" : "") + cc }];
};

/** Commits one after another, with the drawing at their side if there is one. */
export const drawCommits = (repo: Repo, list: Shown[], d: Drawing): string => {
  const { look } = d;
  const graph = d.graph ? new Graph(look.coloured ?? false) : null;
  const terminator = endsLines(look.format);
  let out = "";
  let first = true;
  for (const w of list) {
    graph?.update(w.commit.oid, w.parents.filter(d.graph!));
    const diffs = changesOf(repo, w.commit, d);
    // A merge shown against each parent is written once for each.
    const times = d.merges === "each" && w.commit.parents.length > 1 && diffs.length > 0 ? diffs.map((x, i) => [x, w.commit.parents[i]] as const) : [[diffs[0], undefined] as const];
    for (const [diff, from] of times) {
      const text = pretty(repo, w.commit, { ...look, from, mark: graph ? undefined : w.mark, reflog: w.reflog, ...(look.source === "parents" && { parents: w.parents }) });
      if (!first && !terminator) out += graph ? `${graph.padding()}\n` : "\n";
      first = false;
      const empty = /^t?format:$/.test(look.format);
      if (!graph) out += text + (terminator && !empty ? "\n" : "");
      else {
        for (let line = graph.line(); ; line = graph.line()) {
          out += line.text;
          if (line.isCommit) break;
          out += "\n";
        }
        const ended = text.endsWith("\n");
        const rows = (ended ? text.slice(0, -1) : text).split("\n");
        out += rows.map((r, i) => (i === 0 ? r : (graph.finished ? graph.padding() : graph.line().text) + r)).join("\n") + (ended ? "\n" : "");
        if (!graph.finished) {
          if (!ended) out += "\n";
          const more: string[] = [];
          while (!graph.finished) more.push(graph.line().text);
          out += more.join("\n") + (ended ? "\n" : "");
        }
        if (terminator && !empty) out += ended ? `${graph.padding()}\n` : "\n";
      }
      if (diff) {
        const all = diff.before + diff.text;
        out += graph ? all.replace(/\n$/, "").split("\n").map((l) => `${graph.padding()}${l}\n`).join("") : all;
      }
    }
  }
  return out;
};

const unknownOption = (a: Args) => {
  const [word] = a.unknown;
  if (word) throw new Fatal(`unrecognized argument: ${word}`);
};

const mergesOf = (a: Args, usual: Drawing["merges"]): Drawing["merges"] => (a.has("m") ? "each" : a.has("cc") ? "dense" : a.has("c") ? "combined" : a.has("first-parent") && usual === "" ? "each" : usual);

/** --merge: what both sides of the merge did to the files in conflict. */
const ofMerge = (repo: Repo): Range => {
  if (repo.state("MERGE_HEAD") === null) throw new Fatal("--merge without MERGE_HEAD?");
  return rangeOf(repo, ["HEAD...MERGE_HEAD"], repo.stage().conflicts().map((p) => `:/${p}`));
};

export const log: Sub = {
  name: "log",
  about: "Show commit logs",
  usage: ["git log [<options>] [<revision-range>] [[--] <path>...]"],
  options: [...LOG_ONLY, ...LIMIT_OPTIONS, ...LOOK_OPTIONS, ...DIFF_OPTIONS],
  examples: [["git log --oneline --graph --all", "every branch, drawn"], ["git log -p -2", "the last two commits, with their changes"], ["git log main..topic", "what topic has and main does not"], ["git log --follow notes.md", "the history of a file, renames included"], ["git log --author=Ana --since='2 weeks ago'", "by author and date"], ["git log -S'total' --oneline", "commits that added or removed a word"]],
  loose: true,
  pages: true,
  run(a, git) {
    const { repo } = git;
    unknownOption(a);
    const view = diffView(git, a, a.has("cc", "c", "m") ? "patch" : null);
    if (a.has("walk-reflogs")) return walkReflog(git, a, lookOf(git, a), view);
    const range = a.has("merge") ? ofMerge(repo) : rangeOf(repo, a.rest, a.after);
    if (range.include.length === 0 && range.named.length === 0 && !range.wide) throw new Fatal(repo.branch ? `your current branch '${repo.branch}' does not have any commits yet` : "bad default revision 'HEAD'");
    const spec = range.paths.length > 0 ? new Pathspec(repo, range.paths) : undefined;
    const picky = view.pick || view.filter;
    const merges = mergesOf(a, "");
    let specOf = (_: Commit) => spec;
    let list: Shown[];
    if (a.has("follow")) {
      if (range.paths.length !== 1) throw new Fatal("--follow requires exactly one pathspec");
      const found = following(repo, choose(repo, withoutLimit(a), { ...range, paths: [] }), spec!.items[0].path, view);
      const from = a.number("skip") ?? 0;
      list = found.list.slice(from, from + countOf(a));
      specOf = (c) => found.spec.get(c.oid);
    } else {
      list = choose(repo, a, range, picky ? (w) => w.commit.parents.length < 2 && changesBetween(repo, filesOf(repo, w.commit.parents[0]), repo.filesOf(w.commit.oid), view, spec).length > 0 : undefined);
    }
    const look = lookOf(git, a);
    if (a.has("parents")) look.source = "parents";
    git.out(drawCommits(repo, list, { look, view, graph: drawn(repo, a, range), merges, spec: specOf }));
  },
};

/** The same options without a limit: --follow counts after it has looked at every commit. */
const withoutLimit = (a: Args): Args => {
  const copy = Object.create(Object.getPrototypeOf(a)) as Args;
  return Object.assign(copy, a, { given: a.given.filter(([n]) => !["<n>", "max-count", "skip"].includes(n)) });
};

// ---- reflog ----------------------------------------------------------------------------------

const walkReflog = (git: Git, a: Args, look: PrettyOptions, view: DiffView): void => {
  const { repo } = git;
  const words = a.has("all") ? ["HEAD", ...repo.refs.list().map(([ref]) => ref)] : a.words.length > 0 ? a.words : ["HEAD"];
  const list: Shown[] = [];
  for (const word of words) {
    const at = word.match(/^(.*)@\{(\d+)\}$/);
    const name = (at ? at[1] : word) || "HEAD";
    const ref = refNamed(repo, name);
    if (!ref) {
      rangeOf(repo, [name], a.after);
      throw new Fatal(`ambiguous argument '${name}': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'`);
    }
    const dated = look.date !== undefined && a.has("date", "relative-date");
    repo.refs.history(ref).forEach((entry, i) => {
      if (at && i < Number(at[2])) return;
      if (!repo.objects.has(entry.oid)) return;
      const shown = name === "HEAD" ? "HEAD" : ref.startsWith("refs/stash") ? (word.startsWith("refs/") ? "refs/stash" : "stash") : name.startsWith("refs/") ? ref : shortRef(ref);
      list.push({ commit: repo.objects.commit(entry.oid), parents: repo.objects.commit(entry.oid).parents, reflog: { selector: `${shown}@{${dated ? formatDate(entry.who, look.date, git.env.TZ) : i}}`, entry } });
    });
  }
  const test = matcher(repo, a);
  const from = a.number("skip") ?? 0;
  const names = look.names;
  git.out(drawCommits(repo, list.filter((w) => test(w.commit)).slice(from, from + countOf(a)), { look: { ...look, names }, view, merges: "" }));
};

/** How `git stash list` reads the log of refs/stash. */
export const showReflog = (git: Git, a: Args): void => walkReflog(git, a, lookOf(git, a, "oneline"), diffView(git, a, null));
export { LIMIT_OPTIONS, LOOK_OPTIONS, LOG_ONLY, lookOf, choose, unknownOption };

export const reflog: Sub = {
  name: "reflog",
  about: "Manage reflog information",
  usage: ["git reflog [show] [<log-options>] [<ref>]", "git reflog expire [--expire=<time>] [--all] [<refs>...]", "git reflog delete <ref>@{<specifier>}...", "git reflog exists <ref>"],
  options: [["--expire <time>", "forget entries older than this"], ["--expire-unreachable <time>", "forget entries of commits no branch has"], ...log.options!],
  details: "Every move of HEAD and of the branches is written down. A commit you lost with reset or rebase is still here, and its id is all you need to get it back.",
  examples: [["git reflog", "where HEAD was"], ["git reflog show main", "where a branch was"], ["git reset --hard HEAD@{1}", "go back to before the last move"]],
  loose: true,
  pages: true,
  run(a, git) {
    const { repo } = git;
    const [verb] = a.rest;
    if (verb === "exists") return repo.refs.hasHistory(a.rest[1] ?? "") ? 0 : 1;
    if (verb === "expire" || verb === "delete") {
      const refs = a.has("all") ? ["HEAD", ...repo.refs.list().map(([r]) => r)] : a.rest.slice(1);
      for (const word of refs) {
        const at = word.match(/^(.*)@\{(\d+)\}$/);
        const ref = at ? refNamed(repo, at[1]) : refNamed(repo, word);
        if (!ref) throw new Failed(`error: no reflog for '${word}'\n`);
        const limit = a.text("expire") === "now" ? Infinity : a.text("expire") ? approxDate(a.text("expire")!) : 0;
        repo.refs.writeHistory(ref, repo.refs.history(ref).filter((e, i) => (at ? i !== Number(at[2]) : e.who.time >= limit)));
      }
      return;
    }
    if (verb === "show") a.rest.shift();
    unknownOption(a);
    showReflog(git, a);
  },
};

// ---- show --------------------------------------------------------------------------------------

export const show: Sub = {
  name: "show",
  about: "Show various types of objects",
  usage: ["git show [<options>] <object>..."],
  options: [...LOG_ONLY, ...LIMIT_OPTIONS, ...LOOK_OPTIONS, ...DIFF_OPTIONS],
  examples: [["git show", "the last commit and its changes"], ["git show HEAD~2 --stat", "which files an older one changed"], ["git show main:notes.md", "a file as it is in another branch"], ["git show v1.0", "a tag and the commit it marks"]],
  loose: true,
  pages: true,
  run(a, git) {
    const { repo } = git;
    unknownOption(a);
    const view = diffView(git, a);
    const look = lookOf(git, a);
    const range = rangeOf(repo, a.rest, a.after);
    if (range.named.length === 0 && !range.wide) throw new Fatal(`your current branch '${repo.branch}' does not have any commits yet`);
    const spec = range.paths.length > 0 ? new Pathspec(repo, range.paths) : undefined;
    const drawing: Drawing = { look, view, merges: mergesOf(a, "dense"), spec: () => spec };
    if (range.exclude.length > 0 || range.wide) {
      git.out(drawCommits(repo, choose(repo, a, range), { ...drawing, graph: drawn(repo, a, range) }));
      return;
    }
    let first = true;
    const gap = () => {
      if (!first) git.out("\n");
      first = false;
    };
    for (const { word, oid } of range.named) {
      const { type } = repo.objects.get(oid);
      if (type === "blob") {
        git.out(repo.objects.blob(oid));
        continue;
      }
      if (type === "tree") {
        gap();
        git.out(`${git.paint("diff.commit", `tree ${word}`)}\n\n${repo.objects.tree(oid).map((e) => `${e.name}${e.mode === "40000" ? "/" : ""}\n`).join("")}`);
        continue;
      }
      let at = oid;
      while (repo.objects.get(at).type === "tag") {
        const tag = repo.objects.tag(at);
        gap();
        git.out(`${git.paint("diff.commit", `tag ${tag.tag}`)}\n${tag.tagger ? `Tagger: ${tag.tagger.name} <${tag.tagger.email}>\n${look.format === "medium" ? `Date:   ${formatDate(tag.tagger, look.date, git.env.TZ)}\n` : ""}` : ""}\n${tag.message}`);
        at = tag.object;
      }
      if (!endsLines(look.format)) gap();
      git.out(drawCommits(repo, [{ commit: repo.objects.commit(at), parents: repo.objects.commit(at).parents }], drawing));
    }
  },
};

// ---- shortlog and rev-list ----------------------------------------------------------------------

export const shortlog: Sub = {
  name: "shortlog",
  about: "Summarize 'git log' output",
  usage: ["git shortlog [<options>] [<revision-range>] [[--] <path>...]"],
  options: [["-c, --[no-]committer", "group by committer rather than author"], ["-n, --[no-]numbered", "sort output according to the number of commits per author"], ["-s, --[no-]summary", "suppress commit descriptions, only provides commit count"], ["-e, --[no-]email", "show the email address of each author"], ["--format <format>", "how to write each commit"], ...LIMIT_OPTIONS.filter(([f]) => f && !/^(-n|--committer|-E|-<n>)/.test(f))],
  examples: [["git shortlog -sn", "how many commits each person made"], ["git shortlog v1.0..HEAD", "what changed since a version, by author"]],
  loose: true,
  pages: true,
  run(a, git) {
    const { repo } = git;
    unknownOption(a);
    const range = rangeOf(repo, a.rest, a.after);
    const people = new Map<string, string[]>();
    const format = a.text("format");
    for (const { commit } of choose(repo, a, range).reverse()) {
      const who = a.has("committer") ? commit.committer : commit.author;
      const name = a.has("email") ? `${who.name} <${who.email}>` : who.name;
      const text = format ? fillFormat(repo, commit, formatNamed(repo, format).replace(/^t?format:/, ""), { format, paint: git.paint }) : subjectOf(commit.message).replace(/^\[PATCH[^\]]*\] */, "");
      people.set(name, [...(people.get(name) ?? []), text || "<none>"]);
    }
    const rows = [...people].sort(([x], [y]) => (x < y ? -1 : 1));
    if (a.has("numbered")) rows.sort((x, y) => y[1].length - x[1].length);
    git.out(rows.map(([name, subjects]) => (a.has("summary") ? `${String(subjects.length).padStart(6)}\t${name}\n` : `${name} (${subjects.length}):\n${subjects.map((s) => `      ${s}\n`).join("")}\n`)).join(""));
  },
};

export const revList: Sub = {
  name: "rev-list",
  about: "Lists commit objects in reverse chronological order",
  usage: ["git rev-list [<options>] <commit>... [--] [<path>...]"],
  options: [["--count", "print how many there would be"], ["--objects", "the trees and files of the commits too"], ...LIMIT_OPTIONS, ...LOOK_OPTIONS],
  examples: [["git rev-list --count HEAD", "how many commits there are"], ["git rev-list main..topic", "the ids of what topic adds"], ["git rev-list --left-right --count main...topic", "how far apart two branches are"]],
  loose: true,
  pages: true,
  run(a, git) {
    const { repo } = git;
    if (a.unknown.length > 0 || a.words.length === 0) throw new Failed("usage: git rev-list [<options>] <commit>... [--] [<path>...]\n", 129);
    const range = rangeOf(repo, a.rest, a.after, null);
    const list = choose(repo, a, range);
    if (a.has("count")) {
      const left = list.filter((w) => w.mark === "<").length;
      git.out(a.has("left-right") ? `${left}\t${list.length - left}\n` : `${list.length}\n`);
      return;
    }
    const named = a.latest("oneline", "pretty", "format");
    const look = named ? lookOf(git, a) : null;
    const text = drawList(repo, list, a, look, drawn(repo, a, range));
    git.out(text);
    if (!a.has("objects")) return;
    const seen = new Set<string>();
    const old = new Set(range.exclude.flatMap((c) => [...walkFrom(repo, [c])]).flatMap((c) => [...readTree(repo.objects, repo.objects.commit(c).tree).values()].map((e) => e.oid)));
    const visit = (oid: string, path: string) => {
      if (seen.has(oid) || old.has(oid)) return;
      seen.add(oid);
      git.out(`${oid} ${path}\n`);
      if (repo.objects.get(oid).type === "tree") for (const e of repo.objects.tree(oid)) visit(e.oid, path ? `${path}/${e.name}` : e.name);
    };
    for (const w of list) visit(w.commit.tree, "");
  },
};

const drawList = (repo: Repo, list: Shown[], a: Args, look: PrettyOptions | null, graph: Drawing["graph"]): string => {
  if (look && graph) return drawCommits(repo, list, { look, view: { kinds: new Set() } as unknown as DiffView, graph, merges: "" });
  return list.map((w) => {
    const id = a.has("abbrev-commit") ? repo.short(w.commit.oid, a.number("abbrev")) : w.commit.oid;
    const line = `${w.mark ?? ""}${id}${a.has("parents") ? w.parents.map((p) => ` ${p}`).join("") : ""}`;
    if (!look) return `${line}\n`;
    const text = pretty(repo, w.commit, look);
    if (look.format === "oneline") return `${text}\n`;
    return endsLines(look.format) ? `commit ${line}\n${text}\n` : text + "\n";
  }).join("");
};

