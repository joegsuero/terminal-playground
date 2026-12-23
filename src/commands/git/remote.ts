/** Working with other repositories: clone, remote, fetch, pull, push and ls-remote. */
import { follow } from "@/lib/git/branches";
import { workChanges } from "@/lib/git/changes";
import { createRepository } from "@/lib/git/create";
import { Failed, Fatal, plural } from "@/lib/git/errors";
import { Files } from "@/lib/git/files";
import { ZERO } from "@/lib/git/objects";
import { validName } from "@/lib/git/refs";
import { fetchSpecs, mapRef, parseRefspec, pushRemote, Refspec, remoteNames, trackingRef, upstreamOf } from "@/lib/git/remotes";
import { Repo } from "@/lib/git/repo";
import { refNamed, tryRevision } from "@/lib/git/revision";
import { rebaseState } from "@/lib/git/status";
import { connect, missingObjects, parseAddress, receiving, Remote, sending } from "@/lib/git/transport";
import { aheadBehind, isAncestor } from "@/lib/git/walk";
import { moveTo } from "@/lib/git/worktree";
import type { Running } from "@/lib/process";
import { unmergedStop } from "./commit";
import type { Git, Sub } from "./context";
import { intoText, mergeInto, mergeSubject, stagedPaths } from "./merge";
import type { Args, Row } from "./options";
import { parseArgs, usageText } from "./options";
import { rebase } from "./rebase";

const NAME_WIDTH = 10;

/** One row of what fetch and push tell: " * [new branch]      topic -> origin/topic". */
const row = (mark: string, what: string, from: string, to: string, note = "", width = 0) => ` ${mark} ${what.padEnd(17)} ${from.padEnd(width)} -> ${to}${note && `${width ? "  " : " "}(${note})`}\n`;

const shortOf = (ref: string) => ref.replace(/^refs\/(heads|tags|remotes)\//, "");

/** The address a remote or a word on the line stands for. */
const urlOf = (repo: Repo, name: string, push = false): string => {
  const own = (push && repo.config.get(`remote.${name}.pushurl`)) || repo.config.get(`remote.${name}.url`) || name;
  // url.X.insteadOf: people keep short names for long addresses.
  for (const base of repo.config.sections("url")) {
    const short = repo.config.all(`url.${base}.insteadof`).find((s) => own.startsWith(s));
    if (short !== undefined) return base + own.slice(short.length);
  }
  return own;
};

// ---- fetch ------------------------------------------------------------------------------------

interface FetchOptions {
  specs?: Refspec[];
  tags?: boolean;
  prune?: boolean;
  dryRun?: boolean;
  quiet?: boolean;
  verbose?: boolean;
  force?: boolean;
  depth?: number;
}

/** What a fetch brought, for `git pull`: the commits to merge and how they are called. */
interface Fetched {
  heads: { oid: string; text: string; ref: string }[];
  url: string;
  failed: boolean;
}

const fetchFrom = (git: Git, name: string, o: FetchOptions): Fetched => {
  const { repo } = git;
  const url = urlOf(repo, name);
  const there = connect(repo.files, url);
  const theirs = there.repo.refs.list().filter(([ref]) => /^refs\/(heads|tags)\//.test(ref));
  const configured = repo.config.get(`remote.${name}.url`) !== undefined ? fetchSpecs(repo, name) : [];
  const asked = o.specs ?? [];
  const wanted: { ref: string; oid: string; to: string | null; force: boolean; asked: boolean }[] = [];
  for (const spec of asked) {
    const matches = spec.from.includes("*") ? theirs.filter(([r]) => mapRef(spec, r)) : [];
    if (spec.from.includes("*")) for (const [ref, oid] of matches) wanted.push({ ref, oid, to: mapRef(spec, ref), force: spec.force, asked: true });
    else {
      const from = spec.from || "HEAD";
      const ref = from === "HEAD" ? "HEAD" : [from, `refs/tags/${from}`, `refs/heads/${from}`].find((r) => theirs.some(([t]) => t === r));
      const oid = ref === "HEAD" ? there.repo.head : ref ? there.repo.refs.get(ref) : /^[0-9a-f]{40}$/.test(from) && there.repo.objects.has(from) ? from : null;
      if (!oid) throw new Fatal(`couldn't find remote ref ${from}`);
      const to = spec.to && (spec.to.startsWith("refs/") ? spec.to : `refs/${(ref ?? "").startsWith("refs/tags/") ? "tags" : "heads"}/${spec.to}`);
      wanted.push({ ref: ref ?? from, oid, to: to || null, force: spec.force, asked: true });
    }
  }
  // What the remote is followed by, even when only some of it was asked for.
  for (const spec of configured) {
    for (const [ref, oid] of theirs) {
      const to = mapRef(spec, ref);
      if (to && (asked.length === 0 || wanted.some((w) => w.asked && w.ref === ref))) wanted.push({ ref, oid, to, force: spec.force, asked: false });
    }
  }
  if (configured.length === 0 && asked.length === 0) wanted.push({ ref: "HEAD", oid: there.repo.head ?? ZERO, to: null, force: false, asked: true });
  if (o.tags) for (const [ref, oid] of theirs) if (ref.startsWith("refs/tags/")) wanted.push({ ref, oid, to: ref, force: false, asked: false });

  const { objects, cut } = missingObjects(there.repo, repo, [...new Set(wanted.map((w) => w.oid).filter((x) => x !== ZERO))], o.depth);
  // Tags of the commits that come, come too.
  const follows = (oid: string) => {
    const commit = there.repo.objects.commitOf(oid);
    return commit !== null && (objects.has(commit) || repo.objects.has(commit));
  };
  if (!o.tags && configured.length > 0) for (const [ref, oid] of theirs) if (ref.startsWith("refs/tags/") && !repo.refs.get(ref) && follows(oid) && !wanted.some((w) => w.to === ref)) wanted.push({ ref, oid, to: ref, force: false, asked: false });
  for (const w of wanted) if (w.ref.startsWith("refs/tags/")) for (const [oid, x] of missingObjects(there.repo, repo, [w.oid]).objects) objects.set(oid, x);

  if (!o.dryRun) {
    if (objects.size > 0 && there.far && git.live && !o.quiet) git.err(receiving(objects, true));
    keep(repo, objects);
    if (cut.length > 0) repo.setState("shallow", [...new Set([...repo.objects.shallow, ...cut])].map((c) => `${c}\n`).join(""));
  }

  const rows: { mark: string; what: string; from: string; to: string; note?: string }[] = [];
  let failed = false;
  if (o.prune) {
    for (const spec of configured) {
      for (const [ref] of repo.refs.list()) {
        const from = mapRef(spec, ref, true);
        if (!from || theirs.some(([t]) => t === from) || repo.refs.symbolic(ref)) continue;
        if (!o.dryRun) repo.refs.delete(ref);
        rows.push({ mark: "-", what: "[deleted]", from: "(none)", to: shortOf(ref) });
      }
    }
  }
  const objectsHave = (oid: string) => repo.objects.has(oid) || objects.has(oid);
  for (const w of wanted.sort((a, b) => Number(b.asked) - Number(a.asked))) {
    const kind = w.ref.startsWith("refs/tags/") ? "tag" : "branch";
    const from = shortOf(w.ref);
    if (!w.to) {
      rows.push({ mark: "*", what: w.ref === "HEAD" ? "branch" : kind, from, to: "FETCH_HEAD" });
      continue;
    }
    const old = repo.refs.get(w.to);
    const to = shortOf(w.to);
    if (old === w.oid) {
      if (o.verbose) rows.push({ mark: "=", what: "[up to date]", from, to });
      continue;
    }
    if (w.to === `refs/heads/${repo.branch}` && repo.workTree) throw new Fatal(`refusing to fetch into branch '${w.to}' checked out at '${repo.workTree}'`);
    const set = (message: string) => void (o.dryRun || repo.refs.update(w.to!, w.oid, message));
    if (!old) {
      rows.push({ mark: "*", what: kind === "tag" ? "[new tag]" : "[new branch]", from, to });
      set(`fetch${name === "origin" ? "" : ` ${name}`}: storing head`);
      continue;
    }
    if (kind === "tag" && w.to.startsWith("refs/tags/")) {
      const forced = w.force || o.force;
      rows.push(forced ? { mark: "t", what: "[tag update]", from, to } : { mark: "!", what: "[rejected]", from, to, note: "would clobber existing tag" });
      if (forced) set("fetch: updating tag");
      else failed = true;
      continue;
    }
    const range = (dots: string) => `${repo.short(old)}${dots}${repo.short(w.oid)}`;
    if (objectsHave(w.oid) && !o.dryRun ? isAncestor(repo, old, w.oid) : there.repo.objects.has(old) && isAncestor(there.repo, old, w.oid)) {
      rows.push({ mark: " ", what: range(".."), from, to });
      set(`fetch${name === "origin" ? "" : ` ${name}`}: fast-forward`);
    } else if (w.force || o.force) {
      rows.push({ mark: "+", what: range("..."), from, to, note: "forced update" });
      set(`fetch${name === "origin" ? "" : ` ${name}`}: forced-update`);
    } else {
      rows.push({ mark: "!", what: "[rejected]", from, to, note: "non-fast-forward" });
      failed = true;
    }
  }
  if (rows.length > 0 && !o.quiet) {
    const width = Math.max(NAME_WIDTH, ...rows.map((r) => r.from.length));
    git.err(`From ${there.shown}\n${rows.map((r) => row(r.mark, r.what, r.from, r.to, r.note, width)).join("")}`);
  }

  // ---- What a merge would take
  const upstream = repo.branch ? upstreamOf(repo, repo.branch) : null;
  const heads = (asked.length > 0 ? wanted.filter((w) => w.asked) : wanted.filter((w) => !w.ref.startsWith("refs/tags/"))).map((w) => ({
    oid: w.oid,
    ref: w.ref,
    text: w.ref === "HEAD" ? there.shown : `${w.ref.startsWith("refs/tags/") ? "tag" : "branch"} '${shortOf(w.ref)}' of ${there.shown}`,
    merge: asked.length > 0 || w.ref === "HEAD" || (upstream?.remote === name && upstream.merge === w.ref),
  }));
  if (!o.dryRun) repo.setState("FETCH_HEAD", [...heads].sort((a, b) => Number(b.merge) - Number(a.merge)).map((h) => `${h.oid}\t${h.merge ? "" : "not-for-merge"}\t${h.text}\n`).join(""));
  return { heads: heads.filter((h) => h.merge), url: there.shown, failed };
};

/** Store what came: a few objects as they are, many in a pack. */
const keep = (repo: Repo, objects: ReturnType<typeof missingObjects>["objects"]): void => {
  if (objects.size >= 20) repo.objects.writePack(objects);
  else for (const { type, body } of objects.values()) repo.objects.write(type, body);
};

const FETCH_OPTIONS: Row[] = [["-v, --[no-]verbose", "be more verbose"], ["-q, --[no-]quiet", "be more quiet"], ["--[no-]all", "fetch from all remotes"], ["-f, --[no-]force", "force overwrite of local reference"], ["-t, --[no-]tags", "fetch all tags and associated objects"], ["-n", "do not fetch all tags (--no-tags)"], ["-p, --[no-]prune", "prune remote-tracking branches no longer on remote"], ["--[no-]dry-run", "dry run"], ["--[no-]depth <depth>", "deepen history of shallow clone"], ["--[no-]unshallow", "convert to a complete repository"]];

/** The remote a fetch or a pull without one uses. */
const usualRemote = (repo: Repo): string => {
  const set = repo.branch && repo.config.get(`branch.${repo.branch}.remote`);
  const names = remoteNames(repo);
  return set || (names.length === 1 ? names[0] : "origin");
};

const optionsFor = (git: Git, a: Args, name: string): FetchOptions => ({
  tags: a.has("tags"),
  prune: a.has("prune") || (!a.no("prune") && git.config.bool(`remote.${name}.prune`, git.config.bool("fetch.prune"))),
  dryRun: a.has("dry-run"),
  quiet: a.has("quiet"),
  verbose: a.has("verbose"),
  force: a.has("force"),
  depth: a.number("depth"),
});

export const fetch: Sub = {
  name: "fetch",
  about: "Download objects and refs from another repository",
  usage: ["git fetch [<options>] [<repository> [<refspec>...]]", "git fetch [<options>] <group>", "git fetch --multiple [<options>] [(<repository> | <group>)...]", "git fetch --all [<options>]"],
  options: FETCH_OPTIONS,
  details: "It brings the commits of the other repository and moves origin/main and its like. Your own branches and files do not change: that is what merge, or pull, is for.",
  examples: [["git fetch", "what is new in origin"], ["git log HEAD..origin/main", "look at it before merging"], ["git fetch --prune", "forget the branches that were deleted there"]],
  run(a, git) {
    const { repo } = git;
    if (a.has("all")) {
      if (a.words.length > 0) throw new Fatal("fetch --all does not take a repository argument");
      const names = remoteNames(repo);
      let failed = false;
      for (const name of names) {
        if (names.length > 1 && !a.has("quiet")) git.out(`Fetching ${name}\n`);
        try {
          failed = fetchFrom(git, name, optionsFor(git, a, name)).failed || failed;
        } catch (e) {
          if (!(e instanceof Fatal)) throw e;
          git.err(`${e.text}error: could not fetch ${name}\n`);
          failed = true;
        }
      }
      return failed ? 1 : 0;
    }
    const [name = usualRemote(repo), ...specs] = a.words;
    if (a.words.length === 0 && remoteNames(repo).length === 0 && !repo.config.get("branch." + repo.branch + ".remote")) return;
    const options = optionsFor(git, a, name);
    if (a.has("unshallow")) {
      if (repo.objects.shallow.size === 0) throw new Fatal("--unshallow on a complete repository does not make sense");
      const there = connect(repo.files, urlOf(repo, name));
      const old = [...repo.objects.shallow];
      repo.clearState("shallow");
      keep(repo, missingObjects(there.repo, repo, old.flatMap((c) => there.repo.objects.commit(c).parents)).objects);
    }
    return fetchFrom(git, name, { ...options, specs: specs.map((s) => (s === "tag" ? "" : s)).filter(Boolean).map(parseRefspec) }).failed ? 1 : 0;
  },
};

// ---- clone ------------------------------------------------------------------------------------

export const clone: Sub = {
  name: "clone",
  about: "Clone a repository into a new directory",
  usage: ["git clone [<options>] [--] <repo> [<dir>]"],
  options: [["-v, --[no-]verbose", "be more verbose"], ["-q, --[no-]quiet", "be more quiet"], ["-n, --no-checkout", "don't create a checkout"], ["--[no-]bare", "create a bare repository"], ["-o, --[no-]origin <name>", "use <name> instead of 'origin' to track upstream"], ["-b, --[no-]branch <branch>", "checkout <branch> instead of the remote's HEAD"], ["--[no-]depth <depth>", "create a shallow clone of that depth"], ["--[no-]single-branch", "clone only one branch, HEAD or --branch"], ["--no-tags", "don't clone any tags, and make later fetches not to follow them"]],
  details: "Besides paths, this playground has https and ssh addresses of its own: https://github.com/octo-learn/recipe-book.git, https://github.com/octo-learn/hello-world.git and the empty https://github.com/user/my-project.git. They live in /srv/git, and nobody asks for a password.",
  examples: [["git clone https://github.com/octo-learn/recipe-book.git", "into recipe-book"], ["git clone https://github.com/octo-learn/recipe-book.git recipes", "into a directory of another name"], ["git clone --depth 1 https://github.com/octo-learn/recipe-book.git", "only the last commit"]],
  run(a, git) {
    const { session } = git;
    if (a.words.length === 0) throw new Failed(`fatal: You must specify a repository to clone.\n\n${usageText(clone.usage, clone.options!)}`, 129);
    if (a.words.length > 2) throw new Failed(`fatal: Too many arguments.\n\n${usageText(clone.usage, clone.options!)}`, 129);
    const [url] = a.words;
    const files = new Files(session);
    const quiet = a.has("quiet");
    const bare = a.has("bare");
    const address = parseAddress(url);
    const name = a.words[1] ?? url.replace(/\/+$/, "").replace(/\/?\.git$/, "").split(/[/:]/).pop()! + (bare ? ".git" : "");
    const dir = session.resolvePath(name);
    const origin = a.text("origin") ?? "origin";
    if (!validName(origin)) throw new Fatal(`'${origin}' is not a valid remote name`);
    let there: Remote | null = null;
    if (!address) {
      try {
        there = connect(files, url);
      } catch (e) {
        if (e instanceof Fatal) throw new Fatal(`repository '${url}' does not exist`);
        throw e;
      }
    }
    if (session.pathExists(dir) && (!session.isDirectory(dir) || files.list(dir).length > 0)) throw new Fatal(`destination path '${name}' already exists and is not an empty directory.`);
    if (!quiet) git.err(`Cloning into ${bare ? "bare repository " : ""}'${name}'...\n`);
    there ??= connect(files, url);

    const head = there.repo.refs.symbolic("HEAD");
    const asked = a.text("branch");
    const start = asked === undefined ? head : [`refs/heads/${asked}`, `refs/tags/${asked}`].find((r) => there!.repo.refs.get(r)) ?? null;
    if (asked !== undefined && !start) throw new Fatal(`Remote branch ${asked} not found in upstream ${origin}`);
    const depth = a.number("depth");
    if (depth !== undefined && depth < 1) throw new Fatal(`depth ${depth} is not a positive number`);
    const shallow = depth !== undefined && (there.far || url.startsWith("file://"));
    if (depth !== undefined && !shallow) git.err("warning: --depth is ignored in local clones; use file:// instead.\n");
    const single = a.has("single-branch") || (shallow && !a.no("single-branch"));

    const existed = session.pathExists(dir);
    const gitDir = bare ? dir : `${dir}/.git`;
    try {
      createRepository(session, gitDir, { bare, branch: "main" });
    } catch (e) {
      if (e instanceof Failed) throw new Fatal(`could not create work tree dir '${name}': ${session.problem}`);
      throw e;
    }
    const undo = () => void (existed ? files.remove(gitDir) : files.remove(dir));
    const repo = new Repo(session, { gitDir, workTree: bare ? null : dir });
    const from = address || url.includes("://") ? url : there.repo.workTree ?? there.repo.gitDir;
    repo.config.set(`remote.${origin}.url`, from);
    if (!bare) repo.config.set(`remote.${origin}.fetch`, single && start?.startsWith("refs/heads/") ? `+${start}:refs/remotes/${origin}/${shortOf(start)}` : `+refs/heads/*:refs/remotes/${origin}/*`);

    try {
      const refs = there.repo.refs.list().filter(([ref]) => ref.startsWith("refs/heads/") || (ref.startsWith("refs/tags/") && !a.no("tags") && !a.has("no-tags")));
      const taken = single ? refs.filter(([ref]) => ref === start) : refs;
      const { objects, cut } = missingObjects(there.repo, repo, taken.map(([, oid]) => oid), shallow ? depth : undefined);
      if (single) for (const [ref, oid] of refs) if (ref.startsWith("refs/tags/") && objects.has(there.repo.objects.commitOf(oid) ?? "")) {
          taken.push([ref, oid]);
          for (const [id, o] of missingObjects(there.repo, repo, [oid], 1).objects) if (!objects.has(id) && o.type === "tag") objects.set(id, o);
        }
      if (taken.length === 0 && !quiet) git.err("warning: You appear to have cloned an empty repository.\n");
      if (!quiet && there.far && git.live && objects.size > 0) git.err(receiving(objects, false));
      repo.objects.writePack(objects);
      if (cut.length > 0) repo.setState("shallow", cut.map((c) => `${c}\n`).join(""));
      const here = (ref: string) => (bare || ref.startsWith("refs/tags/") ? ref : `refs/remotes/${origin}/${shortOf(ref)}`);
      repo.refs.pack(taken.filter(([ref]) => ref !== start || bare || ref.startsWith("refs/tags/")).map(([ref, oid]): [string, string] => [here(ref), oid]));
      if (start?.startsWith("refs/heads/") && !bare && there.repo.refs.get(start)) repo.files.write(`${gitDir}/${here(start)}`, `${there.repo.refs.get(start)}\n`);
      if (!bare && head && taken.some(([ref]) => ref === head)) repo.refs.setSymbolic(`refs/remotes/${origin}/HEAD`, here(head));

      const oid = start ? there.repo.refs.get(start) : there.repo.head;
      const commit = oid && there.repo.objects.commitOf(oid);
      const branch = start?.startsWith("refs/heads/") ? shortOf(start) : null;
      if (branch !== null) {
        repo.refs.setSymbolic("HEAD", `refs/heads/${branch}`);
        if (!bare) {
          if (commit) repo.refs.update("HEAD", commit, `clone: from ${from}`);
          repo.config.set(`branch.${branch}.remote`, origin);
          repo.config.set(`branch.${branch}.merge`, `refs/heads/${branch}`);
        }
      } else if (commit) repo.refs.setHead({ oid: commit }, `clone: from ${from}`, ZERO);
      if (commit && !bare && !a.has("no-checkout")) moveTo(repo, new Map(), repo.filesOf(commit), { force: true, action: "checkout" });
      if (!quiet && !there.far) git.err("done.\n");
      if (branch === null && commit && !bare && !quiet) git.err(`Note: switching to '${commit}'.\n\nYou are in 'detached HEAD' state. You can look around, make experimental\nchanges and commit them, and you can discard any commits you make in this\nstate without impacting any branches by switching back to a branch.\n\nIf you want to create a new branch to retain commits you create, you may\ndo so (now or later) by using -c with the switch command. Example:\n\n  git switch -c <new-branch-name>\n\nOr undo this operation with:\n\n  git switch -\n\nTurn off this advice by setting config variable advice.detachedHead to false\n\n`);
    } catch (e) {
      undo();
      throw e;
    }
  },
};

// ---- remote -----------------------------------------------------------------------------------

export const remote: Sub = {
  name: "remote",
  about: "Manage set of tracked repositories",
  usage: ["git remote [-v | --verbose]", "git remote add [-t <branch>] [-m <master>] [-f] [--tags | --no-tags] [--mirror=<fetch|push>] <name> <url>", "git remote rename [--[no-]progress] <old> <new>", "git remote remove <name>", "git remote set-head <name> (-a | --auto | -d | --delete | <branch>)", "git remote [-v | --verbose] show [-n] <name>", "git remote prune [-n | --dry-run] <name>", "git remote [-v | --verbose] update [-p | --prune] [(<group> | <remote>)...]", "git remote get-url [--push] [--all] <name>", "git remote set-url [--push] <name> <newurl> [<oldurl>]"],
  options: [["-v, --[no-]verbose", "be verbose; must be placed before a subcommand"], ["-f, --[no-]fetch", "fetch the remote branches"], ["-a, --[no-]auto", "set refs/remotes/<name>/HEAD according to remote"], ["-d, --[no-]delete", "delete refs/remotes/<name>/HEAD"], ["-n, --[no-]dry-run", "dry run"], ["-p, --[no-]prune", "prune remotes after fetching"], ["--[no-]push", "manipulate push URLs"]],
  details: "A remote is a name for the address of another repository. A clone has one, origin.",
  examples: [["git remote -v", "the remotes and their addresses"], ["git remote add origin https://github.com/user/my-project.git", "give this repository somewhere to push to"], ["git remote show origin", "its branches, and what yours follow"], ["git remote set-url origin git@github.com:user/my-project.git", "change the address"]],
  *run(a, git): Running<number | void> {
    const { repo } = git;
    const { config } = repo;
    const [verb, ...rest] = a.words;
    const [name, value] = rest;
    const exists = (n: string) => config.settings.some((s) => s.key.startsWith(`remote.${n}.`));
    const need = (count: number) => {
      if (rest.length >= count) return;
      const line = remote.usage.find((u) => u.includes(` ${verb} `) || u.includes(` ${verb}`)) ?? remote.usage[0];
      throw new Failed(usageText([line], []), 129);
    };
    switch (verb) {
      case undefined:
        for (const n of remoteNames(repo)) git.out(a.has("verbose") ? `${n}\t${urlOf(repo, n)} (fetch)\n${n}\t${urlOf(repo, n, true)} (push)\n` : `${n}\n`);
        return;
      case "add":
        need(2);
        if (!validName(name)) throw new Fatal(`'${name}' is not a valid remote name`);
        if (exists(name)) throw new Failed(`error: remote ${name} already exists.\n`, 3);
        config.set(`remote.${name}.url`, value);
        config.set(`remote.${name}.fetch`, `+refs/heads/*:refs/remotes/${name}/*`);
        if (a.has("fetch")) {
          git.out(`Updating ${name}\n`);
          fetchFrom(git, name, {});
        }
        return;
      case "remove":
      case "rm": {
        need(1);
        if (!exists(name)) throw new Failed(`error: No such remote: '${name}'\n`, 2);
        config.editSection(`remote.${name}`, null);
        for (const b of config.sections("branch")) {
          if (config.get(`branch.${b}.remote`) !== name) continue;
          config.unset(`branch.${b}.remote`);
          config.unset(`branch.${b}.merge`);
        }
        for (const [ref] of repo.refs.list(`refs/remotes/${name}/`)) repo.refs.delete(ref);
        repo.files.remove(`${repo.commonDir}/refs/remotes/${name}`);
        return;
      }
      case "rename": {
        need(2);
        if (!exists(name)) throw new Failed(`error: No such remote: '${name}'\n`, 2);
        if (exists(value)) throw new Failed(`error: remote ${value} already exists.\n`, 3);
        const specs = config.all(`remote.${name}.fetch`);
        config.editSection(`remote.${name}`, `remote.${value}`);
        if (specs.length === 1) config.set(`remote.${value}.fetch`, specs[0].replace(`refs/remotes/${name}/`, `refs/remotes/${value}/`));
        for (const b of config.sections("branch")) if (config.get(`branch.${b}.remote`) === name) config.set(`branch.${b}.remote`, value);
        for (const [ref, oid] of repo.refs.list(`refs/remotes/${name}/`)) {
          const to = ref.replace(`refs/remotes/${name}/`, `refs/remotes/${value}/`);
          const target = repo.refs.symbolic(ref);
          repo.refs.delete(ref);
          if (target) repo.refs.setSymbolic(to, target.replace(`refs/remotes/${name}/`, `refs/remotes/${value}/`));
          else repo.refs.update(to, oid, `remote: renamed ${ref} to ${to}`);
        }
        repo.files.remove(`${repo.commonDir}/refs/remotes/${name}`);
        return;
      }
      case "get-url":
        need(1);
        if (!exists(name)) throw new Failed(`error: No such remote '${name}'\n`, 2);
        git.out(`${urlOf(repo, name, a.has("push"))}\n`);
        return;
      case "set-url":
        need(2);
        if (!exists(name)) throw new Failed(`error: No such remote '${name}'\n`, 2);
        config.set(`remote.${name}.${a.has("push") ? "pushurl" : "url"}`, value);
        return;
      case "prune":
        need(1);
        for (const n of rest) {
          const there = connect(repo.files, urlOf(repo, n));
          const gone = repo.refs.list(`refs/remotes/${n}/`).filter(([ref]) => !repo.refs.symbolic(ref) && !there.repo.refs.get(`refs/heads/${ref.slice(`refs/remotes/${n}/`.length)}`));
          if (gone.length > 0) git.out(`Pruning ${n}\nURL: ${urlOf(repo, n)}\n${gone.map(([ref]) => ` * [${a.has("dry-run") ? "would prune" : "pruned"}] ${shortOf(ref)}\n`).join("")}`);
          if (!a.has("dry-run")) for (const [ref] of gone) repo.refs.delete(ref);
        }
        return;
      case "update": {
        const names = rest.length > 0 ? rest : remoteNames(repo);
        for (const n of names) {
          if (names.length > 1) git.out(`Fetching ${n}\n`);
          fetchFrom(git, n, { prune: a.has("prune") });
        }
        return;
      }
      case "set-head": {
        need(1);
        const ref = `refs/remotes/${name}/HEAD`;
        if (a.has("delete")) {
          repo.refs.delete(ref);
          return;
        }
        const branch = a.has("auto") ? connect(repo.files, urlOf(repo, name)).repo.branch : value;
        if (!branch) throw new Failed(usageText([remote.usage[4]], []), 129);
        if (!repo.refs.get(`refs/remotes/${name}/${branch}`)) throw new Failed(`error: Not a valid ref: refs/remotes/${name}/${branch}\n`);
        repo.refs.setSymbolic(ref, `refs/remotes/${name}/${branch}`);
        if (a.has("auto")) git.out(`${name}/HEAD set to ${branch}\n`);
        return;
      }
      case "show":
        for (const n of rest.length > 0 ? rest : []) git.out(describeRemote(repo, n));
        if (rest.length === 0) git.out(remoteNames(repo).map((n) => `${n}\n`).join(""));
        return;
    }
    throw new Failed(`error: unknown subcommand: \`${verb}'\n${usageText(remote.usage, remote.options!)}`, 129);
  },
};

const describeRemote = (repo: Repo, name: string): string => {
  const { config } = repo;
  const url = urlOf(repo, name);
  const there = connect(repo.files, url).repo;
  const theirs = there.refs.list("refs/heads/").map(([ref]) => ref.slice(11));
  const known = repo.refs.list(`refs/remotes/${name}/`).filter(([ref]) => !repo.refs.symbolic(ref)).map(([ref]) => ref.slice(`refs/remotes/${name}/`.length));
  const all = [...new Set([...theirs, ...known])].sort();
  const width = (list: string[]) => Math.max(0, ...list.map((s) => s.length));
  let out = `* remote ${name}\n  Fetch URL: ${url}\n  Push  URL: ${urlOf(repo, name, true)}\n  HEAD branch: ${there.head ? there.branch ?? "(unknown)" : "(unknown)"}\n`;
  if (all.length > 0) {
    const state = (b: string) => (!theirs.includes(b) ? "stale (use 'git remote prune' to remove)" : known.includes(b) ? "tracked" : `new (next fetch will store in remotes/${name})`);
    out += `  Remote ${plural(all.length, "branch", "branches")}:\n${all.map((b) => `    ${(theirs.includes(b) ? b : `refs/remotes/${name}/${b}`).padEnd(width(all))} ${state(b)}\n`).join("")}`;
  }
  const mine = config.sections("branch").filter((b) => config.get(`branch.${b}.remote`) === name && config.get(`branch.${b}.merge`)).sort();
  if (mine.length > 0) out += `  Local ${plural(mine.length, "branch", "branches")} configured for 'git pull':\n${mine.map((b) => `    ${b.padEnd(width(mine))} ${/^(true|interactive|merges)$/.test(config.get(`branch.${b}.rebase`) ?? "") ? "rebases onto" : "merges with"} remote ${shortOf(config.get(`branch.${b}.merge`)!)}\n`).join("")}`;
  const pushed = repo.refs.list("refs/heads/").map(([ref, oid]) => ({ b: ref.slice(11), oid })).filter(({ b }) => theirs.includes(b));
  if (pushed.length > 0) {
    const state = ({ b, oid }: (typeof pushed)[number]) => {
      const now = there.refs.get(`refs/heads/${b}`)!;
      return now === oid ? "up to date" : !repo.objects.has(now) ? "local out of date" : isAncestor(repo, now, oid) ? "fast-forwardable" : "local out of date";
    };
    const names = pushed.map((p) => p.b);
    out += `  Local ${plural(pushed.length, "ref", "refs")} configured for 'git push':\n${pushed.map((p) => `    ${p.b.padEnd(width(names))} pushes to ${p.b.padEnd(width(names))} (${state(p)})\n`).join("")}`;
  }
  return out;
};

export const lsRemote: Sub = {
  name: "ls-remote",
  about: "List references in a remote repository",
  usage: ["git ls-remote [--heads] [--tags] [--refs] [-q | --quiet] [--symref]\n                     [<repository> [<patterns>...]]"],
  options: [["-q, --[no-]quiet", "do not print remote URL"], ["-t, --[no-]tags", "limit to tags"], ["-h, --[no-]heads", "limit to heads"], ["--[no-]refs", "do not show peeled tags"]],
  examples: [["git ls-remote origin", "what the remote has now, without fetching"]],
  run(a, git) {
    const repo = git.maybeRepo;
    const [name, ...patterns] = a.words;
    if (!name && !repo) throw new Fatal("No remote configured to list refs from.");
    const url = repo ? urlOf(repo, name ?? usualRemote(repo)) : name;
    const there = connect(new Files(git.session), url).repo;
    if (!name && !a.has("quiet")) git.err(`From ${url}\n`);
    const rows: string[] = there.head && !a.has("tags", "heads") ? [`${there.head}\tHEAD\n`] : [];
    for (const [ref, oid] of there.refs.list()) {
      if (a.has("tags", "heads") && !((a.has("tags") && ref.startsWith("refs/tags/")) || (a.has("heads") && ref.startsWith("refs/heads/")))) continue;
      rows.push(`${oid}\t${ref}\n`);
      if (there.objects.get(oid).type === "tag" && !a.has("refs")) rows.push(`${there.objects.peel(oid)}\t${ref}^{}\n`);
    }
    git.out(rows.filter((r) => patterns.length === 0 || patterns.some((p) => r.trimEnd().endsWith(`/${p}`) || r.trimEnd().endsWith(`\t${p}`))).join(""));
  },
};

// ---- push --------------------------------------------------------------------------------------

interface PushSpec {
  /** As it shows: "HEAD", "topic", "(delete)". */
  name: string;
  oid: string | null;
  /** The whole name there. */
  to: string;
  force: boolean;
  /** The branch here, to set what it follows. */
  branch: string | null;
}

const REJECTED = {
  behind: "Updates were rejected because the tip of your current branch is behind\nits remote counterpart. If you want to integrate the remote changes,\nuse 'git pull' before pushing again.\nSee the 'Note about fast-forwards' in 'git push --help' for details.",
  other: "Updates were rejected because a pushed branch tip is behind its remote\ncounterpart. If you want to integrate the remote changes, use 'git pull'\nbefore pushing again.\nSee the 'Note about fast-forwards' in 'git push --help' for details.",
  "fetch first": "Updates were rejected because the remote contains work that you do not\nhave locally. This is usually caused by another repository pushing to\nthe same ref. If you want to integrate the remote changes, use\n'git pull' before pushing again.\nSee the 'Note about fast-forwards' in 'git push --help' for details.",
  "already exists": "Updates were rejected because the tag already exists in the remote.",
};

/** What the other side writes: git puts "remote: " before each line, and spaces after it where it cannot clear the line. */
const saidThere = (git: Git, text: string) => text.split("\n").map((l) => `remote: ${l}${l && !git.live ? " ".repeat(8) : ""}\n`).join("");

/** What `git push` sends when nobody says. */
const usualPush = (git: Git, name: string, setsUpstream: boolean): Refspec[] => {
  const { repo } = git;
  const { branch, config } = repo;
  const mode = config.get("push.default") ?? "simple";
  if (mode === "nothing") throw new Fatal('You didn\'t specify any refspecs to push, and push.default is "nothing".');
  if (mode === "matching") return repo.refs.list("refs/heads/").filter(([ref]) => connect(repo.files, urlOf(repo, name, true)).repo.refs.get(ref)).map(([ref]) => ({ from: ref, to: ref, force: false }));
  if (!branch) throw new Fatal("You are not currently on a branch.\nTo push the history leading to the current (detached HEAD)\nstate now, use\n\n    git push " + name + " HEAD:<name-of-remote-branch>\n");
  const ref = `refs/heads/${branch}`;
  if (mode === "current" || setsUpstream) return [{ from: ref, to: ref, force: false }];
  const up = upstreamOf(repo, branch);
  const triangular = up !== null && up.remote !== name;
  if (mode === "simple" && (triangular || (!up && config.get(`branch.${branch}.remote`) === undefined && repo.config.get("remote.pushdefault")))) return [{ from: ref, to: ref, force: false }];
  if (!up) throw new Fatal(`The current branch ${branch} has no upstream branch.\nTo push the current branch and set the remote as upstream, use\n\n    git push --set-upstream ${name} ${branch}\n\nTo have this happen automatically for branches without a tracking\nupstream, see 'push.autoSetupRemote' in 'git help config'.\n`);
  if (mode === "simple" && up.merge !== ref) throw new Fatal(`The upstream branch of your current branch does not match\nthe name of your current branch.  To push to the upstream branch\non the remote, use\n\n    git push ${name} HEAD:${shortOf(up.merge)}\n\nTo push to the branch of the same name on the remote, use\n\n    git push ${name} HEAD\n\nTo choose either option permanently, see push.default in 'git help config'.\n\nTo avoid automatically configuring an upstream branch when its name\nwon't match the local branch, see option 'simple' of branch.autoSetupMerge\nin 'git help config'.\n`);
  return [{ from: ref, to: up.merge, force: false }];
};

export const push: Sub = {
  name: "push",
  about: "Update remote refs along with associated objects",
  usage: ["git push [<options>] [<repository> [<refspec>...]]"],
  options: [["-v, --[no-]verbose", "be more verbose"], ["-q, --[no-]quiet", "be more quiet"], ["--[no-]all", "push all branches"], ["--[no-]branches", "alias of --all"], ["-d, --[no-]delete", "delete refs"], ["--[no-]tags", "push tags (can't be used with --all or --branches or --mirror)"], ["-n, --[no-]dry-run", "dry run"], ["-f, --[no-]force", "force updates"], ["--[no-]force-with-lease[=<refname>:<expect>]", "require old value of ref to be at this value"], ["-u, --[no-]set-upstream", "set upstream for git pull/status"], ["--[no-]prune", "prune locally removed refs"], ["--no-verify", "bypass pre-push hook"], ["--[no-]follow-tags", "push missing but relevant tags"]],
  details: "The other side only takes commits that go after its own. When it has some that you do not, bring them first with git pull. --force replaces them, and others may lose work; --force-with-lease does it only if nobody has pushed since you last looked.",
  examples: [["git push", "send the commits of this branch"], ["git push -u origin topic", "a new branch, and follow it from now on"], ["git push origin v1.0", "a tag"], ["git push origin --delete topic", "delete a branch there"]],
  *run(a, git): Running<number | void> {
    const { repo } = git;
    const { config } = repo;
    const [given, ...words] = a.words;
    const name = given ?? pushRemote(repo, repo.branch);
    if (given === undefined && !remoteNames(repo).includes(name) && !config.get(`remote.${name}.url`)) throw new Fatal("No configured push destination.\nEither specify the URL from the command-line or configure a remote repository using\n\n    git remote add <name> <url>\n\nand then push using the remote name\n\n    git push <name>\n");
    const quiet = a.has("quiet");
    const verbose = a.has("verbose");
    const url = urlOf(repo, name, true);
    if (a.has("delete") && words.length === 0) throw new Fatal("--delete doesn't make sense without any refs");
    const auto = config.bool("push.autosetupremote") && repo.branch !== null && !upstreamOf(repo, repo.branch) && words.length === 0 && !a.has("tags", "all", "branches");
    const specs = a.has("all", "branches") ? repo.refs.list("refs/heads/").map(([ref]) => ({ from: ref, to: ref, force: false })) : words.length > 0 ? words.map((w) => (a.has("delete") ? { from: "", to: w, force: false } : { ...parseRefspec(w), to: w.includes(":") ? parseRefspec(w).to : "" })) : a.has("tags") && words.length === 0 ? [] : usualPush(git, name, a.has("set-upstream") || auto);
    const lost = specs.filter((s) => s.from !== "" && !tryRevision(repo, s.from));
    if (lost.length > 0) throw new Failed(`${lost.map((s) => `error: src refspec ${s.from} does not match any\n`).join("")}error: failed to push some refs to '${url}'\n`);
    const there = connect(repo.files, url);
    if (verbose) git.err(`Pushing to ${url}\n`);

    // ---- What goes where
    const wrong: string[] = [];
    const plan: PushSpec[] = [];
    for (const s of specs) {
      if (s.from === "") {
        const to = s.to.startsWith("refs/") ? s.to : [`refs/heads/${s.to}`, `refs/tags/${s.to}`].find((r) => there.repo.refs.get(r));
        if (!to || !there.repo.refs.get(to)) wrong.push(`error: unable to delete '${s.to}': remote ref does not exist\n`);
        else plan.push({ name: "", oid: null, to, force: true, branch: null });
        continue;
      }
      const ref = s.from === "HEAD" || s.from === "@" ? "HEAD" : refNamed(repo, s.from);
      const oid = tryRevision(repo, s.from)!;
      const branch = ref === "HEAD" ? repo.branch : ref?.startsWith("refs/heads/") ? ref.slice(11) : null;
      const full = ref === "HEAD" ? (repo.branch ? `refs/heads/${repo.branch}` : null) : ref;
      let to: string | null = s.to ? (s.to.startsWith("refs/") ? s.to : [`refs/heads/${s.to}`, `refs/tags/${s.to}`].find((r) => there.repo.refs.get(r)) ?? (full?.startsWith("refs/tags/") ? `refs/tags/${s.to}` : full ? `refs/heads/${s.to}` : null)) : full;
      if (to?.startsWith("refs/remotes/")) to = null;
      if (!to) throw new Failed(`error: The destination you provided is not a full refname (i.e.,\nstarting with "refs/"). We tried to guess what you meant by:\n\n- Looking for a ref that matches '${s.to || s.from}' on the remote side.\n- Checking if the <src> being pushed ('${s.from}')\n  is a ref in "refs/{heads,tags}/". If so we add a corresponding\n  refs/{heads,tags}/ prefix on the remote side.\n\nNeither worked, so we gave up. You must fully qualify the ref.\nhint: The <src> part of the refspec is a commit object.\nhint: Did you mean to create a new branch by pushing to\nhint: '${s.from}:refs/heads/${s.to || s.from}'?\nerror: failed to push some refs to '${url}'\n`);
      plan.push({ name: ref === "HEAD" ? "HEAD" : ref ? shortOf(ref) : s.from, oid, to, force: s.force, branch });
    }
    if (wrong.length > 0) throw new Failed(`${wrong.join("")}error: failed to push some refs to '${url}'\n`);
    if (a.has("tags")) for (const [ref, oid] of repo.refs.list("refs/tags/")) plan.push({ name: shortOf(ref), oid, to: ref, force: false, branch: null });
    if (a.has("follow-tags")) for (const [ref, oid] of repo.refs.list("refs/tags/")) if (repo.objects.get(oid).type === "tag" && !there.repo.refs.get(ref) && plan.some((p) => p.oid && isAncestor(repo, repo.objects.commitOf(oid) ?? "", p.oid))) plan.push({ name: shortOf(ref), oid, to: ref, force: false, branch: null });

    if (!a.has("no-verify")) {
      const lines = plan.map((p) => `${p.name ? repo.refs.expand(p.name) ?? p.name : "(delete)"} ${p.oid ?? ZERO} ${p.to} ${there.repo.refs.get(p.to) ?? ZERO}\n`).join("");
      if (!(yield* git.hook("pre-push", [name, url], lines))) throw new Failed(`error: failed to push some refs to '${url}'\n`);
    }

    // ---- Which of them the other side takes
    const lease = a.has("force-with-lease") ? a.text("force-with-lease") ?? "" : null;
    const rows: { order: number; text: string }[] = [];
    const hints = new Set<keyof typeof REJECTED>();
    const news: string[] = [];
    const send: PushSpec[] = [];
    const says: string[] = [];
    for (const p of plan) {
      const old = there.repo.refs.get(p.to);
      const to = shortOf(p.to);
      const reject = (reason: string, hint?: keyof typeof REJECTED, remoteSide = false) => {
        rows.push({ order: 2, text: row("!", remoteSide ? "[remote rejected]" : "[rejected]", p.name || to, to, reason) });
        if (hint) hints.add(hint);
      };
      if (p.oid === null) {
        rows.push({ order: 1, text: ` - ${"[deleted]".padEnd(17)} ${to}\n` });
        send.push(p);
        continue;
      }
      if (old === p.oid) {
        if (verbose) rows.push({ order: 0, text: row("=", "[up to date]", p.name, to) });
        continue;
      }
      if (!there.far && there.repo.workTree && there.repo.branch === to && p.to.startsWith("refs/heads/") && !/^(ignore|warn|updateInstead)$/i.test(there.repo.config.get("receive.denycurrentbranch") ?? "refuse")) {
        says.push(saidThere(git, `error: refusing to update checked out branch: ${p.to}\nerror: By default, updating the current branch in a non-bare repository\nis denied, because it will make the index and work tree inconsistent\nwith what you pushed, and will require 'git reset --hard' to match\nthe work tree to HEAD.\n\nYou can set the 'receive.denyCurrentBranch' configuration variable\nto 'ignore' or 'warn' in the remote repository to allow pushing into\nits current branch; however, this is not recommended unless you\narranged to update its work tree to match what you pushed in some\nother way.\n\nTo squelch this message and still keep the default behaviour, set\n'receive.denyCurrentBranch' configuration variable to 'refuse'.`));
        reject("branch is currently checked out", undefined, true);
        continue;
      }
      if (!old) {
        const isTag = p.to.startsWith("refs/tags/");
        rows.push({ order: 1, text: row("*", isTag ? "[new tag]" : p.to.startsWith("refs/heads/") ? "[new branch]" : "[new reference]", p.name, to) });
        if (!isTag) news.push(to);
        send.push(p);
        continue;
      }
      const forced = p.force || a.has("force");
      const range = (dots: string) => `${repo.short(old)}${dots}${repo.short(p.oid!)}`;
      if (lease !== null) {
        const [wanted, expected] = lease.split(":");
        if (!wanted || wanted === to) {
          const seen = expected !== undefined ? tryRevision(repo, expected) : repo.refs.get(trackingRef(repo, name, p.to) ?? "");
          if (seen !== old) {
            reject("stale info");
            continue;
          }
          rows.push({ order: 1, text: repo.objects.has(old) && isAncestor(repo, old, p.oid) ? row(" ", range(".."), p.name, to) : row("+", range("..."), p.name, to, "forced update") });
          send.push(p);
          continue;
        }
      }
      if (p.to.startsWith("refs/tags/") && !forced) {
        reject("already exists", "already exists");
        continue;
      }
      const known = repo.objects.has(old);
      if (known && isAncestor(repo, old, repo.objects.commitOf(p.oid) ?? "")) rows.push({ order: 1, text: row(" ", range(".."), p.name, to) });
      else if (forced) rows.push({ order: 1, text: row("+", range("..."), p.name, to, "forced update") });
      else if (!known) {
        reject("fetch first", "fetch first");
        continue;
      } else {
        reject("non-fast-forward", p.to === `refs/heads/${repo.branch}` ? "behind" : "other");
        continue;
      }
      send.push(p);
    }

    const upstreams = (): string => {
      if (!(a.has("set-upstream") || auto)) return "";
      return plan.filter((p) => p.oid && p.branch !== null && p.to.startsWith("refs/heads/") && (there.repo.refs.get(p.to) === p.oid || a.has("dry-run"))).map((p) => {
        const ref = trackingRef(repo, name, p.to);
        return ref && repo.refs.get(ref) ? follow(repo, p.branch!, ref) : "";
      }).join("");
    };
    if (rows.length > 0 && send.length === 0 && rows.every((r) => r.order === 0)) {
      git.err(`To ${url}\n${rows.map((r) => r.text).join("")}`);
      if (verbose) for (const p of plan) if (trackingRef(repo, name, p.to)) git.err(`updating local tracking ref '${trackingRef(repo, name, p.to)}'\n`);
    }
    if (!a.has("dry-run") && send.length > 0) {
      const { objects } = missingObjects(repo, there.repo, send.map((p) => p.oid).filter((o): o is string => o !== null));
      if (git.live && !quiet && send.some((p) => p.oid)) git.err(sending(objects));
      keep(there.repo, objects);
      for (const p of send) {
        if (p.oid) there.repo.refs.update(p.to, p.oid, "push");
        else there.repo.refs.delete(p.to);
        const ref = trackingRef(repo, name, p.to);
        if (!ref || config.get(`remote.${name}.url`) === undefined) continue;
        if (p.oid) repo.refs.update(ref, p.oid, "update by push");
        else if (repo.refs.get(ref)) repo.refs.delete(ref);
      }
    }
    if (says.length > 0) git.err(says.join(""));
    if (there.host === "github.com" && !quiet && git.live && !a.has("dry-run")) {
      const page = there.shown.replace(/^(?:ssh:\/\/)?git@github\.com[:/]/, "https://github.com/");
      const base = there.repo.branch;
      git.err(news.filter((b) => b !== base).map((b) => `remote: \nremote: Create a pull request for '${b}' on GitHub by visiting:\nremote:      ${page}/pull/new/${b}\nremote: \n`).join(""));
    }
    const failed = rows.some((r) => r.order === 2);
    if ((send.length > 0 || failed) && (!quiet || failed)) git.err(`To ${url}\n${[...rows].sort((x, y) => x.order - y.order).filter((r) => !quiet || r.order === 2).map((r) => r.text).join("")}`);
    const said = upstreams();
    if (!quiet) git.out(said);
    if (send.length === 0 && !failed) {
      if (!quiet) git.err("Everything up-to-date\n");
      return;
    }
    if (failed) {
      git.err(`error: failed to push some refs to '${url}'\n`);
      for (const h of hints) git.hint("pushUpdateRejected", REJECTED[h]);
      return 1;
    }
  },
};

// ---- pull ----------------------------------------------------------------------------------------

export const pull: Sub = {
  name: "pull",
  about: "Fetch from and integrate with another repository or a local branch",
  usage: ["git pull [<options>] [<repository> [<refspec>...]]"],
  options: [["-v, --[no-]verbose", "be more verbose"], ["-q, --[no-]quiet", "be more quiet"], [], ["Options related to merging"], ["-r, --[no-]rebase[=(false|true|merges|interactive)]", "incorporate changes by rebasing rather than merging"], ["-n", "do not show a diffstat at the end of the merge"], ["--[no-]stat", "show a diffstat at the end of the merge"], ["--[no-]squash", "create a single commit instead of doing a merge"], ["--[no-]commit", "perform a commit if the merge succeeds (default)"], ["--[no-]edit", "edit message before committing"], ["--[no-]ff", "allow fast-forward"], ["--ff-only", "abort if fast-forward is not possible"], ["--[no-]autostash", "automatically stash/stash pop before and after"], ["-s, --[no-]strategy <strategy>", "merge strategy to use"], ["-X, --[no-]strategy-option <option=value>", "option for selected merge strategy"], ["--allow-unrelated-histories", "allow merging unrelated histories"], [], ["Options related to fetching"], ["--[no-]all", "fetch from all remotes"], ["-f, --[no-]force", "force overwrite of local branch"], ["-t, --[no-]tags", "fetch all tags and associated objects"], ["-p, --[no-]prune", "prune remote-tracking branches no longer on remote"], ["--[no-]dry-run", "dry run"]],
  details: "It is git fetch and then git merge, or git rebase with --rebase. When both sides have new commits it asks you to choose, once: git config pull.rebase false, or true.",
  examples: [["git pull", "bring what is new and join it"], ["git pull --rebase", "put your commits after theirs"], ["git pull --ff-only", "only if you have nothing of your own"]],
  *run(a, git): Running<number | void> {
    const repo = git.work;
    const { config } = repo;
    if (repo.stage().conflicts().length > 0) throw unmergedStop(git, "Pulling");
    if (repo.state("MERGE_HEAD") !== null) {
      git.hint("resolveConflict", "Please, commit your changes before merging.");
      throw new Fatal("You have not concluded your merge (MERGE_HEAD exists).\nExiting because of unfinished merge.".split("\n")[1]);
    }
    if (rebaseState(repo)) throw new Fatal(`It seems that there is already a rebase-merge directory, and\nI wonder if you are in the middle of another rebase.  If that is the\ncase, please try\n\tgit rebase (--continue | --abort | --skip)\nIf that is not the case, please\n\trm -fr ".git/rebase-merge"\nand run me again.  I am stopping in case you still have something\nvaluable there.\n`);
    const { branch } = repo;
    const wantsRebase = (() => {
      if (a.no("rebase")) return false;
      if (a.has("rebase")) return a.text("rebase") !== "false";
      const set = (branch && config.get(`branch.${branch}.rebase`)) ?? config.get("pull.rebase");
      return set === undefined ? undefined : !/^(false|no|0)$/.test(set);
    })();
    const ffSet = a.has("ff-only") ? "only" : a.no("ff") ? "false" : a.has("ff") ? "true" : wantsRebase !== undefined && a.has("rebase") ? undefined : config.get("pull.ff");

    const [given, ...words] = a.words;
    const name = given ?? usualRemote(repo);
    if (wantsRebase && repo.head) {
      const [unstaged, staged] = [workChanges(repo).length > 0, stagedPaths(repo).length > 0];
      if ((unstaged || staged) && !a.has("autostash") && !config.bool("rebase.autostash")) throw new Failed(`error: cannot pull with rebase: ${unstaged ? "You have unstaged changes." : "Your index contains uncommitted changes."}\n${unstaged && staged ? "error: additionally, your index contains uncommitted changes.\n" : ""}error: Please commit or stash them.\n`, 128);
    }
    const verb = wantsRebase ? "rebase against" : "merge with";
    let fetched: Fetched;
    if (given === undefined && remoteNames(repo).length === 0 && !(branch && upstreamOf(repo, branch))) fetched = { heads: [], url: "", failed: false };
    else {
      try {
        fetched = fetchFrom(git, name, { ...optionsFor(git, a, name), specs: words.map(parseRefspec) });
      } catch (e) {
        if (e instanceof Fatal) throw new Failed(e.text, 1);
        throw e;
      }
      if (fetched.failed) return 1;
    }
    if (a.has("dry-run")) return;
    if (fetched.heads.length === 0) {
      if (!branch) throw new Failed(`You are not currently on a branch.\nPlease specify which branch you want to ${verb}.\nSee git-pull(1) for details.\n\n    git pull <remote> <branch>\n\n`);
      const up = config.get(`branch.${branch}.merge`);
      if (up) throw new Failed(`Your configuration specifies to ${verb.replace(" against", " against")} the ref '${up}'\nfrom the remote, but no such ref was fetched.\n`);
      if (given !== undefined && given !== usualRemote(repo)) throw new Failed(`You asked to pull from the remote '${given}', but did not specify\na branch. Because this is not the default configured remote\nfor your current branch, you must specify a branch on the command line.\n`);
      const names = remoteNames(repo);
      throw new Failed(`There is no tracking information for the current branch.\nPlease specify which branch you want to ${verb}.\nSee git-pull(1) for details.\n\n    git pull <remote> <branch>\n\nIf you wish to set tracking information for this branch you can do so with:\n\n    git branch --set-upstream-to=${names.length === 1 ? names[0] : "<remote>"}/<branch> ${branch}\n\n`);
    }
    const oids = [...new Set(fetched.heads.map((h) => h.oid))];
    const { head } = repo;
    const action = ["pull", ...git.words].join(" ");
    if (head && oids.length === 1) {
      const [ahead, behind] = aheadBehind(repo, head, repo.objects.commitOf(oids[0])!);
      const diverged = ahead > 0 && behind > 0;
      if (diverged && wantsRebase === undefined && ffSet === undefined) {
        git.hint("diverging", 'You have divergent branches and need to specify how to reconcile them.\nYou can do so by running one of the following commands sometime before\nyour next pull:\n\n  git config pull.rebase false  # merge\n  git config pull.rebase true   # rebase\n  git config pull.ff only       # fast-forward only\n\nYou can replace "git config" with "git config --global" to set a default\npreference for all repositories. You can also pass --rebase, --no-rebase,\nor --ff-only on the command line to override the configured default per\ninvocation.');
        throw new Fatal("Need to specify how to reconcile divergent branches.");
      }
      if (wantsRebase && !(ahead === 0 && behind > 0) && ffSet !== "only") {
        const before = git.env.GIT_REFLOG_ACTION;
        git.env.GIT_REFLOG_ACTION = action;
        try {
          const options = [...(a.has("autostash") ? ["--autostash"] : []), ...(a.has("quiet") ? ["--quiet"] : []), ...(a.text("rebase") === "interactive" ? ["-i"] : [])];
          return yield* rebase.run(parseArgs([...options, "--onto", oids[0], oids[0]], { usage: rebase.usage, options: rebase.options! }), git, []) as Running<number>;
        } finally {
          if (before === undefined) delete git.env.GIT_REFLOG_ACTION;
          else git.env.GIT_REFLOG_ACTION = before;
        }
      }
    }
    // "Merge branch 'main' of https://github.com/octo-learn/recipe-book"
    const parts = fetched.heads.map((h) => (h.ref === "HEAD" ? "" : `${h.ref.startsWith("refs/tags/") ? "tag" : "branch"} '${shortOf(h.ref)}'`)).filter(Boolean);
    const message = name === "." ? `${mergeSubject(repo, fetched.heads.map((h) => shortOf(h.ref)))}\n` : `Merge ${parts.length > 0 ? `${parts.length > 1 ? `${parts.join(" and ").replace(/^branch /, "branches ").replace(/ and branch /g, " and ")}` : parts[0]} of ` : ""}${fetched.url}${intoText(repo)}\n`;
    if (ffSet === "only") a.given.push(["ff-only", true]);
    if (ffSet === "false") a.given.push(["ff", false]);
    return yield* mergeInto(git, a, { words: oids, oids: oids.map((o) => repo.objects.commitOf(o)!), message, action });
  },
};
