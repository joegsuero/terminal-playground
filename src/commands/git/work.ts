/** Between the working tree and the index: status, add, rm, mv, and what .gitignore says. */
import { workChanges } from "@/lib/git/changes";
import { Failed, Fatal, plural } from "@/lib/git/errors";
import { MODE } from "@/lib/git/files";
import { fromPrefix, Ignore, inRepo, Pathspec, untracked } from "@/lib/git/paths";
import { branchLine, longStatus, shortStatus, statusOf } from "@/lib/git/status";
import { patch } from "@/lib/git/patch";
import type { Running } from "@/lib/process";
import type { Sub } from "./context";
import { usageText } from "./options";
import { pick, stagePicked } from "./pick";

export const untrackedMode = (given: string | undefined, set: string | undefined): "no" | "normal" | "all" => {
  const mode = given ?? set ?? "normal";
  if (/^(no|false)$/.test(mode)) return "no";
  if (/^(normal|true)$/.test(mode)) return "normal";
  if (mode === "all") return "all";
  throw new Fatal(`Invalid untracked files mode '${mode}'`);
};

export const status: Sub = {
  name: "status",
  about: "Show the working tree status",
  usage: ["git status [<options>] [--] [<pathspec>...]"],
  options: [["-v, --[no-]verbose", "be verbose"], ["-s, --[no-]short", "show status concisely"], ["-b, --[no-]branch", "show branch information"], ["--[no-]show-stash", "show stash information"], ["--[no-]porcelain[=<version>]", "machine-readable output"], ["--[no-]long", "show status in long format (default)"], ["-u, --[no-]untracked-files[=<mode>]", "show untracked files, optional modes: all, normal, no. (Default: all)"], ["--[no-]ignored[=<mode>]", "show ignored files, optional modes: traditional, matching, no. (Default: traditional)"], ["--no-renames", "do not detect renames"]],
  details: "Files are in three places: the last commit, the index (what the next commit will have) and the working tree (what you edit). status says how they differ.",
  examples: [["git status", "what changed, and what to do next"], ["git status -sb", "in short, with the branch"], ["git status --ignored", "the files .gitignore hides, too"]],
  run(a, git) {
    const repo = git.work;
    const { config } = repo;
    const mode = untrackedMode(a.no("untracked-files") ? "no" : a.has("untracked-files") ? a.text("untracked-files") ?? "all" : undefined, config.get("status.showuntrackedfiles"));
    const spec = a.words.length > 0 ? new Pathspec(repo, a.words) : undefined;
    const s = statusOf(repo, { spec, untracked: mode, ignored: a.has("ignored") && a.text("ignored") !== "no", renames: !a.has("no-renames") });
    const porcelain = a.has("porcelain");
    if (porcelain && !/^(v1|1)?$/.test(a.text("porcelain") ?? "")) throw new Fatal("this playground writes porcelain version 1 only");
    const form = a.latest("short", "porcelain", "long");
    if (form !== "long" && (form || config.bool("status.short"))) {
      const paint = porcelain ? (_: string, t: string) => t : git.paint;
      const prefix = porcelain || !config.bool("status.relativepaths", true) ? "" : repo.prefix;
      if (a.has("branch") || (!porcelain && !a.no("branch") && config.bool("status.branch"))) git.out(branchLine(repo, paint));
      git.out(shortStatus(s, paint, (p) => fromPrefix(p, prefix)));
      return;
    }
    git.out(longStatus(repo, s, { paint: git.paint, hints: config.bool("advice.statushints", true), prefix: repo.prefix, untracked: mode }));
    if (a.has("show-stash") || config.bool("status.showstash")) {
      const n = repo.refs.history("refs/stash").length;
      if (n > 0) git.out(`Your stash currently has ${n} ${plural(n, "entry", "entries")}\n`);
    }
    if (a.has("verbose") && s.staged.length > 0) git.out(patch(repo, s.staged, { paint: git.paint }));
  },
};

const IGNORED_HINT = 'Use -f if you really want to add them.\nTurn this message off by running\n"git config advice.addIgnoredFile false"';

export const add: Sub = {
  name: "add",
  about: "Add file contents to the index",
  usage: ["git add [<options>] [--] <pathspec>..."],
  options: [["-n, --[no-]dry-run", "dry run"], ["-v, --[no-]verbose", "be verbose"], [], ["-p, --[no-]patch", "select hunks interactively"], ["-f, --[no-]force", "allow adding otherwise ignored files"], ["-u, --[no-]update", "update tracked files"], ["-N, --[no-]intent-to-add", "record only the fact that the path will be added later"], ["-A, --[no-]all", "add changes from all tracked and untracked files"], ["--[no-]refresh", "don't add, only refresh the index"], ["--[no-]ignore-errors", "just skip files which cannot be added because of errors"], ["--[no-]chmod (+|-)x", "override the executable bit of the listed files"]],
  details: "add copies files as they are now to the index. If you edit one again before the commit, add it again.",
  examples: [["git add notes.md", "one file"], ["git add .", "everything under this directory"], ["git add -u", "only files git already knows"], ["git add -p", "choose which changes, one by one"]],
  *run(a, git): Running<number | void> {
    const repo = git.toChange;
    const stage = repo.stage();
    const all = a.has("all", "update");
    if (a.has("all") && a.has("update")) throw new Fatal("options '-A' and '-u' cannot be used together");
    if (a.has("patch")) {
      const spec = new Pathspec(repo, a.words);
      const conflicts = new Set(stage.conflicts());
      const changes = workChanges(repo, stage, spec).filter((c) => !conflicts.has((c.new ?? c.old)!.path));
      if (changes.length === 0) {
        git.err("No changes.\n");
        return;
      }
      stagePicked(git, yield* pick(git, changes, "add"));
      return;
    }
    if (a.words.length === 0 && !all) {
      git.err("Nothing specified, nothing added.\n");
      git.hint("addEmptyPathspec", 'Maybe you wanted to say \'git add .\'?\nTurn this message off by running\n"git config advice.addEmptyPathspec false"');
      return;
    }
    const spec = new Pathspec(repo, a.words);
    const ignore = new Ignore(repo);
    const others = a.has("update") ? [] : untracked(repo, stage, { each: true, spec: spec.all ? undefined : spec, ignore }).files;

    // Names on the line that nothing answers to.
    const refused: string[] = [];
    const forced: string[] = [];
    const known = [...stage.names(), ...others];
    for (const item of spec.items) {
      if (item.exclude || item.path === "" || known.some((p) => item.matches(p))) continue;
      const abs = repo.abs(item.path);
      const kind = repo.files.stat(abs)?.kind;
      if (kind && ignore.has(item.path, kind === "dir")) {
        if (!a.has("force")) {
          // The directory that is ignored, when that is why.
          const parts = item.path.split("/");
          const top = parts.map((_, n) => parts.slice(0, n + 1).join("/")).find((p, n) => ignore.has(p, n < parts.length - 1 || kind === "dir"));
          refused.push(top ?? item.path);
        }
        else if (kind === "dir") forced.push(...everyFile(item.path));
        else forced.push(item.path);
      } else if (!kind) throw new Fatal(`pathspec '${item.raw}' did not match any files`);
    }
    function everyFile(dir: string): string[] {
      return repo.files.list(repo.abs(dir)).flatMap((n) => (repo.files.isDir(repo.abs(`${dir}/${n}`)) ? everyFile(`${dir}/${n}`) : [`${dir}/${n}`]));
    }
    if (a.has("force") && !a.has("update")) for (const item of spec.items) if (repo.files.isDir(repo.abs(item.path))) forced.push(...everyFile(item.path || ".").map((p) => p.replace(/^\.\//, "")).filter((p) => !p.startsWith(".git/")));

    const changed = [
      ...workChanges(repo, stage, spec).map((c) => ({ path: (c.new ?? c.old)!.path, gone: !c.new })),
      ...stage.conflicts().filter((p) => spec.matches(p)).map((path) => ({ path, gone: !repo.workEntry(path) })),
    ];
    const say = (verb: string, path: string) => {
      if (a.has("verbose", "dry-run")) git.out(`${verb} '${path}'\n`);
    };
    const paths = new Map(changed.map((c) => [c.path, c.gone]));
    for (const p of [...others, ...forced]) if (!stage.has(p)) paths.set(p, false);
    let failed = false;
    for (const [path, gone] of [...paths].sort(([x], [y]) => (x < y ? -1 : 1))) {
      if (path.endsWith("/")) {
        git.err(`warning: adding embedded git repository: ${path.slice(0, -1)}\n`);
        git.hint("addEmbeddedRepo", `You've added another git repository inside your current repository.\nClones of the outer repository will not contain the contents of\nthe embedded repository and will not know how to obtain it.\nIf you meant to add a submodule, use:\n\n\tgit submodule add <url> ${path.slice(0, -1)}\n\nIf you added this path by mistake, you can remove it from the\nindex with:\n\n\tgit rm --cached ${path.slice(0, -1)}\n\nSee "git help submodule" for more information.`);
        const inner = repo.workFile(path.slice(0, -1));
        if (!inner) throw new Failed(`error: '${path}' does not have a commit checked out\nerror: unable to index file '${path}'\nfatal: adding files failed\n`, 128);
        if (!a.has("dry-run")) stage.add(path.slice(0, -1), inner);
        continue;
      }
      if (a.has("intent-to-add") && !stage.has(path)) {
        say("add", path);
        if (!a.has("dry-run")) stage.add(path, { mode: repo.workFile(path)!.mode, oid: repo.objects.write("blob", ""), intent: true });
        continue;
      }
      if (gone) {
        say("remove", path);
        if (!a.has("dry-run")) stage.remove(path);
        continue;
      }
      const abs = repo.abs(path);
      if (repo.files.stat(abs)?.kind !== "link" && !repo.session.can(abs, "r")) {
        git.err(`error: open("${path}"): Permission denied\nerror: unable to index file '${path}'\n`);
        if (!a.has("ignore-errors")) throw new Fatal("adding files failed");
        failed = true;
        continue;
      }
      say("add", path);
      if (a.has("dry-run")) continue;
      const file = repo.storeFile(path)!;
      stage.add(path, file);
    }
    const chmod = a.text("chmod");
    if (chmod) {
      if (!/^[-+]x$/.test(chmod)) throw new Fatal(`--chmod param '${chmod}' must be either -x or +x`);
      for (const path of stage.names()) {
        const e = stage.get(path);
        if (e && spec.matches(path)) stage.add(path, { ...e, mode: chmod === "+x" ? MODE.exec : MODE.file });
      }
    }
    if (!a.has("dry-run")) repo.saveStage(stage);
    if (refused.length > 0) {
      git.err(`The following paths are ignored by one of your .gitignore files:\n${refused.map((p) => `${p}\n`).join("")}`);
      git.hint("addIgnoredFile", IGNORED_HINT);
      return 1;
    }
    return failed ? 1 : 0;
  },
};

export const rm: Sub = {
  name: "rm",
  about: "Remove files from the working tree and from the index",
  usage: ["git rm [-f | --force] [-n] [-r] [--cached] [--ignore-unmatch]\n              [--quiet] [--] [<pathspec>...]"],
  options: [["-n, --[no-]dry-run", "dry run"], ["-q, --[no-]quiet", "do not list removed files"], ["--[no-]cached", "only remove from the index"], ["-f, --[no-]force", "override the up-to-date check"], ["-r", "allow recursive removal"], ["--[no-]ignore-unmatch", "exit with a zero status even if nothing matched"]],
  examples: [["git rm old.txt", "remove it, and stage that"], ["git rm --cached secrets.env", "keep the file, but stop tracking it"], ["git rm -r build", "a directory"]],
  run(a, git) {
    const repo = git.toChange;
    if (a.words.length === 0) throw new Fatal("No pathspec was given. Which files should I remove?");
    const stage = repo.stage();
    const spec = new Pathspec(repo, a.words);
    const names = stage.names();
    for (const item of spec.items) {
      const found = names.filter((p) => item.matches(p));
      if (found.length === 0) {
        if (a.has("ignore-unmatch")) continue;
        throw new Fatal(`pathspec '${item.raw}' did not match any files`);
      }
      if (!a.has("r") && item.path !== "" && !found.includes(item.path) && found.every((p) => p.startsWith(`${item.path}/`))) throw new Fatal(`not removing '${item.raw}' recursively without -r`);
      if (!a.has("r") && item.path === "") throw new Fatal(`not removing '${item.raw}' recursively without -r`);
    }
    const list = names.filter((p) => spec.matches(p));
    if (!a.has("force")) {
      const head = repo.headFiles();
      const both: string[] = [];
      const staged: string[] = [];
      const local: string[] = [];
      for (const path of list) {
        const [index, now, last] = [stage.get(path), repo.workFile(path), head.get(path)];
        if (!index || !now) continue;
        const edited = index.oid !== now.oid || index.mode !== now.mode;
        const ahead = !last || last.oid !== index.oid || last.mode !== index.mode;
        if (edited && ahead) both.push(path);
        else if (!a.has("cached") && ahead) staged.push(path);
        else if (!a.has("cached") && edited) local.push(path);
      }
      const complain = (paths: string[], what: string, way: string) => (paths.length === 0 ? "" : `error: the following ${plural(paths.length, "file has", "files have")} ${what}:\n${paths.map((p) => `    ${p}\n`).join("")}(${way})\n`);
      const text = complain(both, "staged content different from both the\nfile and the HEAD", "use -f to force removal") + complain(staged, "changes staged in the index", "use --cached to keep the file, or -f to force removal") + complain(local, "local modifications", "use --cached to keep the file, or -f to force removal");
      if (text) throw new Failed(text);
    }
    for (const path of list) {
      if (!a.has("quiet")) git.out(`rm '${path}'\n`);
      if (a.has("dry-run")) continue;
      stage.remove(path);
      if (!a.has("cached")) repo.files.removeUp(repo.abs(path), repo.workTree!);
    }
    if (!a.has("dry-run")) repo.saveStage(stage);
  },
};

export const mv: Sub = {
  name: "mv",
  about: "Move or rename a file, a directory, or a symlink",
  usage: ["git mv [<options>] <source>... <destination>"],
  options: [["-v, --[no-]verbose", "be verbose"], ["-n, --[no-]dry-run", "dry run"], ["-f, --[no-]force", "force move/rename even if target exists"], ["-k", "skip move/rename errors"]],
  examples: [["git mv notes.txt notes.md", "rename a file and stage it"], ["git mv *.css styles/", "move several"]],
  run(a, git) {
    const repo = git.toChange;
    if (a.words.length < 2) throw new Failed(usageText(mv.usage, mv.options!), 129);
    const stage = repo.stage();
    const last = a.words[a.words.length - 1];
    const sources = a.words.slice(0, -1);
    const to = inRepo(repo, last);
    const intoDir = to === "" || repo.files.isDir(repo.abs(to));
    if (sources.length > 1 && !intoDir) throw new Fatal(`destination '${last}' is not a directory`);
    const moves: [from: string, to: string, files: string[]][] = [];
    for (const source of sources) {
      const from = inRepo(repo, source);
      const target = intoDir ? `${to ? `${to}/` : ""}${from.split("/").pop()}` : to;
      const bad = (reason: string) => new Fatal(`${reason}, source=${from}, destination=${target}`);
      const isDir = repo.files.isDir(repo.abs(from));
      const files = isDir ? stage.names().filter((p) => p.startsWith(`${from}/`)) : stage.has(from) ? [from] : [];
      const wrong =
        !repo.files.exists(repo.abs(from)) ? bad("bad source") :
        isDir && files.length === 0 ? bad("source directory is empty") :
        target === from || target.startsWith(`${from}/`) ? bad("can not move directory into itself") :
        files.length === 0 ? bad("not under version control") :
        stage.isConflicted(from) ? bad("conflicted") :
        repo.files.exists(repo.abs(target)) && !(a.has("force") && !repo.files.isDir(repo.abs(target))) ? bad("destination exists") :
        !repo.files.isDir(repo.abs(target.includes("/") ? target.slice(0, target.lastIndexOf("/")) : "").replace(/\/$/, "") || "/") ? bad("destination directory does not exist") : null;
      if (wrong) {
        if (a.has("k")) continue;
        throw wrong;
      }
      moves.push([from, target, files]);
    }
    for (const [from, target, files] of moves) {
      if (a.has("verbose", "dry-run")) git.out(`Renaming ${from} to ${target}\n`);
      if (a.has("dry-run")) continue;
      if (repo.files.exists(repo.abs(target))) repo.files.remove(repo.abs(target));
      if (!repo.session.moveItem(repo.abs(from), repo.abs(target))) throw new Fatal(`renaming '${from}' failed: ${repo.session.problem}`);
      for (const path of files) {
        const entry = stage.get(path)!;
        stage.remove(path);
        stage.add(target + path.slice(from.length), entry);
      }
    }
    if (!a.has("dry-run")) repo.saveStage(stage);
  },
};

export const checkIgnore: Sub = {
  name: "check-ignore",
  about: "Debug gitignore / exclude files",
  usage: ["git check-ignore [<options>] <pathname>...", "git check-ignore [<options>] --stdin"],
  options: [["-q, --[no-]quiet", "suppress progress reporting"], ["-v, --[no-]verbose", "be verbose"], ["--[no-]stdin", "read file names from stdin"], ["-n, --[no-]non-matching", "show non-matching input paths"], ["--no-index", "ignore index when checking"]],
  examples: [["git check-ignore -v build/app.js", "which line of which file hides it"]],
  run(a, git) {
    const repo = git.work;
    const words = a.has("stdin") ? (git.io.in?.rest() ?? "").split("\n").filter(Boolean) : a.words;
    if (words.length === 0 && !a.has("stdin")) throw new Fatal("no path specified");
    if (a.has("non-matching") && !a.has("verbose")) throw new Fatal("--non-matching is only valid with --verbose");
    const ignore = new Ignore(repo);
    const stage = repo.stage();
    let found = false;
    for (const word of words) {
      const path = inRepo(repo, word);
      const rule = !a.has("no-index") && stage.has(path) ? null : ignore.decide(path, repo.files.isDir(repo.abs(path)) || word.endsWith("/"));
      const hit = rule !== null && (a.has("verbose") || !rule.keep);
      found ||= hit;
      if (a.has("quiet")) continue;
      if (a.has("verbose")) {
        if (rule) git.out(`${rule.source}:${rule.line}:${rule.pattern}\t${word}\n`);
        else if (a.has("non-matching")) git.out(`::\t${word}\n`);
      } else if (hit) git.out(`${word}\n`);
    }
    return found ? 0 : 1;
  },
};
