/** The names of commits: branch, tag, for-each-ref and show-ref. */
import { createBranch, follow, forgetBranch, localBranch } from "@/lib/git/branches";
import { Failed, Fatal } from "@/lib/git/errors";
import { cleanMessage } from "@/lib/git/message";
import { tagBody } from "@/lib/git/objects";
import { subjectOf } from "@/lib/git/pretty";
import { fillRef, RefItem, sortRefs, trackNote } from "@/lib/git/refFormat";
import { shortRef, validName } from "@/lib/git/refs";
import { upstreamOf } from "@/lib/git/remotes";
import type { Repo } from "@/lib/git/repo";
import { branchNamed, refNamed, tryCommit, tryRevision } from "@/lib/git/revision";
import { detachedAt, rebaseState } from "@/lib/git/status";
import { isAncestor } from "@/lib/git/walk";
import { globRegex, hasGlob } from "@/lib/glob";
import type { Running } from "@/lib/process";
import type { Git, Sub } from "./context";
import { Args, Row, usageText } from "./options";

const FILTERS: Row[] = [
  ["--contains <commit>", "print only branches that contain the commit"],
  ["--no-contains <commit>", "print only branches that don't contain the commit"],
  ["--merged[=<commit>]", "print only refs that are merged"],
  ["--no-merged[=<commit>]", "print only refs that are not merged"],
  ["--[no-]points-at <object>", "print only refs that point at the object"],
  ["--[no-]sort <key>", "field name to sort on"],
  ["--[no-]format <format>", "format to use for the output"],
  ["-i, --[no-]ignore-case", "sorting and filtering are case insensitive"],
  ["--[no-]color[=<when>]", "respect format colors"],
];

const commitNamed = (repo: Repo, word: string): string => {
  const oid = tryCommit(repo, word);
  if (!oid) throw new Failed(`error: malformed object name ${word}\n`, 129);
  return oid;
};

/** The refs --merged, --contains and the patterns leave. `--merged X` may have its commit apart. */
const filterRefs = (repo: Repo, a: Args, refs: RefItem[], short: (ref: string) => string): RefItem[] => {
  const words = [...a.words];
  const named = (option: string) => {
    if (!a.has(option)) return null;
    const given = a.text(option) ?? (words[0] !== undefined && tryCommit(repo, words[0]) ? words.shift()! : "HEAD");
    return commitNamed(repo, given);
  };
  const [merged, notMerged] = [named("merged"), named("no-merged")];
  const [contains, lacks] = ["contains", "no-contains"].map((n) => (a.text(n) !== undefined ? commitNamed(repo, a.text(n)!) : null));
  const points = a.text("points-at") !== undefined ? tryRevision(repo, a.text("points-at")!) : null;
  const flags = a.has("ignore-case") ? "i" : "";
  return refs.filter(([ref, oid]) => {
    const commit = repo.objects.commitOf(oid);
    if ((merged || notMerged || contains || lacks) && !commit) return false;
    return (
      (!merged || isAncestor(repo, commit!, merged)) &&
      (!notMerged || !isAncestor(repo, commit!, notMerged)) &&
      (!contains || isAncestor(repo, contains, commit!)) &&
      (!lacks || !isAncestor(repo, lacks, commit!)) &&
      (!points || oid === points || commit === points) &&
      (words.length === 0 || words.some((w) => globRegex(w, flags).test(short(ref))))
    );
  });
};

/** What HEAD shows as in the list when it is on no branch. */
const headLabel = (repo: Repo): string => {
  const rebase = rebaseState(repo);
  if (rebase) return `(no branch, rebasing ${rebase.branch ?? `detached HEAD ${repo.short(repo.state("rebase-merge/orig-head")?.trim() ?? "")}`})`;
  const start = repo.state("BISECT_START")?.trim();
  if (start) return `(no branch, bisect started on ${start})`;
  const at = detachedAt(repo);
  return at ? `(HEAD detached ${at.moved ? "from" : "at"} ${at.name})` : "(no branch)";
};

const listBranches = (git: Git, a: Args): void => {
  const { repo } = git;
  git.colour(a.no("color") ? false : a.has("color") ? a.text("color") ?? "always" : undefined);
  const { paint } = git;
  const remotes = a.has("remotes", "all");
  const all = repo.refs.list().filter(([ref]) => (ref.startsWith("refs/heads/") && !a.has("remotes")) || (ref.startsWith("refs/remotes/") && remotes));
  const short = (ref: string) => (ref.startsWith("refs/remotes/") && a.has("all") ? ref.slice(5) : shortRef(ref));
  let refs = sortRefs(repo, filterRefs(repo, a, all, shortRef), a.all("sort").length > 0 ? a.all("sort") : [repo.config.get("branch.sort") ?? "refname"]);
  const format = a.text("format");
  const detached = !repo.branch && repo.head && !a.has("remotes") && a.words.length === 0;
  if (detached && filterRefs(repo, a, [["HEAD", repo.head!]], (r) => r).length > 0) refs = [["HEAD", repo.head!], ...refs];
  if (format !== undefined) {
    git.out(refs.map((r) => `${r[0] === "HEAD" && /^%\(refname(:short)?\)$/.test(format) ? headLabel(repo) : fillRef(repo, r, format, git.coloured)}\n`).join(""));
    return;
  }
  const current = repo.refs.symbolic("HEAD");
  const label = (ref: string) => (ref === "HEAD" ? headLabel(repo) : short(ref));
  const width = Math.max(0, ...refs.map(([ref]) => Array.from(label(ref)).length));
  const verbose = a.given.filter(([n]) => n === "verbose").length;
  git.out(
    refs.map(([ref, oid]) => {
      const here = ref === current || ref === "HEAD";
      const remote = ref.startsWith("refs/remotes/");
      const target = repo.refs.symbolic(ref);
      const colour = (text: string) => (git.coloured ? paint(here ? "branch.current" : remote ? "branch.remote" : "", text).replace(/^(?!\x1b)[^]*$/, "$&\x1b[m") : text); // eslint-disable-line no-control-regex
      const mark = here ? "* " : "  ";
      if (!verbose || (target && ref !== "HEAD")) {
        const points = target && ref !== "HEAD" ? ` -> ${shortRef(target)}` : "";
        return `${mark}${colour(label(ref).padEnd(verbose ? width : 0))}${points}\n`;
      }
      const commit = repo.objects.commitOf(oid)!;
      const branch = ref.startsWith("refs/heads/") ? ref.slice(11) : "";
      const up = branch ? upstreamOf(repo, branch) : null;
      const note = branch ? trackNote(repo, branch, false) : "";
      const follows = verbose > 1 && up?.ref ? `[${paint("branch.upstream", shortRef(up.ref))}${note && `: ${note}`}] ` : note && note !== "gone" ? `[${note}] ` : note ? `[${note}] ` : "";
      return `${mark}${colour(label(ref).padEnd(width))} ${repo.short(commit)} ${follows}${subjectOf(repo.objects.commit(commit).message)}\n`;
    }).join("")
  );
};

const deleteBranches = (git: Git, a: Args): number => {
  const { repo } = git;
  const remote = a.has("remotes");
  let failed = false;
  if (a.words.length === 0) throw new Fatal("branch name required");
  for (const word of a.words) {
    const name = remote ? word : branchNamed(repo, word);
    const ref = `refs/${remote ? "remotes" : "heads"}/${name}`;
    const fail = (text: string) => {
      git.err(text);
      failed = true;
    };
    if (repo.refs.symbolic("HEAD") === ref || (rebaseState(repo)?.branch === name && !remote)) {
      fail(`error: cannot delete branch '${name}' used by worktree at '${repo.workTree ?? repo.gitDir}'\n`);
      continue;
    }
    const oid = repo.refs.get(ref);
    if (!oid) {
      fail(`error: ${remote ? "remote-tracking " : ""}branch '${name}' not found\n`);
      continue;
    }
    if (!remote && !a.has("D") && !a.has("force")) {
      const up = upstreamOf(repo, name);
      const upstream = up?.ref ? repo.refs.get(up.ref) : null;
      const base = upstream ?? repo.head;
      const merged = base !== null && isAncestor(repo, oid, base);
      const inHead = repo.head !== null && isAncestor(repo, oid, repo.head);
      if (upstream && merged && !inHead) git.err(`warning: deleting branch '${name}' that has been merged to\n         '${up!.ref}', but not yet merged to HEAD\n`);
      if (upstream && !merged && inHead) git.err(`warning: not deleting branch '${name}' that is not yet merged to\n         '${up!.ref}', even though it is merged to HEAD\n`);
      if (!merged) {
        fail(`error: the branch '${name}' is not fully merged.\nIf you are sure you want to delete it, run 'git branch -D ${name}'\n`);
        continue;
      }
    }
    repo.refs.delete(ref);
    if (!remote) forgetBranch(repo, name);
    if (!a.has("quiet")) git.out(`Deleted ${remote ? "remote-tracking " : ""}branch ${name} (was ${repo.short(oid)}).\n`);
  }
  return failed ? 1 : 0;
};

const renameBranch = (git: Git, a: Args, copy: boolean): void => {
  const { repo } = git;
  const force = a.has(copy ? "C" : "M", "force");
  if (a.words.length === 0) throw new Fatal("branch name required");
  if (a.words.length > 2) throw new Fatal(`too many arguments for a ${copy ? "copy" : "rename"} operation`);
  if (a.words.length === 1 && !repo.branch) throw new Fatal(`cannot ${copy ? "copy" : "rename"} the current branch while not on any.`);
  const [from, to] = a.words.length === 1 ? [repo.branch!, a.words[0]] : [branchNamed(repo, a.words[0]), a.words[1]];
  if (!validName(to)) throw new Fatal(`'${to}' is not a valid branch name`);
  const [old, next] = [`refs/heads/${from}`, `refs/heads/${to}`];
  const oid = repo.refs.get(old);
  if (!oid) {
    if (repo.branch !== from) throw new Fatal(`no ${copy ? "branch" : "branch"} named '${from}'`);
    if (copy) throw new Fatal(`no commit on branch '${from}' yet`);
    // Before the first commit there is only the name.
    repo.refs.setSymbolic("HEAD", next);
    return;
  }
  if (repo.refs.get(next) && old !== next) {
    if (!force) throw new Fatal(`a branch named '${to}' already exists`);
    if (repo.branch === to) throw new Fatal(`cannot force update the branch '${to}' used by worktree at '${repo.workTree}'`);
    repo.refs.delete(next);
    forgetBranch(repo, to);
  }
  if (copy) {
    const history = repo.refs.history(old);
    repo.refs.update(next, oid, "");
    repo.refs.writeHistory(next, [{ old: oid, oid, who: repo.who("committer", false), message: `Branch: copied ${old} to ${next}` }, ...history]);
    for (const s of repo.config.settings.filter((x) => x.key.startsWith(`branch.${from}.`) && x.scope === "local")) repo.config.set(`branch.${to}.${s.key.slice(`branch.${from}.`.length)}`, s.value ?? "true");
    return;
  }
  repo.refs.rename(old, next, `Branch: renamed ${old} to ${next}`);
  repo.config.editSection(`branch.${from}`, `branch.${to}`);
};

export const branch: Sub = {
  name: "branch",
  about: "List, create, or delete branches",
  usage: ["git branch [<options>] [-r | -a] [--merged] [--no-merged]", "git branch [<options>] [-f] [--recurse-submodules] <branch-name> [<start-point>]", "git branch [<options>] [-l] [<pattern>...]", "git branch [<options>] [-r] (-d | -D) <branch-name>...", "git branch [<options>] (-m | -M) [<old-branch>] <new-branch>", "git branch [<options>] (-c | -C) [<old-branch>] <new-branch>", "git branch [<options>] [-r | -a] [--points-at]", "git branch [<options>] [-r | -a] [--format]"],
  options: [
    ["Generic options"],
    ["-v, --[no-]verbose", "show hash and subject, give twice for upstream branch"], ["-q, --[no-]quiet", "suppress informational messages"], ["-t, --[no-]track[=<mode>]", "set branch tracking configuration"], ["-u, --[no-]set-upstream-to <upstream>", "change the upstream info"], ["--[no-]unset-upstream", "unset the upstream info"], ["-r, --remotes", "act on remote-tracking branches"],
    [],
    ["Specific git-branch actions:"],
    ["-a, --all", "list both remote-tracking and local branches"], ["-d, --[no-]delete", "delete fully merged branch"], ["-D", "delete branch (even if not merged)"], ["-m, --[no-]move", "move/rename a branch and its reflog"], ["-M", "move/rename a branch, even if target exists"], ["-c, --[no-]copy", "copy a branch and its reflog"], ["-C", "copy a branch, even if target exists"], ["-l, --[no-]list", "list branch names"], ["--[no-]show-current", "show current branch name"], ["--[no-]edit-description", "edit the description for the branch"], ["-f, --[no-]force", "force creation, move/rename, deletion"],
    ...FILTERS,
  ],
  details: "A branch is a name for a commit that moves forward when you commit on it. Making one costs nothing: it is a file with 40 letters in .git/refs/heads.",
  examples: [["git branch", "the branches; * is the one you are on"], ["git branch topic", "a new one here, without moving to it"], ["git branch -vv", "with the last commit and what each follows"], ["git branch -d topic", "delete one that is merged"], ["git branch -m old new", "rename"]],
  pages: (a) => a.words.length === 0 || a.has("list"),
  *run(a, git): Running<number | void> {
    const { repo } = git;
    if (a.has("show-current")) {
      if (repo.branch) git.out(`${repo.branch}\n`);
      return;
    }
    if (a.has("delete", "D")) return deleteBranches(git, a);
    if (a.has("move", "M", "copy", "C")) return renameBranch(git, a, a.has("copy", "C"));
    if (a.has("set-upstream-to")) {
      const name = a.words[0] === undefined ? repo.branch : branchNamed(repo, a.words[0]);
      if (!name) throw new Fatal("could not set upstream of HEAD to " + a.text("set-upstream-to") + " when it does not point to any branch");
      if (!repo.refs.get(`refs/heads/${name}`)) throw new Fatal(a.words[0] === undefined ? `no commit on branch '${name}' yet` : `branch '${name}' does not exist`);
      const upstream = a.text("set-upstream-to")!;
      const ref = refNamed(repo, upstream);
      if (!ref) {
        git.err(`fatal: the requested upstream branch '${upstream}' does not exist\n`);
        git.hint("setUpstreamFailure", '\nIf you are planning on basing your work on an upstream\nbranch that already exists at the remote, you may need to\nrun "git fetch" to retrieve it.\n\nIf you are planning to push out a new local branch that\nwill track its remote counterpart, you may want to use\n"git push -u" to set the upstream config as you push.\nDisable this message with "git config advice.setUpstreamFailure false"');
        return 128;
      }
      const said = follow(repo, name, ref);
      if (said.startsWith("warning")) git.err(said);
      else if (!a.has("quiet")) git.out(said);
      return;
    }
    if (a.has("unset-upstream")) {
      const name = a.words[0] ?? repo.branch;
      if (!name || !upstreamOf(repo, name)) throw new Fatal(`branch '${name}' has no upstream information`);
      repo.config.unset(`branch.${name}.remote`);
      repo.config.unset(`branch.${name}.merge`);
      return;
    }
    if (a.has("edit-description")) {
      const name = a.words[0] ?? repo.branch;
      if (!name || !localBranch(repo, name)) throw new Failed(`error: no branch named '${name}'\n`);
      const file = `${repo.gitDir}/EDIT_DESCRIPTION`;
      repo.files.write(file, `${repo.config.get(`branch.${name}.description`) ?? ""}\n# Please edit the description for the branch\n#   ${name}\n# Lines starting with '#' will be stripped.\n`);
      yield* git.edit(file);
      const text = cleanMessage(repo.files.read(file) ?? "", "strip");
      repo.files.remove(file);
      if (text) repo.config.set(`branch.${name}.description`, text);
      else repo.config.unset(`branch.${name}.description`);
      return;
    }
    if (a.words.length === 0 || a.has("list", "remotes", "all", "merged", "no-merged", "contains", "no-contains", "points-at", "format")) return listBranches(git, a);
    if (a.words.length > 2) throw new Failed("usage: git branch [<options>] [-f] <branch-name> [<start-point>]\n", 129);
    const [name, start = "HEAD"] = a.words;
    if (a.has("force") && repo.branch === name) throw new Fatal(`cannot force update the branch '${name}' used by worktree at '${repo.workTree}'`);
    if (!repo.head && start === "HEAD") throw new Fatal(`not a valid object name: '${repo.branch}'`);
    const from = start === "HEAD" && a.has("track") && repo.branch ? repo.branch : branchNamed(repo, start);
    const { said } = createBranch(repo, name, from, { force: a.has("force"), track: a.no("track") ? false : a.has("track") || undefined });
    if (!a.has("quiet")) git.out(said);
  },
};

// ---- tag ------------------------------------------------------------------------------------------

export const tag: Sub = {
  name: "tag",
  about: "Create, list, delete or verify a tag object signed with GPG",
  usage: ["git tag [-a] [-f] [-m <msg> | -F <file>] [-e]\n               <tagname> [<commit> | <object>]", "git tag -d <tagname>...", "git tag [-n[<num>]] -l [--contains <commit>] [--no-contains <commit>]\n               [--points-at <object>] [--sort=<key>]\n               [--format=<format>] [--merged <commit>] [--no-merged <commit>]\n               [<pattern>...]"],
  options: [["-l, --list", "list tag names"], ["-n[<n>]", "print <n> lines of each tag message"], ["-d, --delete", "delete tags"], ["-v, --verify", "verify tags"], [], ["Tag creation options"], ["-a, --[no-]annotate", "annotated tag, needs a message"], ["-m, --message <message>", "tag message"], ["-F, --[no-]file <file>", "read message from file"], ["-e, --[no-]edit", "force edit of tag message"], ["-f, --[no-]force", "replace the tag if exists"], [], ["Tag listing options"], ...FILTERS.map((r): Row => (r.length === 2 ? [r[0], r[1].replace("branches", "tags")] : r))],
  details: "A tag marks a commit and stays there: a version, most of the time. With -a or -m it is an object of its own, with a message, an author and a date.",
  examples: [["git tag -a v1.0 -m 'First version'", "mark this commit"], ["git tag", "list them"], ["git show v1.0", "see one"], ["git push origin v1.0", "tags are not pushed unless you ask"]],
  pages: (a) => a.words.length === 0 || a.has("list", "n"),
  *run(a, git): Running<number | void> {
    const { repo } = git;
    if (a.has("delete")) {
      const lost = a.words.filter((name) => !repo.refs.get(`refs/tags/${name}`));
      git.err(lost.map((name) => `error: tag '${name}' not found.\n`).join(""));
      for (const name of a.words.filter((n) => !lost.includes(n))) {
        const oid = repo.refs.get(`refs/tags/${name}`)!;
        repo.refs.delete(`refs/tags/${name}`);
        git.out(`Deleted tag '${name}' (was ${repo.short(oid)})\n`);
      }
      return lost.length > 0 ? 1 : 0;
    }
    if (a.has("verify")) {
      let failed = false;
      for (const name of a.words) {
        const oid = repo.refs.get(`refs/tags/${name}`);
        git.err(!oid ? `error: tag '${name}' not found.\n` : repo.objects.get(oid).type !== "tag" ? `error: ${name}: cannot verify a non-tag object of type commit.\n` : "error: no signature found\n");
        failed = true;
      }
      return failed ? 1 : 0;
    }
    if (a.words.length === 0 && a.has("annotate", "message", "file", "force", "edit")) throw new Failed(usageText(tag.usage, tag.options!), 129);
    const lists = a.has("list", "n", "contains", "no-contains", "merged", "no-merged", "points-at", "format");
    if (lists || a.words.length === 0) {
      git.colour(a.no("color") ? false : a.has("color") ? a.text("color") ?? "always" : undefined);
      const refs = sortRefs(repo, filterRefs(repo, a, repo.refs.list("refs/tags/"), shortRef), a.all("sort").length > 0 ? a.all("sort") : [repo.config.get("tag.sort") ?? "refname"]);
      const format = a.text("format");
      const count = a.has("n") ? Number(a.text("n") ?? 1) : 0;
      git.out(refs.map((r) => {
        if (format !== undefined) return `${fillRef(repo, r, format, git.coloured)}\n`;
        if (!count) return `${shortRef(r[0])}\n`;
        const o = repo.objects.get(r[1]);
        const message = o.type === "tag" ? repo.objects.tag(r[1]).message : o.type === "commit" ? repo.objects.commit(r[1]).message : "";
        return `${shortRef(r[0]).padEnd(15)} ${message.trimEnd().split("\n").slice(0, count).join("\n    ")}\n`;
      }).join(""));
      return;
    }
    if (a.words.length > 2) throw new Fatal("too many arguments");
    const [name, start = "HEAD"] = a.words;
    if (!validName(name)) throw new Fatal(`'${name}' is not a valid tag name.`);
    let oid = tryRevision(repo, start);
    if (!oid || !repo.objects.has(oid)) throw new Fatal(`Failed to resolve '${start}' as a valid ref.`);
    const old = repo.refs.get(`refs/tags/${name}`);
    if (old && !a.has("force")) throw new Fatal(`tag '${name}' already exists`);
    if (a.has("annotate", "message", "file")) {
      let text = a.all("message").join("\n\n");
      const file = `${repo.gitDir}/TAG_EDITMSG`;
      if (a.text("file") !== undefined) {
        const read = git.session.readForRedirect(a.text("file")!);
        if ("error" in read) throw new Fatal(`could not open or read '${a.text("file")}': ${read.error}`);
        text = read.content;
      }
      if (a.has("edit") || !a.has("message", "file")) {
        repo.files.write(file, `${text}\n#\n# Write a message for tag:\n#   ${name}\n# Lines starting with '#' will be ignored.\n`);
        yield* git.edit(file);
        text = repo.files.read(file) ?? "";
        if (!cleanMessage(text, "strip")) throw new Fatal("no tag message?");
      }
      oid = repo.objects.write("tag", tagBody({ object: oid, type: repo.objects.get(oid).type, tag: name, tagger: repo.who("committer"), message: cleanMessage(text, "strip") }));
      repo.files.remove(file);
    }
    repo.refs.update(`refs/tags/${name}`, oid);
    if (old && old !== oid) git.out(`Updated tag '${name}' (was ${repo.short(old)})\n`);
  },
};

export const forEachRef: Sub = {
  name: "for-each-ref",
  about: "Output information on each ref",
  usage: ["git for-each-ref [<options>] [<pattern>]", "git for-each-ref [--points-at <object>]", "git for-each-ref [--merged [<commit>]] [--no-merged [<commit>]]", "git for-each-ref [--contains [<commit>]] [--no-contains [<commit>]]"],
  options: [["--[no-]count <n>", "show only <n> matched refs"], ...FILTERS],
  examples: [["git for-each-ref --sort=-committerdate refs/heads", "branches, the last used first"], ["git for-each-ref --format='%(refname:short) %(upstream:track)'", "what each is ahead or behind"]],
  pages: true,
  run(a, git) {
    const { repo } = git;
    git.colour(a.has("color") ? a.text("color") ?? "always" : undefined);
    const under = (ref: string) => a.words.length === 0 || a.words.some((w) => (hasGlob(w) ? globRegex(w).test(ref) : ref === w || ref.startsWith(w.endsWith("/") ? w : `${w}/`)));
    const refs = repo.refs.list().filter(([ref]) => under(ref));
    const plain = Object.assign(Object.create(Object.getPrototypeOf(a)) as Args, a, { rest: [], after: null });
    const shown = sortRefs(repo, filterRefs(repo, plain, refs, (r) => r), a.all("sort")).slice(0, a.number("count"));
    const format = a.text("format") ?? "%(objectname) %(objecttype)\t%(refname)";
    git.out(shown.map((r) => `${fillRef(repo, r, format, git.coloured)}\n`).join(""));
  },
};

export const showRef: Sub = {
  name: "show-ref",
  about: "List references in a local repository",
  usage: ["git show-ref [--head] [-d | --dereference]\n                    [-s | --hash[=<n>]] [--tags]\n                    [--heads] [--] [<pattern>...]", "git show-ref --verify [-q | --quiet] [--] [<ref>...]"],
  options: [["--[no-]tags", "only show tags (can be combined with heads)"], ["--[no-]heads", "only show heads (can be combined with tags)"], ["--verify", "stricter reference checking, requires exact ref path"], ["--head", "show the HEAD reference, even if it would be filtered out"], ["-d, --[no-]dereference", "dereference tags into object IDs"], ["-s, --[no-]hash[=<n>]", "only show SHA1 hash using <n> digits"], ["-q, --[no-]quiet", "do not print results to stdout (useful with --verify)"]],
  examples: [["git show-ref", "every ref and its id"], ["git show-ref --verify --quiet refs/heads/topic", "in a script: is there such a branch?"]],
  run(a, git) {
    const { repo } = git;
    const line = (ref: string, oid: string) => (a.has("hash") ? `${oid.slice(0, a.number("hash") ?? 40)}\n` : `${oid} ${ref}\n`);
    if (a.has("verify")) {
      for (const ref of a.words) {
        const oid = repo.refs.get(ref);
        if (!oid) {
          if (a.has("quiet")) return 1;
          throw new Fatal(`'${ref}' - not a valid ref`);
        }
        if (!a.has("quiet")) git.out(line(ref, oid));
      }
      return;
    }
    const wanted = (ref: string) => (!a.has("tags", "heads") || (a.has("tags") && ref.startsWith("refs/tags/")) || (a.has("heads") && ref.startsWith("refs/heads/"))) && (a.words.length === 0 || a.words.some((w) => ref === w || ref.endsWith(`/${w}`)));
    const found: RefItem[] = [...(a.has("head") && repo.head ? [["HEAD", repo.head] as RefItem] : []), ...repo.refs.list().filter(([ref]) => wanted(ref))];
    if (!a.has("quiet")) git.out(found.map(([ref, oid]) => line(ref, oid) + (a.has("dereference") && repo.objects.get(oid).type === "tag" ? line(`${ref}^{}`, repo.objects.peel(oid)) : "")).join(""));
    return found.length > 0 ? 0 : 1;
  },
};
