/** Creating, copying, moving and removing files, and who they belong to. */
import { Command, TerminalLine } from "@/types/types";
import { findUser, listGroups } from "@/lib/access";
import { applyMode, modeToNumber, modeToOctal } from "@/lib/mode";
import type { ProcessIO, Running } from "@/lib/process";
import type { CopyOptions, ShellSession } from "@/lib/ShellSession";
import { parseDate } from "@/lib/parseDate";
import type { FileSystemItem } from "@/lib/vfs";
import { badFlag, baseName, confirm, err, flagProblem, joinPath, lines, missing, out, parseFlags, ParsedFlags, setTime } from "./util";

// ---- mkdir, rmdir, touch ---------------------------------------------------------

export const mkdir: Command = {
  name: "mkdir",
  description: "Create directories",
  execute: (args, fs: ShellSession) => {
    const f = parseFlags(args, { bool: "pv", value: "m", long: ["parents", "verbose"], longValue: ["mode"] });
    if (f.unknown) return [badFlag("mkdir", f.unknown)];
    if (f.operands.length === 0) return [missing("mkdir", "operand")];
    const mode = f.get("m", "mode");
    if (mode !== undefined && applyMode(mode, "d---------") === null) return [err(`mkdir: invalid mode ‘${mode}’`)];
    const parents = f.has("p", "parents");
    return f.operands.flatMap((dir) => {
      // With -p, each of the directories on the way that are not there yet.
      const levels = (dir.match(/^\/?[^/]+|\/+[^/]+/g) ?? []).map((_, i, all) => all.slice(0, i + 1).join(""));
      const fresh = parents ? levels.filter((level) => !fs.pathExists(level)) : [dir];
      if (!fs.createDirectory(dir, parents)) {
        const inTheWay = parents ? levels.find((level) => fs.pathExists(level) && !fs.isDirectory(level)) : undefined;
        return [err(`mkdir: cannot create directory ‘${inTheWay ?? dir}’: ${fs.problem}`)];
      }
      if (mode !== undefined && fresh.length > 0) fs.setPermissions(dir, applyMode(mode, "drwxrwxrwx")!);
      return f.has("v", "verbose") ? fresh.map((level) => out(`mkdir: created directory '${level}'`)) : [];
    });
  },
};

export const rmdir: Command = {
  name: "rmdir",
  description: "Remove empty directories",
  execute: (args, fs: ShellSession) => {
    const f = parseFlags(args, { bool: "pv", long: ["parents", "verbose", "ignore-fail-on-non-empty"] });
    if (f.unknown) return [badFlag("rmdir", f.unknown)];
    if (f.operands.length === 0) return [missing("rmdir", "operand")];
    // -p also removes the ones above it: a/b/c, a/b and a.
    const chain = (dir: string) => [dir, ...(f.has("p", "parents") ? [...dir.matchAll(/\/+[^/]/g)].map((m) => dir.slice(0, m.index)).filter(Boolean).reverse() : [])];
    const remove = (dir: string): TerminalLine[] | null => {
      const item = fs.getEntry(dir);
      const reason = fs.isLink(dir) ? (dir.endsWith("/") ? "Symbolic link not followed" : "Not a directory") : !item ? fs.whyMissing(dir) : item.type !== "directory" ? "Not a directory" : fs.vfs.list(fs.resolvePath(dir)).length > 0 ? "Directory not empty" : null;
      if (reason === "Directory not empty" && f.has("ignore-fail-on-non-empty")) return null;
      if (f.has("v", "verbose")) said.push(out(`rmdir: removing directory, '${dir}'`));
      return reason || !fs.removeItem(dir, true) ? [err(`rmdir: failed to remove ${first ? "" : "directory "}'${dir}': ${reason ?? fs.problem}`)] : [];
    };
    const said: TerminalLine[] = [];
    let first = true;
    for (const operand of f.operands) {
      first = true;
      for (const dir of chain(operand)) {
        const problem = remove(dir);
        said.push(...(problem ?? []));
        if (problem === null || problem.length > 0) break;
        first = false;
      }
    }
    return said;
  },
};

export const touch: Command = {
  name: "touch",
  description: "Create empty files, or update their date",
  execute: (args, fs: ShellSession) => {
    const f = parseFlags(args, { bool: "acmfh", value: "drt", long: ["no-create"], longValue: ["date", "reference", "time"] });
    const problem = flagProblem("touch", f);
    if (problem) return [problem];
    if (f.operands.length === 0) return [missing("touch", "file operand")];
    const [words, stamp, other] = [f.get("d", "date"), f.get("t"), f.get("r", "reference")];
    let when: Date | null = null;
    if (other !== undefined) {
      const model = fs.getFile(other);
      if (!model) return [err(`touch: failed to get attributes of '${other}': ${fs.whyMissing(other)}`)];
      when = model.modified;
    }
    if (stamp !== undefined) {
      // [[CC]YY]MMDDhhmm[.ss]
      const m = stamp.match(/^(\d{4}|\d\d)?(\d\d)(\d\d)(\d\d)(\d\d)(?:\.(\d\d))?$/);
      when = m && new Date(m[1] ? Number(m[1]) + (m[1].length === 2 ? 2000 : 0) : new Date().getFullYear(), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
      if (!when || when.getMonth() !== Number(m![2]) - 1) return [err(`touch: invalid date format ‘${stamp}’`)];
    }
    if (words !== undefined) {
      when = parseDate(words, when ?? undefined);
      if (!when) return [err(`touch: invalid date format ‘${words}’`)];
    }
    return f.operands.flatMap((file) => {
      if (f.has("c", "no-create") && !fs.pathExists(file)) return [];
      if (!fs.touchFile(file)) return [err(`touch: cannot touch '${file}': ${fs.problem}`)];
      if (when) setTime(fs, fs.realPath(file)!, when);
      return [];
    });
  },
};

// ---- cp, mv, rm --------------------------------------------------------------------

/** What -b does with a file that is about to be replaced: "name~", or "name.~1~" and on. */
const setAside = (fs: ShellSession, path: string, how: string, suffix: string): string | null => {
  const numbers = fs.getDirectory(path.replace(/[^/]*$/, "") || ".").flatMap((i) => i.name.startsWith(`${baseName(path)}.~`) ? Number(i.name.slice(baseName(path).length + 2, -1)) || [] : []);
  if (/^(none|off)$/.test(how)) return null;
  const numbered = /^(t|numbered)$/.test(how) || (/^(nil|existing)$/.test(how) && numbers.length > 0);
  const name = numbered ? `${path}.~${Math.max(0, ...numbers) + 1}~` : path + suffix;
  if (fs.pathExists(name)) fs.removeItem(name, true);
  return fs.moveItem(path, name) ? name : null;
};
const BACKUPS = /^(none|off|t|numbered|nil|existing|never|simple)$/;

/** What cp and mv share: several sources, one destination, and asking first. */
const transfer = (cmd: "cp" | "mv") =>
  function* (args: string[], fs: ShellSession, io: ProcessIO): Running<number | void> {
    const shared = { long: ["force", "interactive", "verbose", "no-clobber", "update", "no-target-directory", "backup", "strip-trailing-slashes"], longValue: ["target-directory", "suffix"] };
    const f = parseFlags(args, {
      bool: cmd === "cp" ? "rRafivnuTpbdPHLsl" : "fivnuTb",
      value: "tS",
      long: cmd === "cp" ? [...shared.long, "recursive", "archive", "preserve", "parents", "dereference", "no-dereference", "symbolic-link", "link"] : shared.long,
      longValue: shared.longValue,
    });
    const say = (...list: TerminalLine[]) => io.write(list);
    const problem = flagProblem(cmd, f);
    if (problem) return void say(problem);
    const exact = f.has("T", "no-target-directory");
    const parents = f.has("parents");
    const suffix = f.get("S", "suffix") ?? "~";
    const backup = f.has("b", "backup", "S", "suffix") ? f.get("backup") ?? "existing" : "none";
    if (!BACKUPS.test(backup)) return void say(err(`${cmd}: invalid argument ‘${backup}’ for ‘backup type’\nValid arguments are:\n  - ‘none’, ‘off’\n  - ‘simple’, ‘never’\n  - ‘existing’, ‘nil’\n  - ‘numbered’, ‘t’\nTry '${cmd} --help' for more information.`));
    const operands = [...f.operands];
    const target = f.get("t", "target-directory") ?? (operands.length > 1 ? operands.pop() : undefined);
    if (operands.length === 0) return void say(missing(cmd, "file operand"));
    if (target === undefined) return void say(err(`${cmd}: missing destination file operand after '${operands[0]}'\nTry '${cmd} --help' for more information.`));
    if (exact && operands.length > 1) return void say(err(`${cmd}: extra operand '${target}'\nTry '${cmd} --help' for more information.`));
    if (parents && !fs.isDirectory(target)) return void say(err(`cp: with --parents, the destination must be a directory\nTry 'cp --help' for more information.`));
    if ((operands.length > 1 || target.endsWith("/")) && !fs.isDirectory(target)) {
      return void say(err(operands.length > 1 ? `${cmd}: target '${target}': ${fs.pathExists(target) ? "Not a directory" : fs.whyMissing(target)}` : `${cmd}: cannot ${cmd === "cp" ? "create regular file" : "move"} '${cmd === "cp" ? target : `${operands[0]}' to '${target}`}': Not a directory`));
    }
    const recursive = cmd === "mv" || f.has("r", "R", "a", "recursive", "archive");
    const options: CopyOptions = {
      recursive,
      preserve: f.has("p", "a", "preserve", "archive") ? f.get("preserve")?.split(",") ?? ["all"] : [],
      // Without -r a link is copied as what it leads to; with it, as a link.
      links: f.has("L", "dereference") ? "follow" : f.has("P", "d", "a", "no-dereference", "archive") ? "keep" : f.has("H") ? "top" : recursive ? "keep" : "follow",
    };

    for (const source of operands) {
      const item = cmd === "mv" || options.links === "keep" ? fs.getEntry(source) : fs.getFile(source);
      if (!item) {
        say(err(`${cmd}: cannot stat '${source}': ${fs.whyMissing(source)}`));
        continue;
      }
      if (cmd === "mv" && source.endsWith("/") && fs.isLink(source)) {
        say(err(`mv: cannot move '${source}' to '${target}': Not a directory`));
        continue;
      }
      if (item.type === "directory" && !recursive) {
        say(err(`cp: -r not specified; omitting directory '${source}'`));
        continue;
      }
      // Where it goes: with --parents, with the directories it was in.
      const dest = parents ? joinPath(target, source.replace(/^\/+|\/+$/g, "")) : fs.isDirectory(target) && !exact ? joinPath(target, baseName(fs.resolvePath(source))) : target;
      if (parents) fs.createDirectory(dest.replace(/\/[^/]*$/, ""), true);
      const existing = fs.getEntry(dest);
      const same = item.type === "link" || cmd === "mv" ? fs.resolvePath(dest) === fs.resolvePath(source) || (existing?.inode !== undefined && existing.inode === item.inode) : fs.sameFile(source, dest);
      if (same && !(cmd === "cp" && f.has("l", "s", "link", "symbolic-link"))) {
        say(err(`${cmd}: '${source}' and '${dest}' are the same file`));
        continue;
      }
      if ((fs.resolvePath(dest) + "/").startsWith((cmd === "mv" ? fs.resolvePath(source) : fs.realPath(source)) + "/") && item.type === "directory") {
        say(err(cmd === "cp" ? `cp: cannot copy a directory, '${source}', into itself, '${dest}'` : `mv: cannot move '${source}' to a subdirectory of itself, '${dest}'`));
        continue;
      }
      if (existing) {
        const isDirectory = existing.type === "directory" || (cmd === "cp" && fs.isDirectory(dest));
        if (isDirectory && item.type !== "directory") {
          say(err(`${cmd}: cannot overwrite directory '${dest}' with non-directory`));
          continue;
        }
        if (!isDirectory && item.type === "directory") {
          say(err(`${cmd}: cannot overwrite non-directory '${dest}' with directory '${source}'`));
          continue;
        }
        if (cmd === "mv" && f.has("n", "no-clobber")) {
          say(err(`mv: not replacing '${dest}'`));
          continue;
        }
        if (f.has("n", "no-clobber") || (f.has("u", "update") && existing.modified >= item.modified)) continue;
        if (f.has("i", "interactive") && !f.has("n") && !(yield* confirm(`${cmd}: overwrite '${dest}'? `, fs, io))) continue;
        if (cmd === "cp" && item.type === "file" && backup === "none" && !fs.pathExists(dest)) {
          say(err(`cp: not writing through dangling symlink '${dest}'`));
          continue;
        }
      }
      if (cmd === "cp" && item.type !== "link" && !fs.can(source, "r")) {
        say(err(`cp: cannot ${item.type === "directory" ? `access '${source}'` : `open '${source}' for reading`}: Permission denied`));
        continue;
      }
      const aside = existing && existing.type !== "directory" ? setAside(fs, dest, backup, suffix) : null;
      const shown = (from: string, to: string) => say(out(`${cmd === "cp" ? "" : "renamed "}'${from}' -> '${to}'${aside ? ` (backup: '${aside}')` : ""}`));
      if (cmd === "cp" && f.has("s", "l", "symbolic-link", "link")) {
        const soft = f.has("s", "symbolic-link");
        if (soft && !source.startsWith("/") && /\//.test(dest.replace(/^\.\//, ""))) say(err(`cp: '${dest}': can make relative symbolic links only in current directory`));
        else if (item.type === "directory") say(err(`cp: cannot link the directory '${source}': make a link to it with ln -s`));
        else if (existing && !aside && !(f.has("f", "force") && fs.removeItem(dest))) say(err(`cp: cannot create ${soft ? "symbolic" : "hard"} link '${dest}' to '${source}': File exists`));
        else if (!(soft ? fs.createLink(source, dest) : fs.createHardLink(source, dest))) say(err(`cp: cannot create ${soft ? "symbolic" : "hard"} link '${dest}' to '${source}': ${fs.problem}`));
        else if (f.has("v", "verbose")) shown(source, dest);
        continue;
      }
      const done = cmd === "cp" ? fs.copyItem(source, dest, options) : fs.moveItem(source, dest);
      if (!done) say(err(cmd === "cp" ? `cp: cannot ${existing || item.type !== "file" ? "copy" : "create regular file"} '${existing || item.type !== "file" ? source : dest}': ${fs.problem}` : `mv: cannot move '${source}' to '${dest}': ${fs.problem}`));
      else if (f.has("v", "verbose")) {
        const each = (from: string, to: string) => {
          shown(from, to);
          // What was copied, and not only linked to.
          if (cmd === "cp" && fs.getEntry(to)?.type === "directory") for (const child of fs.getDirectory(from)) each(joinPath(from, child.name), joinPath(to, child.name));
        };
        each(source, dest);
      }
    }
  };

export const cp: Command = { name: "cp", description: "Copy files and directories", execute: () => [], run: transfer("cp") };
export const mv: Command = { name: "mv", description: "Move or rename files and directories", execute: () => [], run: transfer("mv") };

export const rm: Command = {
  name: "rm",
  description: "Remove files and directories",
  execute: () => [],
  *run(args: string[], fs: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { bool: "rRfivId", long: ["recursive", "force", "interactive", "verbose", "dir", "no-preserve-root", "preserve-root", "one-file-system"] });
    const say = (line: TerminalLine) => io.write([line]);
    if (f.unknown) return void say(badFlag("rm", f.unknown));
    // Of -f and -i, the last one wins.
    const [last] = f.given.filter(([n]) => ["f", "force", "i", "I", "interactive"].includes(n)).slice(-1);
    const force = last?.[0] === "f" || last?.[0] === "force" || last?.[1] === "never";
    const always = last?.[0] === "i" || (last?.[0] === "interactive" && (last[1] === true || last[1] === "always"));
    const once = last?.[0] === "I" || last?.[1] === "once";
    if (f.operands.length === 0) return force ? undefined : void say(missing("rm", "operand"));
    const recursive = f.has("r", "R", "recursive");
    const count = f.operands.length;
    if (once && (recursive || count > 3) && !(yield* confirm(`rm: remove ${count} argument${count === 1 ? "" : "s"}${recursive ? " recursively" : ""}? `, fs, io))) return;
    const kindOf = (item: FileSystemItem) => (item.type === "directory" ? "directory" : item.type === "link" ? "symbolic link" : item.size === 0 ? "regular empty file" : "regular file");
    /** One by one, asking and telling: what -i and -v do with a directory. */
    const remove = function* (path: string, item: FileSystemItem): Running<boolean> {
      if (item.type === "directory") {
        const inside = [...fs.getDirectory(path)];
        if (always && inside.length > 0 && !(yield* confirm(`rm: descend into directory '${path}'? `, fs, io))) return false;
        for (const child of inside) yield* remove(joinPath(path, child.name), child);
        if (always && !(yield* confirm(`rm: remove directory '${path}'? `, fs, io))) return false;
        if (fs.getDirectory(path).length > 0) {
          if (!always) return false;
          say(err(`rm: cannot remove '${path}': Directory not empty`));
          return false;
        }
      }
      if (!fs.removeItem(path, true)) say(err(`rm: cannot remove '${path}': ${fs.problem}`));
      else if (f.has("v", "verbose")) say(out(`removed ${item.type === "directory" ? "directory " : ""}'${path}'`));
      return true;
    };
    for (const path of f.operands) {
      const abs = fs.resolvePath(path);
      if (/(^|\/)\.\.?\/?$/.test(path) && recursive) {
        say(err(`rm: refusing to remove '.' or '..' directory: skipping '${path}'`));
        continue;
      }
      if (abs === "/" && recursive && !f.has("no-preserve-root")) {
        say(err("rm: it is dangerous to operate recursively on '/'\nrm: use --no-preserve-root to override this failsafe"));
        continue;
      }
      const item = fs.getEntry(path);
      if (path.endsWith("/") && fs.isLink(path)) {
        // With -r it empties the directory before it finds that it cannot remove a link that way.
        if (recursive) for (const child of [...fs.vfs.list(abs)]) fs.removeItem(joinPath(path, child.name), true);
        say(err(`rm: cannot remove '${path}': ${recursive ? "Not a directory" : "Is a directory"}`));
        continue;
      }
      if (!item) {
        const reason = fs.whyMissing(path);
        if (!force || reason === "Permission denied") say(err(`rm: cannot remove '${path}': ${reason}`));
        continue;
      }
      const empty = item.type === "directory" && fs.vfs.list(abs).length === 0;
      if (item.type === "directory" && !recursive && !(f.has("d", "dir") && empty)) {
        say(err(`rm: cannot remove '${path}': ${f.has("d", "dir") ? "Directory not empty" : "Is a directory"}`));
        continue;
      }
      // Without -f a file you cannot write is confirmed first, even if you may remove it.
      const guarded = !force && !fs.can(path, "w") && item.type === "file";
      if (item.type !== "directory" && (always || (guarded && !io.in)) && !(yield* confirm(`rm: remove ${guarded ? "write-protected " : ""}${kindOf(item)} '${path}'? `, fs, io))) continue;
      if (abs === "/") for (const child of [...fs.vfs.list("/")]) fs.removeItem(`/${child.name}`, true);
      else if (item.type === "directory" && (always || f.has("v", "verbose"))) yield* remove(path, item);
      else if (!fs.removeItem(path, true)) say(err(`rm: cannot remove '${path}': ${fs.problem}`));
      else if (f.has("v", "verbose")) say(out(`removed '${path}'`));
    }
  },
};

// ---- chmod, chown, chgrp, umask -----------------------------------------------------

/** Apply a change to each path and, with -R, to what is inside. Links found on the way down are left alone. */
const each = (cmd: string, fs: ShellSession, paths: string[], recursive: boolean, change: (path: string, item: FileSystemItem) => TerminalLine | null, itself = false): TerminalLine[] => {
  const said: TerminalLine[] = [];
  const visit = (path: string, inside = false) => {
    const entry = fs.getEntry(path);
    if (inside && entry?.type === "link" && !itself) return;
    if (!entry || (!itself && !fs.pathExists(path))) {
      const reason = fs.whyMissing(path);
      const dangling = entry && reason === "No such file or directory";
      said.push(err(!dangling ? `${cmd}: cannot access '${path}': ${reason}` : cmd === "chmod" ? `chmod: cannot operate on dangling symlink '${path}'` : `${cmd}: cannot dereference '${path}': ${reason}`));
      return;
    }
    const line = change(path, itself ? entry : fs.getFile(path)!);
    if (line) said.push(line);
    if (recursive && entry.type === "directory") for (const child of fs.getDirectory(path)) visit(joinPath(path, child.name), true);
  };
  paths.forEach((path) => visit(path));
  return said;
};

/** With -f nothing is said of what failed, but the status tells. */
const tell = (io: ProcessIO, said: TerminalLine[], quiet: boolean): number => {
  io.write(said.filter((l) => !quiet || l.type !== "error"));
  return Number(said.some((l) => l.type === "error"));
};

export const chmod: Command = {
  name: "chmod",
  description: "Change who can read, write and run a file",
  execute: () => [],
  *run(args: string[], fs: ShellSession, io: ProcessIO): Running<number | void> {
    // Not parsed as flags: "-x" and "-w" are modes ("take execute away").
    const isFlag = (a: string) => /^-[Rvcf]+$|^--\w/.test(a);
    const flags = args.filter(isFlag);
    const f = parseFlags(flags, { bool: "Rvcf", long: ["recursive", "verbose", "changes", "silent", "quiet"], longValue: ["reference"] });
    if (f.unknown) return tell(io, [badFlag("chmod", f.unknown)], false);
    const model = f.get("reference");
    const words = args.filter((a) => !isFlag(a) && a !== "--");
    const like = model === undefined ? null : fs.getFile(model);
    if (model !== undefined && !like) return tell(io, [err(`chmod: failed to get attributes of '${model}': ${fs.whyMissing(model)}`)], false);
    const mode = like ? modeToOctal(like.permissions) : words.shift();
    if (!mode) return tell(io, [missing("chmod", "operand")], false);
    if (applyMode(mode, "----------") === null) return tell(io, [err(`chmod: invalid mode: ‘${mode}’\nTry 'chmod --help' for more information.`)], false);
    if (words.length === 0) return tell(io, [missing("chmod", like ? "operand" : `operand after ‘${mode}’`)], false);
    const shown = (permissions: string) => `${modeToOctal(permissions)} (${permissions.slice(1)})`;
    return tell(io, each("chmod", fs, words, f.has("R", "recursive"), (path, item) => {
      const next = applyMode(mode, item.permissions)!;
      if (!fs.setPermissions(path, next)) return err(`chmod: changing permissions of '${path}': ${fs.problem}`);
      if (next !== item.permissions) return f.has("v", "verbose", "c", "changes") ? out(`mode of '${path}' changed from ${shown(item.permissions)} to ${shown(next)}`) : null;
      return f.has("v", "verbose") ? out(`mode of '${path}' retained as ${shown(next)}`) : null;
    }), f.has("f", "silent", "quiet"));
  },
};

const setOwner = (cmd: "chown" | "chgrp"): Command["run"] =>
  function* (args: string[], fs: ShellSession, io: ProcessIO): Running<number | void> {
    const f: ParsedFlags = parseFlags(args, { bool: "Rvcfh", long: ["recursive", "verbose", "changes", "silent", "quiet", "no-dereference"], longValue: ["reference"] });
    const wrong = (line: TerminalLine) => tell(io, [line], false);
    const problem = flagProblem(cmd, f);
    if (problem) return wrong(problem);
    const files = [...f.operands];
    const model = f.get("reference");
    const like = model === undefined ? null : fs.getFile(model);
    if (model !== undefined && !like) return wrong(err(`${cmd}: failed to get attributes of '${model}': ${fs.whyMissing(model)}`));
    const spec = like ? (cmd === "chgrp" ? like.group : `${like.owner}:${like.group}`) : files.shift();
    if (spec === undefined) return wrong(missing(cmd, "operand"));
    if (files.length === 0) return wrong(missing(cmd, like ? "operand" : `operand after ‘${spec}’`));
    let owner: string | undefined;
    let group: string | undefined;
    if (cmd === "chgrp") group = spec;
    else {
      const [name, rest] = spec.split(/[:.](.*)/s);
      owner = name || undefined;
      // "user:" means the user's own group.
      group = rest === "" && spec.includes(":") ? findUser(fs.vfs, name)?.groups[0] : rest;
    }
    if (owner !== undefined && !findUser(fs.vfs, owner)) return wrong(err(`chown: invalid user: ‘${spec}’`));
    if (group && group !== "root" && !listGroups(fs.vfs).some((g) => g.name === group)) return wrong(err(`${cmd}: invalid group: ‘${spec}’`));
    const itself = f.has("h", "no-dereference");
    const what = cmd === "chown" ? "ownership" : "group";
    return tell(io, each(cmd, fs, files, f.has("R", "recursive"), (path, item) => {
      if (!fs.setOwner(path, owner, group, itself)) return err(`${cmd}: changing ${what} of '${path}': ${fs.problem}`);
      const now = (itself ? fs.getEntry(path) : fs.getFile(path))!;
      const shown = (i: FileSystemItem) => [...(owner !== undefined ? [i.owner] : []), ...(group ? [i.group] : [])].join(":");
      if (shown(now) !== shown(item)) return f.has("v", "verbose", "c", "changes") ? out(`changed ${what} of '${path}' from ${shown(item)} to ${shown(now)}`) : null;
      return f.has("v", "verbose") ? out(`${what} of '${path}' retained as ${shown(now)}`) : null;
    }, itself), f.has("f", "silent", "quiet"));
  };

export const chown: Command = { name: "chown", description: "Change the owner of a file", execute: () => [], run: setOwner("chown") };
export const chgrp: Command = { name: "chgrp", description: "Change the group of a file", execute: () => [], run: setOwner("chgrp") };

export const umask: Command = {
  name: "umask",
  description: "Choose the permissions new files do not get",
  execute: (args, fs: ShellSession) => {
    const spec = args.find((a) => a !== "-S");
    if (spec === undefined) {
      if (!args.includes("-S")) return lines([fs.umask.toString(8).padStart(4, "0")]);
      const letters = (n: number) => (n & 4 ? "r" : "") + (n & 2 ? "w" : "") + (n & 1 ? "x" : "");
      const kept = 0o777 & ~fs.umask;
      return lines([`u=${letters(kept >> 6)},g=${letters((kept >> 3) & 7)},o=${letters(kept & 7)}`]);
    }
    if (/^[0-7]{1,4}$/.test(spec)) fs.umask = parseInt(spec, 8) & 0o777;
    else {
      const kept = applyMode(spec, "-" + "rwxrwxrwx".replace(/./g, (c, i) => ((0o777 & ~fs.umask) & (1 << (8 - i)) ? c : "-")));
      if (kept === null) return [err(`bash: umask: ${spec}: invalid ${/^\d/.test(spec) ? "octal number" : "symbolic mode operator"}`)];
      fs.umask = 0o777 & ~modeToNumber(kept);
    }
    return [];
  },
};
