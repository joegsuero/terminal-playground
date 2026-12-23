/** The rest: help, apply, gc and fsck, worktree, and a word about submodules. */
import { Failed, Fatal, quotePath } from "@/lib/git/errors";
import { Files, MODE } from "@/lib/git/files";
import { GitObject, identText } from "@/lib/git/objects";
import { shortStat } from "@/lib/git/patch";
import { subjectOf } from "@/lib/git/pretty";
import { Repo } from "@/lib/git/repo";
import { tryCommit } from "@/lib/git/revision";
import { createBranch, localBranch } from "@/lib/git/branches";
import { splitLines } from "@/lib/git/xdiff";
import { moveTo } from "@/lib/git/worktree";
import type { Running } from "@/lib/process";
import type { Sub } from "./context";
import { guides, overview } from "./manual";
import { usageText } from "./options";
import { gitManual } from "./pages";
import { subs } from "./subs";

export const help: Sub = {
  name: "help",
  about: "Display help information about Git",
  usage: ["git help [-a|--all]", "git help [<command>|<doc>]", "git help [-g|--guides]"],
  options: [["-a, --all", "print all available commands"], ["-g, --guides", "print list of useful guides"]],
  examples: [["git help", "the commands people use most"], ["git help rebase", "the page of one"], ["git rebase -h", "its options, in short"]],
  pages: (a) => a.has("all") || a.words.length > 0,
  run(a, git) {
    const [name] = a.words;
    if (a.has("all")) {
      const listed = Object.values(subs).filter((s) => !s.hidden).sort((x, y) => (x.name < y.name ? -1 : 1));
      git.out(`See 'git help <command>' to read about a specific subcommand\n\n${listed.map((s) => `   ${s.name.padEnd(20)} ${s.about}\n`).join("")}`);
      return;
    }
    if (a.has("guides")) {
      git.out(`The Git concept guides are:\n${Object.entries(guides).map(([n, g]) => `   ${n.padEnd(12)} ${g.about}\n`).join("")}\n'git help -a' and 'git help -g' list available subcommands and some\nconcept guides. See 'git help <command>' or 'git help <concept>'\nto read about a specific subcommand or concept.\nSee 'git help git' for an overview of the system.\n`);
      return;
    }
    if (name === undefined) return git.out(overview());
    const alias = git.config.get(`alias.${name}`);
    if (alias !== undefined) return git.out(`'${name}' is aliased to '${alias}'\n`);
    if (name === "git") return git.out(`${guides.git.text}\n${overview()}`);
    const page = name.startsWith("git-") ? name : `git-${name}`;
    const text = gitManual(page, git.coloured);
    if (text === null) throw new Failed(`No manual entry for ${page}\n`, 16);
    git.out(text);
  },
};

export const version: Sub = {
  name: "version",
  about: "Display version information about Git",
  usage: ["git version [--build-options]"],
  options: [["--[no-]build-options", "also print build options"]],
  run: (_, git) => git.out("git version 2.43.0\n"),
};

export const variable: Sub = {
  name: "var",
  about: "Show a Git logical variable",
  usage: ["git var (-l | <variable>)"],
  options: [["-l", "list them"]],
  examples: [["git var GIT_AUTHOR_IDENT", "who would sign a commit now"]],
  run(a, git) {
    // Who would sign can be asked anywhere.
    const repo = git.maybeRepo ?? new Repo(git.session, { gitDir: "/dev/null", workTree: null }, git.given);
    const value: Record<string, () => string> = {
      GIT_COMMITTER_IDENT: () => identText(repo.who("committer")),
      GIT_AUTHOR_IDENT: () => identText(repo.who("author")),
      GIT_EDITOR: () => git.env.GIT_EDITOR ?? git.config.get("core.editor") ?? git.env.VISUAL ?? git.env.EDITOR ?? "nano",
      GIT_PAGER: () => git.env.GIT_PAGER ?? git.config.get("core.pager") ?? "less",
      GIT_DEFAULT_BRANCH: () => git.config.get("init.defaultbranch") ?? "master",
    };
    if (a.has("l")) return git.out(git.config.settings.map((s) => `${s.key}=${s.value}\n`).join("") + Object.entries(value).map(([k, v]) => `${k}=${v()}\n`).join(""));
    const [name] = a.words;
    if (!name || !Object.hasOwn(value, name)) throw new Failed(usageText(variable.usage, []), 129);
    git.out(`${value[name]()}\n`);
  },
};

// ---- apply -----------------------------------------------------------------------------------

interface PatchFile {
  from: string | null;
  to: string | null;
  mode?: string;
  hunks: { start: number; lines: string[] }[];
}

/** Read what `git diff` or `diff -u` wrote. */
const parsePatch = (text: string, strip: number): PatchFile[] => {
  const files: PatchFile[] = [];
  let file: PatchFile | null = null;
  let left = [0, 0];
  const name = (word: string): string | null => {
    const path = word.replace(/\t.*$/, "").replace(/^"(.*)"$/, "$1").trimEnd();
    return path === "/dev/null" ? null : path.split("/").slice(strip).join("/");
  };
  for (const line of splitLines(text)) {
    const body = line.replace(/\n$/, "");
    const hunk = file?.hunks[file.hunks.length - 1];
    if (hunk && (left[0] > 0 || left[1] > 0)) {
      hunk.lines.push(line);
      if (line[0] !== "+" && line[0] !== "\\") left[0]--;
      if (line[0] !== "-" && line[0] !== "\\") left[1]--;
      continue;
    }
    if (hunk && line.startsWith("\\")) {
      hunk.lines.push(line);
      continue;
    }
    const git = body.match(/^diff --git (\S+|".*?") (\S+|".*?")$/);
    if (git) files.push((file = { from: name(git[1]), to: name(git[2]), hunks: [] }));
    else if (/^new file mode/.test(body) && file) [file.from, file.mode] = [null, body.slice(14)];
    else if (/^deleted file mode/.test(body) && file) file.to = null;
    else if (/^new mode/.test(body) && file) file.mode = body.slice(9);
    else if (/^rename from /.test(body) && file) file.from = body.slice(12);
    else if (/^rename to /.test(body) && file) file.to = body.slice(10);
    else if (body.startsWith("--- ")) {
      if (!file || file.hunks.length > 0) files.push((file = { from: null, to: null, hunks: [] }));
      file.from = name(body.slice(4));
    } else if (body.startsWith("+++ ") && file) file.to = name(body.slice(4));
    const at = body.match(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
    if (at && file) {
      left = [Number(at[2] ?? 1), Number(at[3] ?? 1)];
      file.hunks.push({ start: Number(at[1]), lines: [] });
    }
  }
  return files;
};

const reverse = (f: PatchFile): PatchFile => ({ from: f.to, to: f.from, mode: f.mode, hunks: f.hunks.map((h) => ({ start: h.start, lines: h.lines.map((l) => (l[0] === "+" ? `-${l.slice(1)}` : l[0] === "-" ? `+${l.slice(1)}` : l)) })) });

/** The text with the hunks applied, near where they say; or the line of the one that does not fit. */
const patched = (text: string, f: PatchFile): string | number => {
  const lines = splitLines(text);
  let shift = 0;
  for (const h of f.hunks) {
    const rows = h.lines.map((l, i) => (h.lines[i + 1]?.startsWith("\\") ? l.replace(/\n$/, "") : l)).filter((l) => !l.startsWith("\\"));
    const [old, now] = [rows.filter((l) => l[0] !== "+").map((l) => l.slice(1)), rows.filter((l) => l[0] !== "-").map((l) => l.slice(1))];
    const fits = (at: number) => at >= 0 && at + old.length <= lines.length && old.every((l, i) => lines[at + i] === l || (l === "" && lines[at + i] === "\n"));
    const start = Math.max(0, h.start - 1) + shift;
    const at = Array.from({ length: lines.length + 1 }, (_, i) => [start - i, start + i]).flat().find(fits);
    if (at === undefined) return h.start;
    lines.splice(at, old.length, ...now);
    shift = at + now.length - old.length - (h.start - 1);
  }
  return lines.join("");
};

export const apply: Sub = {
  name: "apply",
  about: "Apply a patch to files and/or to the index",
  usage: ["git apply [<options>] [<patch>...]"],
  options: [["--[no-]stat", "instead of applying the patch, output diffstat for the input"], ["--[no-]check", "instead of applying the patch, see if the patch is applicable"], ["--[no-]index", "make sure the patch is applicable to the current index"], ["--[no-]cached", "apply a patch without touching the working tree"], ["-R, --[no-]reverse", "apply the patch in reverse"], ["-p <num>", "remove <num> leading slashes from traditional diff paths"], ["-v, --[no-]verbose", "be verbose"]],
  examples: [["git diff > fix.patch", "write the changes to a file"], ["git apply fix.patch", "and make them somewhere else"], ["git apply -R fix.patch", "undo them"]],
  run(a, git) {
    const { session } = git;
    const repo = git.maybeRepo;
    const files = new Files(session);
    const texts = a.words.length > 0 ? a.words.map((w) => {
      if (w === "-") return git.io.in?.rest() ?? "";
      const read = session.readForRedirect(w);
      if ("error" in read) throw new Failed(`error: can't open patch '${w}': ${read.error}\n`, 128);
      return read.content;
    }) : [git.io.in?.rest() ?? ""];
    let list = texts.flatMap((t) => parsePatch(t, a.number("p") ?? 1));
    if (list.length === 0) throw new Failed("error: No valid patches in input (allow with \"--allow-empty\")\n", 128);
    if (a.has("reverse")) list = list.map(reverse);
    if (a.has("stat")) {
      const counts = list.map((f) => ({ name: (f.to ?? f.from)!, added: f.hunks.flatMap((h) => h.lines).filter((l) => l[0] === "+").length, deleted: f.hunks.flatMap((h) => h.lines).filter((l) => l[0] === "-").length }));
      const width = Math.max(...counts.map((c) => c.name.length));
      git.out(counts.map((c) => ` ${c.name.padEnd(width)} | ${String(c.added + c.deleted).padStart(4)} ${"+".repeat(c.added)}${"-".repeat(c.deleted)}\n`).join("") + shortStat(counts));
      return;
    }
    const abs = (p: string) => (repo?.workTree && !repo.prefix ? repo.abs(p) : session.resolvePath(p));
    const stage = a.has("index", "cached") ? git.repo.stage() : null;
    const read = (p: string) => (a.has("cached") ? (stage!.get(p) ? repo!.objects.blob(stage!.get(p)!.oid) : null) : files.read(abs(p)));
    const errors: string[] = [];
    const results = list.map((f) => {
      const name = (f.from ?? f.to)!;
      if (f.from === null && read(f.to!) !== null) return void errors.push(`error: ${f.to}: already exists in working directory\n`);
      const old = f.from === null ? "" : read(f.from);
      if (old === null) return void errors.push(`error: ${name}: No such file or directory\n`);
      const text = patched(old, f);
      if (typeof text === "number") return void errors.push(`error: patch failed: ${name}:${text}\nerror: ${name}: patch does not apply\n`);
      return { f, text };
    });
    if (errors.length > 0) throw new Failed(errors.join(""));
    if (a.has("check")) return;
    for (const { f, text } of results.filter((r) => r !== undefined)) {
      const mode = f.mode ?? (f.from ? stage?.get(f.from)?.mode ?? files.stat(abs(f.from))?.mode : undefined) ?? MODE.file;
      if (f.from !== null && f.from !== f.to) {
        if (!a.has("cached")) files.removeUp(abs(f.from), repo?.workTree ?? session.cwd);
        stage?.remove(f.from);
      }
      if (f.to === null) continue;
      if (!a.has("cached")) files.write(abs(f.to), text, mode);
      stage?.add(f.to, { mode, oid: repo!.objects.write("blob", text) });
      if (a.has("verbose")) git.err(`Applied patch ${f.to} cleanly.\n`);
    }
    if (stage) repo!.saveStage(stage);
  },
};

// ---- Looking after the objects ------------------------------------------------------------------

/** Every object something still leads to. */
const alive = (repo: Repo): Set<string> => {
  const seen = new Set<string>();
  const visit = (oid: string): void => {
    if (!oid || seen.has(oid) || !repo.objects.has(oid)) return;
    seen.add(oid);
    const { type } = repo.objects.get(oid);
    if (type === "commit") {
      const c = repo.objects.commit(oid);
      visit(c.tree);
      c.parents.forEach(visit);
    } else if (type === "tree") repo.objects.tree(oid).forEach((e) => visit(e.oid));
    else if (type === "tag") visit(repo.objects.tag(oid).object);
  };
  const names = [...repo.refs.list().map(([r]) => r), "HEAD"];
  for (const ref of names) {
    const at = repo.refs.get(ref);
    if (at) visit(at);
    for (const e of repo.refs.history(ref)) [e.old, e.oid].forEach(visit);
  }
  for (const e of repo.stage().list()) visit(e.oid);
  for (const f of ["ORIG_HEAD", "MERGE_HEAD", "CHERRY_PICK_HEAD"]) visit(repo.state(f)?.trim() ?? "");
  return seen;
};

const tidy = (repo: Repo, prune: boolean): void => {
  const { objects, files } = repo;
  const kept = alive(repo);
  const all = new Map<string, GitObject>();
  const lost = new Map<string, GitObject>();
  for (const oid of objects.all()) (kept.has(oid) ? all : lost).set(oid, objects.get(oid));
  for (const name of files.list(objects.dir)) if (name.length === 2) files.remove(`${objects.dir}/${name}`);
  for (const { path } of objects.packs()) for (const end of [".pack", ".idx"]) files.remove(path + end);
  objects.writePack(all);
  if (!prune) for (const { type, body } of lost.values()) objects.write(type, body);
  repo.refs.pack();
};

export const gc: Sub = {
  name: "gc",
  about: "Cleanup unnecessary files and optimize the local repository",
  usage: ["git gc [<options>]"],
  options: [["-q, --[no-]quiet", "suppress progress reporting"], ["--[no-]prune[=<date>]", "prune unreferenced objects"], ["--[no-]aggressive", "be more thorough (increased runtime)"], ["--[no-]auto", "enable auto-gc mode"]],
  details: "It packs the objects in one file. What nothing leads to stays for two weeks, unless you say --prune=now.",
  examples: [["git gc", "tidy up"], ["git count-objects -v", "see the difference"]],
  run(a, git) {
    const { repo } = git;
    if (a.has("auto") && repo.objects.loose().length < 6700) return;
    const n = alive(repo).size;
    tidy(repo, a.text("prune") === "now");
    if (!a.has("quiet") && git.live) git.err(`Enumerating objects: ${n}, done.\nCounting objects: 100% (${n}/${n}), done.\nDelta compression using up to 8 threads\nCompressing objects: 100% (${n}/${n}), done.\nWriting objects: 100% (${n}/${n}), done.\nTotal ${n} (delta 0), reused 0 (delta 0), pack-reused 0\n`);
  },
};

export const prune: Sub = {
  name: "prune",
  about: "Prune all unreachable objects from the object database",
  usage: ["git prune [-n] [-v] [--expire <time>]"],
  options: [["-n, --[no-]dry-run", "do not remove, show only"], ["-v, --[no-]verbose", "report pruned objects"]],
  run(a, git) {
    const { repo } = git;
    const kept = alive(repo);
    for (const oid of repo.objects.loose()) {
      if (kept.has(oid)) continue;
      if (a.has("dry-run", "verbose")) git.out(`${oid} ${repo.objects.get(oid).type}\n`);
      if (!a.has("dry-run")) repo.files.removeUp(`${repo.objects.dir}/${oid.slice(0, 2)}/${oid.slice(2)}`, repo.objects.dir);
    }
  },
};

export const fsck: Sub = {
  name: "fsck",
  about: "Verifies the connectivity and validity of the objects in the database",
  usage: ["git fsck [--unreachable] [--lost-found]"],
  options: [["--[no-]unreachable", "show unreachable objects"], ["--[no-]lost-found", "write dangling objects in .git/lost-found"], ["--[no-]dangling", "show dangling objects"], ["--[no-]full", "also consider packs and alternate objects"]],
  details: "A dangling commit is one that nothing leads to: a stash that was dropped, a branch that was deleted. git show ID still opens it.",
  examples: [["git fsck --lost-found", "find what was lost"]],
  run(a, git) {
    const { repo } = git;
    const kept = alive(repo);
    const lost = repo.objects.all().filter((o) => !kept.has(o));
    const under = new Set(lost.flatMap((oid) => {
      const { type } = repo.objects.get(oid);
      if (type === "commit") return [repo.objects.commit(oid).tree, ...repo.objects.commit(oid).parents];
      if (type === "tree") return repo.objects.tree(oid).map((e) => e.oid);
      return type === "tag" ? [repo.objects.tag(oid).object] : [];
    }));
    for (const oid of lost) {
      const { type } = repo.objects.get(oid);
      const dangling = !under.has(oid);
      if (a.has("unreachable")) git.out(`unreachable ${type} ${oid}\n`);
      else if (dangling && !a.no("dangling")) git.out(`dangling ${type} ${oid}\n`);
      if (dangling && a.has("lost-found")) repo.files.write(`${repo.gitDir}/lost-found/${type === "commit" ? "commit" : "other"}/${oid}`, type === "blob" ? repo.objects.blob(oid) : `${oid}\n`);
    }
  },
};

// ---- worktree -----------------------------------------------------------------------------------

interface Tree {
  path: string;
  gitDir: string;
  repo: Repo;
}

const treesOf = (repo: Repo): Tree[] => {
  const main = repo.commonDir.replace(/\/\.git$/, "");
  const others = repo.files.list(`${repo.commonDir}/worktrees`).map((n) => `${repo.commonDir}/worktrees/${n}`);
  const at = (gitDir: string, path: string): Tree => ({ path, gitDir, repo: new Repo(repo.session, { gitDir, workTree: path }) });
  return [at(repo.commonDir, main), ...others.map((d) => at(d, (repo.files.read(`${d}/gitdir`) ?? "").trim().replace(/\/\.git$/, "")))];
};

export const worktree: Sub = {
  name: "worktree",
  about: "Manage multiple working trees",
  usage: ["git worktree add [-f] [--detach] [(-b | -B) <new-branch>] <path> [<commit-ish>]", "git worktree list [-v | --porcelain]", "git worktree prune", "git worktree remove [-f] <worktree>"],
  options: [["-f, --[no-]force", "checkout <branch> even if already checked out in other worktree"], ["-b <branch>", "create a new branch"], ["-B <branch>", "create or reset a branch"], ["-d, --[no-]detach", "detach HEAD at named commit"], ["--[no-]porcelain", "machine-readable output"], ["-v, --[no-]verbose", "show extended annotations and reasons, if available"]],
  details: "A second directory for the same repository, on another branch: no need to stash to look at something else.",
  examples: [["git worktree add ../fix", "a directory and a branch called fix"], ["git worktree list", "where they are"], ["git worktree remove ../fix", "when it is done"]],
  run(a, git) {
    const { repo } = git;
    const [verb, ...rest] = a.words;
    const { files, session } = repo;
    switch (verb) {
      case "list": {
        const rows = treesOf(repo).map((t) => ({ path: t.path, head: t.repo.head, branch: t.repo.branch, bare: t.gitDir === repo.commonDir && t.repo.config.bool("core.bare") }));
        const width = Math.max(...rows.map((r) => r.path.length));
        git.out(rows.map((r) => (a.has("porcelain") ? `worktree ${r.path}\n${r.bare ? "bare\n" : `HEAD ${r.head}\n${r.branch ? `branch refs/heads/${r.branch}` : "detached"}\n`}\n` : `${r.path.padEnd(width)} ${r.bare ? " (bare)" : ` ${repo.short(r.head ?? "0".repeat(40))} ${r.branch ? `[${r.branch}]` : "(detached HEAD)"}`}\n`)).join(""));
        return;
      }
      case "add": {
        const [word, start] = rest;
        if (word === undefined) throw new Failed(usageText([worktree.usage[0]], []), 129);
        const path = session.resolvePath(word);
        const base = path.split("/").pop()!;
        if (files.exists(path) && (!files.isDir(path) || files.list(path).length > 0)) throw new Fatal(`'${word}' already exists`);
        const made = a.text("b") ?? a.text("B");
        let branch = made ?? (a.has("detach") ? null : start === undefined ? base : localBranch(repo, start));
        const creates = made !== undefined || (start === undefined && !a.has("detach") && !localBranch(repo, base));
        const oid = tryCommit(repo, creates ? start ?? "HEAD" : branch ?? start ?? "HEAD");
        if (!oid) throw new Fatal(`invalid reference: ${start ?? "HEAD"}`);
        const user = branch && !creates ? treesOf(repo).find((t) => t.repo.branch === branch) : undefined;
        if (user && !a.has("force")) {
          git.err(`Preparing worktree (checking out '${branch}')\n`);
          throw new Fatal(`'${branch}' is already used by worktree at '${user.path}'`);
        }
        if (creates) {
          git.err(`Preparing worktree (new branch '${branch}')\n`);
          git.out(createBranch(repo, branch!, start ?? "HEAD", { force: a.has("B") }).said);
        } else git.err(branch ? `Preparing worktree (checking out '${branch}')\n` : `Preparing worktree (detached HEAD ${repo.short(oid)})\n`);
        if (branch === undefined) branch = null;
        let name = base;
        for (let n = 1; files.exists(`${repo.commonDir}/worktrees/${name}`); n++) name = `${base}${n}`;
        const gitDir = `${repo.commonDir}/worktrees/${name}`;
        files.write(`${gitDir}/HEAD`, branch ? `ref: refs/heads/${branch}\n` : `${oid}\n`);
        files.write(`${gitDir}/commondir`, "../..\n");
        files.write(`${gitDir}/gitdir`, `${path}/.git\n`);
        files.write(`${path}/.git`, `gitdir: ${gitDir}\n`);
        const there = new Repo(session, { gitDir, workTree: path });
        moveTo(there, new Map(), there.filesOf(oid), { force: true, action: "checkout" });
        git.out(`HEAD is now at ${repo.short(oid)} ${subjectOf(repo.objects.commit(oid).message)}\n`);
        return;
      }
      case "remove": {
        const [word] = rest;
        if (word === undefined) throw new Failed(usageText([worktree.usage[3]], []), 129);
        const path = session.resolvePath(word);
        const tree = treesOf(repo).find((t) => t.path === path);
        if (!tree) throw new Fatal(`'${word}' is not a working tree`);
        if (tree.gitDir === repo.commonDir) throw new Fatal(`'${word}' is a main working tree`);
        const { repo: there } = tree;
        const stage = there.stage();
        const dirty = [...stage.files()].some(([p, e]) => there.workFile(p)?.oid !== e.oid) || files.list(path).some((n) => n !== ".git" && !stage.has(n) && !stage.hasUnder(n)) || [...stage.files()].some(([p, e]) => there.headFiles().get(p)?.oid !== e.oid);
        if (dirty && !a.has("force")) throw new Fatal(`'${word}' contains modified or untracked files, use --force to delete it`);
        files.remove(path);
        files.remove(tree.gitDir);
        return;
      }
      case "prune":
        for (const t of treesOf(repo).slice(1)) if (!files.exists(`${t.path}/.git`)) files.remove(t.gitDir);
        return;
    }
    throw new Failed(verb === undefined ? `error: need a subcommand\n${usageText(worktree.usage, [])}` : `error: unknown subcommand: \`${verb}'\n${usageText(worktree.usage, [])}`, 129);
  },
};

export const submodule: Sub = {
  name: "submodule",
  about: "Initialize, update or inspect submodules",
  usage: ["git submodule [status]"],
  details: "A repository inside another. This playground lists the ones that were added with git add, and does no more with them.",
  examples: [["git submodule status", "the repositories inside this one"]],
  own: true,
  *run(_, git, words): Running<number | void> {
    const { repo } = git;
    if (words.length > 0 && words[0] !== "status") {
      git.note(`(submodules are not simulated here beyond \`git submodule status\`; a real git would run \`git submodule ${words[0]}\`)`);
      return 1;
    }
    for (const [path, e] of repo.stage().files()) if (e.mode === MODE.commit) git.out(`${repo.workFile(path)?.oid === e.oid ? " " : "+"}${e.oid} ${quotePath(path)}\n`);
  },
};
