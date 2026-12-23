/** The tools under the others: rev-parse, ls-files, cat-file and company. */
import { workChanges } from "@/lib/git/changes";
import { Failed, Fatal, quotePath } from "@/lib/git/errors";
import { objectSize, ObjectType, hashObject as hashOf } from "@/lib/git/objects";
import { fromPrefix, Ignore, Pathspec, untracked } from "@/lib/git/paths";
import type { Repo } from "@/lib/git/repo";
import { ambiguous, refNamed, tryCommit, tryRevision } from "@/lib/git/revision";
import { shortRef } from "@/lib/git/refs";
import { mergeBases, isAncestor } from "@/lib/git/walk";
import type { Sub } from "./context";
import { usageText } from "./options";

const kindOf = (mode: string) => (mode === "40000" ? "tree" : mode === "160000" ? "commit" : "blob");

/** An object as text: what cat-file -p prints. */
const objectText = (repo: Repo, oid: string): string => {
  const o = repo.objects.get(oid);
  if (o.type !== "tree") return o.body;
  return repo.objects.tree(oid).map((e) => `${e.mode.padStart(6, "0")} ${kindOf(e.mode)} ${e.oid}\t${quotePath(e.name)}\n`).join("");
};

export const catFile: Sub = {
  name: "cat-file",
  about: "Provide content or type and size information for repository objects",
  usage: ["git cat-file <type> <object>", "git cat-file (-e | -p) <object>", "git cat-file (-t | -s) <object>"],
  options: [["-e", "check if <object> exists"], ["-p", "pretty-print <object> content"], ["-t", "show object type (one of 'blob', 'tree', 'commit', 'tag', ...)"], ["-s", "show object size"]],
  details: "Everything in git is one of four objects: a file's content (blob), a directory (tree), a commit, or a tag. This shows them as they are stored.",
  examples: [["git cat-file -p HEAD", "a commit as git stores it"], ["git cat-file -p HEAD^{tree}", "the files it has"], ["git cat-file -t 1a2b3c4", "what kind of object it is"]],
  run(a, git) {
    const { repo } = git;
    const word = a.words[a.words.length - 1];
    if (word === undefined) throw new Failed(usageText(catFile.usage, catFile.options!), 129);
    const oid = tryRevision(repo, word);
    if (!oid || !repo.objects.has(oid)) {
      if (a.has("e") && oid) return 1;
      throw new Fatal(`Not a valid object name ${word}`);
    }
    if (a.has("e")) return 0;
    if (a.has("t")) git.out(`${repo.objects.get(oid).type}\n`);
    else if (a.has("s")) git.out(`${repo.objects.size(oid)}\n`);
    else if (a.has("p")) git.out(objectText(repo, oid));
    else {
      const type = a.words.length > 1 ? a.words[0] : "";
      if (!/^(blob|tree|commit|tag)$/.test(type)) throw new Failed(usageText(catFile.usage, catFile.options!), 129);
      const at = type === "commit" ? repo.objects.commitOf(oid) : type === "tree" ? tryRevision(repo, `${word}^{tree}`) : oid;
      if (!at || repo.objects.get(at).type !== type) throw new Fatal(`git cat-file ${word}: bad file`);
      git.out(objectText(repo, at));
    }
  },
};

export const hashObject: Sub = {
  name: "hash-object",
  about: "Compute object ID and optionally create an object from a file",
  usage: ["git hash-object [-t <type>] [-w] [--stdin] <file>..."],
  options: [["-t <type>", "object type"], ["-w", "write the object into the object database"], ["--[no-]stdin", "read the object from stdin"]],
  examples: [["echo hello | git hash-object --stdin", "the id a content has, the same on every computer"], ["git hash-object -w notes.md", "store it"]],
  run(a, git) {
    const type = (a.text("t") ?? "blob") as ObjectType;
    const texts = a.has("stdin") ? [git.io.in?.rest() ?? ""] : [];
    for (const word of a.words) {
      const read = git.session.readForRedirect(word);
      if ("error" in read) throw new Fatal(`could not open '${word}' for reading: ${read.error}`);
      texts.push(read.content);
    }
    git.out(texts.map((t) => `${a.has("w") ? git.repo.objects.write(type, t) : hashOf(type, t)}\n`).join(""));
  },
};

export const lsTree: Sub = {
  name: "ls-tree",
  about: "List the contents of a tree object",
  usage: ["git ls-tree [<options>] <tree-ish> [<path>...]"],
  options: [["-d", "only show trees"], ["-r", "recurse into subtrees"], ["-t", "show trees when recursing"], ["-l, --long", "include object size"], ["--name-only", "list only filenames"], ["--name-status", "list only filenames"], ["--object-only", "list only objects"], ["--[no-]full-name", "use full path names"]],
  examples: [["git ls-tree HEAD", "the files and directories of a commit"], ["git ls-tree -r --name-only v1.0", "every file of a version"]],
  pages: true,
  run(a, git) {
    const { repo } = git;
    const [word, ...paths] = a.words;
    if (word === undefined) throw new Failed(usageText(lsTree.usage, lsTree.options!), 129);
    const tree = tryRevision(repo, `${word}^{tree}`);
    if (!tree) throw new Fatal(`Not a valid object name ${word}`);
    const wanted = (path: string) => paths.length === 0 || paths.some((p) => { const clean = p.replace(/\/$/, ""); return (path === clean && !p.endsWith("/")) || (p.endsWith("/") || a.has("r")) && path.startsWith(`${clean}/`); });
    const leads = (path: string) => paths.some((p) => p.startsWith(`${path}/`));
    const walk = (oid: string, prefix: string): void => {
      for (const e of repo.objects.tree(oid)) {
        const path = prefix + e.name;
        const isTree = kindOf(e.mode) === "tree";
        const shown = wanted(path) && (isTree ? !a.has("r") || a.has("t") || a.has("d") : !a.has("d"));
        if (shown) {
          const size = a.has("long") ? ` ${(isTree ? "-" : String(repo.objects.size(e.oid))).padStart(7)}` : "";
          git.out(a.has("name-only", "name-status") ? `${quotePath(path)}\n` : a.has("object-only") ? `${e.oid}\n` : `${e.mode.padStart(6, "0")} ${kindOf(e.mode)} ${e.oid}${size}\t${quotePath(path)}\n`);
        }
        if (isTree && (a.has("r") || leads(path))) walk(e.oid, `${path}/`);
      }
    };
    walk(tree, "");
  },
};

export const lsFiles: Sub = {
  name: "ls-files",
  about: "Show information about files in the index and the working tree",
  usage: ["git ls-files [<options>] [<file>...]"],
  options: [["-c, --[no-]cached", "show cached files in the output (default)"], ["-d, --[no-]deleted", "show deleted files in the output"], ["-m, --[no-]modified", "show modified files in the output"], ["-o, --[no-]others", "show other files in the output"], ["-i, --[no-]ignored", "show ignored files in the output"], ["-s, --[no-]stage", "show staged contents' object name in the output"], ["-u, --[no-]unmerged", "show unmerged files in the output"], ["--[no-]directory", "show 'other' directories' names only"], ["-x, --[no-]exclude <pattern>", "skip files matching pattern"], ["--exclude-standard", "add the standard git exclusions"], ["--[no-]full-name", "make the output relative to the project top directory"], ["--[no-]error-unmatch", "if any <file> is not in the index, treat this as an error"], ["-z", "separate paths with the NUL character"]],
  examples: [["git ls-files", "every file git tracks"], ["git ls-files -s", "with the mode and the id of its content"], ["git ls-files -o --exclude-standard", "those it does not track"]],
  pages: true,
  run(a, git) {
    const { repo } = git;
    const stage = repo.stage();
    const prefix = repo.prefix;
    const spec = new Pathspec(repo, a.words.length > 0 ? a.words : prefix ? ["."] : []);
    const show = (path: string) => (a.has("z") ? `${fromPrefix(path, a.has("full-name") ? "" : prefix)}\0` : `${quotePath(a.has("full-name") ? path : fromPrefix(path, prefix))}\n`);
    if (a.has("error-unmatch") && a.words.length > 0) {
      const lost = spec.unmatched(stage.names());
      if (lost.length > 0) throw new Failed(lost.map((w) => `error: pathspec '${w}' did not match any file(s) known to git\n`).join("") + "Did you forget to 'git add'?\n");
    }
    let out = "";
    if (a.has("others")) {
      const standard = a.has("exclude-standard");
      const ignore = new Ignore(repo, a.all("exclude"), !standard);
      const found = untracked(repo, stage, { each: !a.has("directory"), spec: spec.all ? undefined : spec, ignored: a.has("ignored"), ignore });
      out += (a.has("ignored") ? found.ignored : found.files).map(show).join("");
    }
    if (a.has("stage", "unmerged")) out += stage.list().filter((e) => spec.matches(e.path) && (!a.has("unmerged") || e.stage > 0)).map((e) => `${e.mode} ${e.oid} ${e.stage}\t${show(e.path)}`).join("");
    else if (a.has("cached") || !a.has("others", "deleted", "modified")) {
      const ignore = new Ignore(repo, a.all("exclude"));
      out += stage.list().filter((e) => spec.matches(e.path) && (!a.has("ignored") || ignore.has(e.path, false))).map((e) => show(e.path)).join("");
    }
    if (a.has("deleted", "modified")) {
      for (const c of workChanges(repo, stage, spec)) {
        const path = (c.new ?? c.old)!.path;
        if (!c.new && a.has("deleted")) out += show(path);
        if (a.has("modified")) out += show(path);
      }
    }
    git.out(out);
  },
};

export const mergeBase: Sub = {
  name: "merge-base",
  about: "Find as good common ancestors as possible for a merge",
  usage: ["git merge-base [-a | --all] <commit> <commit>...", "git merge-base --is-ancestor <commit> <commit>"],
  options: [["-a, --[no-]all", "output all common ancestors"], ["--is-ancestor", "is the first one ancestor of the other?"]],
  examples: [["git merge-base main topic", "where two branches part"], ["git merge-base --is-ancestor v1.0 HEAD && echo yes", "is it already in here?"]],
  run(a, git) {
    const { repo } = git;
    const oids = a.words.map((w) => {
      const oid = tryCommit(repo, w);
      if (!oid) throw new Fatal(`Not a valid object name ${w}`);
      return oid;
    });
    if (oids.length < 2 && !(oids.length === 1 && !a.has("is-ancestor"))) throw new Failed(usageText(mergeBase.usage, mergeBase.options!), 129);
    if (a.has("is-ancestor")) return isAncestor(repo, oids[0], oids[1]) ? 0 : 1;
    const bases = oids.slice(1).reduce((known, o) => known.flatMap((k) => mergeBases(repo, k, o)), [oids[0]]);
    if (bases.length === 0) return 1;
    git.out((a.has("all") ? [...new Set(bases)] : bases.slice(0, 1)).map((b) => `${b}\n`).join(""));
  },
};

export const revParse: Sub = {
  name: "rev-parse",
  about: "Pick out and massage parameters",
  usage: ["git rev-parse [<options>] <arg>..."],
  options: [["--show-toplevel", "the top directory of the working tree"], ["--git-dir", "where .git is"], ["--abbrev-ref", "a short name instead of an id"], ["--symbolic-full-name", "the whole name of a ref"], ["--short[=<n>]", "a short id"], ["--verify", "exactly one, and it has to exist"], ["-q, --quiet", "no message when it does not"], ["--is-inside-work-tree", "true or false"], ["--is-bare-repository", "true or false"], ["--show-prefix", "where you are, from the top"], ["--show-cdup", "the way up to the top"], ["--absolute-git-dir", "where .git is, in full"], ["--git-common-dir", "the .git all worktrees share"]],
  examples: [["git rev-parse HEAD", "the whole id of the last commit"], ["git rev-parse --abbrev-ref HEAD", "the branch you are on, for a script"], ["git rev-parse --show-toplevel", "the top of the repository"]],
  own: true,
  run(_, git, words) {
    const { repo } = git;
    const { cwd } = git.session;
    let [abbrev, full, verify, quiet]: boolean[] = [false, false, false, false];
    let short: number | null = null;
    let paths = false;
    const shown: string[] = [];
    const put = (oid: string, hidden = false) => shown.push(`${hidden ? "^" : ""}${short === null ? oid : repo.short(oid, short || undefined)}\n`);
    const gitDir = repo.gitDir === `${cwd === "/" ? "" : cwd}/.git` ? ".git" : repo.gitDir === cwd ? "." : repo.gitDir;
    for (const word of words) {
      const place: Record<string, () => string | null> = {
        "--show-toplevel": () => git.work.workTree,
        "--git-dir": () => gitDir,
        "--absolute-git-dir": () => repo.gitDir,
        "--git-common-dir": () => (repo.commonDir === repo.gitDir ? gitDir : repo.commonDir),
        "--is-inside-work-tree": () => String(repo.workTree !== null),
        "--is-inside-git-dir": () => String(cwd === repo.gitDir || cwd.startsWith(`${repo.gitDir}/`)),
        "--is-bare-repository": () => String(repo.workTree === null && repo.config.bool("core.bare")),
        "--show-prefix": () => repo.prefix,
        "--show-cdup": () => "../".repeat(repo.prefix.split("/").length - 1),
      };
      if (paths) {
        shown.push(`${word}\n`);
        continue;
      }
      if (Object.hasOwn(place, word)) shown.push(`${place[word]()}\n`);
      else if (word === "--abbrev-ref") abbrev = true;
      else if (word === "--symbolic-full-name") full = true;
      else if (word === "--verify") verify = true;
      else if (word === "-q" || word === "--quiet") quiet = true;
      else if (/^--short(=\d+)?$/.test(word)) [short, verify] = [Number(word.split("=")[1] ?? 0), true];
      else if (word === "--all") repo.refs.list().forEach(([, oid]) => put(oid));
      else if (word === "--") {
        paths = true;
        shown.push("--\n");
      } else if (word.startsWith("-")) shown.push(`${word}\n`);
      else {
        const range = word.match(/^(.*?)(\.{2,3})(.*)$/);
        const [x, y] = range ? [tryRevision(repo, range[1] || "HEAD"), tryRevision(repo, range[3] || "HEAD")] : [];
        if (range && x && y) {
          put(y);
          if (range[2] === "...") {
            put(x);
            mergeBases(repo, repo.objects.commitOf(x)!, repo.objects.commitOf(y)!).forEach((b) => put(b, true));
          } else put(x, true);
          continue;
        }
        const hidden = word.startsWith("^");
        const oid = tryRevision(repo, hidden ? word.slice(1) : word);
        if (!oid) {
          if (verify) {
            if (quiet) return 1;
            throw new Fatal("Needed a single revision");
          }
          if (repo.workTree && repo.files.exists(git.session.resolvePath(word))) {
            shown.push(`${word}\n`);
            continue;
          }
          git.out(`${shown.join("")}${word}\n`);
          throw ambiguous(word);
        }
        if (abbrev || full) {
          const ref = word === "HEAD" ? repo.refs.symbolic("HEAD") ?? "HEAD" : refNamed(repo, word);
          if (ref) shown.push(`${full && !abbrev ? ref : shortRef(ref)}\n`);
        } else put(oid, hidden);
      }
    }
    if (verify && shown.length !== 1) {
      if (quiet) return 1;
      throw new Fatal("Needed a single revision");
    }
    git.out(shown.join(""));
  },
};

export const symbolicRef: Sub = {
  name: "symbolic-ref",
  about: "Read, modify and delete symbolic refs",
  usage: ["git symbolic-ref [-m <reason>] <name> <ref>", "git symbolic-ref [-q] [--short] <name>"],
  options: [["-q, --[no-]quiet", "suppress error message for non-symbolic (detached) refs"], ["--[no-]short", "shorten ref output"], ["-m <reason>", "reason of the update"]],
  examples: [["git symbolic-ref --short HEAD", "the branch you are on"]],
  run(a, git) {
    const { repo } = git;
    const [name, target] = a.words;
    if (target !== undefined) {
      if (name === "HEAD" && !target.startsWith("refs/")) throw new Fatal("Refusing to point HEAD outside of refs/");
      repo.refs.setSymbolic(name, target);
      return;
    }
    const ref = repo.refs.symbolic(name);
    if (!ref) {
      if (a.has("quiet")) return 1;
      throw new Fatal(`ref ${name} is not a symbolic ref`);
    }
    git.out(`${a.has("short") ? shortRef(ref) : ref}\n`);
  },
};

export const updateRef: Sub = {
  name: "update-ref",
  about: "Update the object name stored in a ref safely",
  usage: ["git update-ref [<options>] -d <refname> [<old-oid>]", "git update-ref [<options>]    <refname> <new-oid> [<old-oid>]"],
  options: [["-m <reason>", "reason of the update"], ["-d", "delete the reference"]],
  examples: [["git update-ref refs/heads/copy HEAD", "what git branch does inside"]],
  run(a, git) {
    const { repo } = git;
    const [name, value] = a.words;
    if (name === undefined || (value === undefined && !a.has("d"))) throw new Failed(usageText(updateRef.usage, updateRef.options!), 129);
    if (a.has("d")) {
      if (name.startsWith("refs/")) repo.refs.delete(name);
      else repo.clearState(name);
      return;
    }
    const oid = tryRevision(repo, value);
    if (!oid) throw new Fatal(`${value}: not a valid SHA1`);
    repo.refs.update(name, oid, a.text("m") ?? "");
  },
};

export const countObjects: Sub = {
  name: "count-objects",
  about: "Count unpacked number of objects and their disk consumption",
  usage: ["git count-objects [-v] [-H | --human-readable]"],
  options: [["-v, --[no-]verbose", "be verbose"], ["-H, --[no-]human-readable", "print sizes in human readable format"]],
  examples: [["git count-objects -v", "how much the history takes"]],
  run(a, git) {
    const { objects } = git.repo;
    const loose = objects.loose();
    const kib = (n: number) => Math.ceil(n / 1024);
    const size = kib(loose.reduce((n, oid) => n + Math.max(4096, objectSize(objects.get(oid))), 0));
    const packs = objects.packs();
    if (!a.has("verbose")) git.out(`${loose.length} objects, ${size} kilobytes\n`);
    else git.out(`count: ${loose.length}\nsize: ${size}\nin-pack: ${packs.reduce((n, p) => n + p.index.size, 0)}\npacks: ${packs.length}\nsize-pack: ${kib(packs.reduce((n, p) => n + (git.repo.files.read(`${p.path}.pack`) ?? "").length, 0))}\nprune-packable: 0\ngarbage: 0\nsize-garbage: 0\n`);
  },
};
