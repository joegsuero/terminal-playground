/** Creating, copying, moving and removing files, and who they belong to. */
import { Command, TerminalLine } from "@/types/types";
import { findUser, listGroups } from "@/lib/access";
import { applyMode, modeToNumber } from "@/lib/mode";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { parseDate } from "@/lib/parseDate";
import { badFlag, baseName, err, flagProblem, joinPath, lines, out, parseFlags, ParsedFlags, setTime } from "./util";

const missing = (cmd: string, what: string) => err(`${cmd}: missing ${what}\nTry '${cmd} --help' for more information.`);

// ---- mkdir, rmdir, touch ---------------------------------------------------------

export const mkdir: Command = {
  name: "mkdir",
  description: "Create directories",
  execute: (args, fs: ShellSession) => {
    const f = parseFlags(args, { bool: "pv", value: "m", long: ["parents", "verbose"], longValue: ["mode"] });
    if (f.unknown) return [badFlag("mkdir", f.unknown)];
    if (f.operands.length === 0) return [missing("mkdir", "operand")];
    const mode = f.get("m", "mode");
    if (mode !== undefined && applyMode(mode, "d---------") === null) return [err(`mkdir: invalid mode '${mode}'`)];
    return f.operands.flatMap((dir) => {
      if (!fs.createDirectory(dir, f.has("p", "parents"))) return [err(`mkdir: cannot create directory '${dir}': ${fs.problem}`)];
      if (mode !== undefined) fs.setPermissions(dir, applyMode(mode, "drwxrwxrwx")!);
      return f.has("v", "verbose") ? [out(`mkdir: created directory '${dir}'`)] : [];
    });
  },
};

export const rmdir: Command = {
  name: "rmdir",
  description: "Remove empty directories",
  execute: (args, fs: ShellSession) => {
    const f = parseFlags(args, { bool: "pv", long: ["parents", "verbose"] });
    if (f.unknown) return [badFlag("rmdir", f.unknown)];
    if (f.operands.length === 0) return [missing("rmdir", "operand")];
    return f.operands.flatMap((dir) => {
      const item = fs.getFile(dir);
      const reason = !item ? fs.whyMissing(dir) : item.type !== "directory" ? "Not a directory" : fs.vfs.list(fs.resolvePath(dir)).length > 0 ? "Directory not empty" : null;
      if (reason || !fs.removeItem(dir, true)) return [err(`rmdir: failed to remove '${dir}': ${reason ?? fs.problem}`)];
      return f.has("v", "verbose") ? [out(`rmdir: removing directory, '${dir}'`)] : [];
    });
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
      if (when) setTime(fs, file, when);
      return [];
    });
  },
};

// ---- cp, mv, rm --------------------------------------------------------------------

const yes = (reply: string | null | undefined) => /^\s*[yY]/.test(reply ?? "");

/** What cp and mv share: several sources, one destination, and asking first. */
const transfer = (cmd: "cp" | "mv") =>
  function* (args: string[], fs: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { bool: "rRafivnuTp", value: "t", long: ["recursive", "archive", "force", "interactive", "verbose", "no-clobber", "update"], longValue: ["target-directory"] });
    const say = (...list: TerminalLine[]) => io.write(list);
    if (f.unknown) return void say(badFlag(cmd, f.unknown));
    const operands = [...f.operands];
    const target = f.get("t", "target-directory") ?? (operands.length > 1 ? operands.pop() : undefined);
    if (operands.length === 0) return void say(missing(cmd, "file operand"));
    if (target === undefined) return void say(err(`${cmd}: missing destination file operand after '${operands[0]}'\nTry '${cmd} --help' for more information.`));
    if ((operands.length > 1 || target.endsWith("/")) && !fs.isDirectory(target)) {
      return void say(err(operands.length > 1 ? `${cmd}: target '${target}': ${fs.pathExists(target) ? "Not a directory" : fs.whyMissing(target)}` : `${cmd}: cannot ${cmd === "cp" ? "create regular file" : "move"} '${cmd === "cp" ? target : `${operands[0]}' to '${target}`}': Not a directory`));
    }

    for (const source of operands) {
      const item = fs.getFile(source);
      if (!item) {
        say(err(`${cmd}: cannot stat '${source}': ${fs.whyMissing(source)}`));
        continue;
      }
      const recursive = cmd === "mv" || f.has("r", "R", "a", "recursive", "archive");
      if (item.type === "directory" && !recursive) {
        say(err(`cp: -r not specified; omitting directory '${source}'`));
        continue;
      }
      const dest = fs.isDirectory(target) ? joinPath(target, baseName(fs.resolvePath(source))) : target;
      const existing = fs.getFile(dest);
      if (fs.resolvePath(dest) === fs.resolvePath(source)) {
        say(err(`${cmd}: '${source}' and '${dest}' are the same file`));
        continue;
      }
      if ((fs.resolvePath(dest) + "/").startsWith(fs.resolvePath(source) + "/") && item.type === "directory") {
        say(err(cmd === "cp" ? `cp: cannot copy a directory, '${source}', into itself, '${dest}'` : `mv: cannot move '${source}' to a subdirectory of itself, '${dest}'`));
        continue;
      }
      if (existing) {
        if (existing.type === "directory" && item.type !== "directory") {
          say(err(`${cmd}: cannot overwrite directory '${dest}' with non-directory`));
          continue;
        }
        if (existing.type !== "directory" && item.type === "directory") {
          say(err(`${cmd}: cannot overwrite non-directory '${dest}' with directory '${source}'`));
          continue;
        }
        if (f.has("n", "no-clobber") || (f.has("u", "update") && existing.modified >= item.modified)) continue;
        if (f.has("i", "interactive") && fs.interactive && !yes(yield { ask: { prompt: `${cmd}: overwrite '${dest}'? ` } })) continue;
      }
      const done = cmd === "cp" ? fs.copyItem(source, target, recursive) : fs.moveItem(source, target);
      if (!done) say(err(cmd === "cp" ? `cp: cannot ${existing || item.type === "directory" ? "copy" : "create regular file"} '${existing || item.type === "directory" ? source : dest}': ${fs.problem}` : `mv: cannot move '${source}' to '${dest}': ${fs.problem}`));
      else if (f.has("v", "verbose")) say(out(cmd === "cp" ? `'${source}' -> '${dest}'` : `renamed '${source}' -> '${dest}'`));
    }
  };

export const cp: Command = { name: "cp", description: "Copy files and directories", execute: () => [], run: transfer("cp") };
export const mv: Command = { name: "mv", description: "Move or rename files and directories", execute: () => [], run: transfer("mv") };

export const rm: Command = {
  name: "rm",
  description: "Remove files and directories",
  execute: () => [],
  *run(args: string[], fs: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { bool: "rRfivId", long: ["recursive", "force", "interactive", "verbose", "dir", "no-preserve-root"] });
    const say = (line: TerminalLine) => io.write([line]);
    if (f.unknown) return void say(badFlag("rm", f.unknown));
    const force = f.has("f", "force");
    if (f.operands.length === 0) return force ? undefined : void say(missing("rm", "operand"));
    const recursive = f.has("r", "R", "recursive");
    for (const path of f.operands) {
      const abs = fs.resolvePath(path);
      if (/(^|\/)\.\.?\/?$/.test(path)) {
        say(err(`rm: refusing to remove '.' or '..' directory: skipping '${path}'`));
        continue;
      }
      if (abs === "/" && recursive && !f.has("no-preserve-root")) {
        say(err("rm: it is dangerous to operate recursively on '/'\nrm: use --no-preserve-root to override this failsafe"));
        continue;
      }
      const item = fs.getFile(path);
      if (!item) {
        const reason = fs.whyMissing(path);
        if (!force || reason === "Permission denied") say(err(`rm: cannot remove '${path}': ${reason}`));
        continue;
      }
      const empty = item.type === "directory" && fs.vfs.list(abs).length === 0;
      if (item.type === "directory" && !recursive && !(f.has("d", "dir") && empty)) {
        say(err(`rm: cannot remove '${path}': Is a directory`));
        continue;
      }
      // Without -f a file you cannot write is confirmed first, even if you may remove it.
      const guarded = !force && !fs.can(path, "w") && item.type === "file";
      if (fs.interactive && !io.in && (f.has("i", "interactive") || guarded)) {
        const kind = item.type === "directory" ? "directory" : item.size === 0 ? "regular empty file" : "regular file";
        if (!yes(yield { ask: { prompt: `rm: remove ${guarded ? "write-protected " : ""}${kind} '${path}'? ` } })) continue;
      }
      if (abs === "/") for (const child of [...fs.vfs.list("/")]) fs.removeItem(`/${child.name}`, true);
      else if (!fs.removeItem(path, true)) say(err(`rm: cannot remove '${path}': ${fs.problem}`));
      else if (f.has("v", "verbose")) say(out(`removed ${item.type === "directory" ? "directory " : ""}'${path}'`));
    }
  },
};

// ---- chmod, chown, chgrp, umask -----------------------------------------------------

/** Apply a change to each path and, with -R, to what is inside. */
const each = (cmd: string, fs: ShellSession, paths: string[], recursive: boolean, change: (path: string) => string | null): TerminalLine[] => {
  const problems: TerminalLine[] = [];
  const visit = (path: string) => {
    const item = fs.getFile(path);
    if (!item) {
      problems.push(err(`${cmd}: cannot access '${path}': ${fs.whyMissing(path)}`));
      return;
    }
    const problem = change(path);
    if (problem) problems.push(err(problem));
    if (recursive && item.type === "directory") for (const child of fs.getDirectory(path)) visit(joinPath(path, child.name));
  };
  paths.forEach(visit);
  return problems;
};

export const chmod: Command = {
  name: "chmod",
  description: "Change who can read, write and run a file",
  execute: (args, fs: ShellSession) => {
    const recursive = args.some((a) => a === "-R" || a === "--recursive");
    // Not parsed as flags: "-x" and "-w" are modes ("take execute away").
    const [mode, ...files] = args.filter((a) => !["-R", "--recursive", "-v", "-f"].includes(a));
    if (!mode) return [missing("chmod", "operand")];
    if (applyMode(mode, "----------") === null) return [err(`chmod: invalid mode: '${mode}'\nTry 'chmod --help' for more information.`)];
    if (files.length === 0) return [missing("chmod", `operand after '${mode}'`)];
    return each("chmod", fs, files, recursive, (path) =>
      fs.setPermissions(path, applyMode(mode, fs.getFile(path)!.permissions)!) ? null : `chmod: changing permissions of '${path}': ${fs.problem}`
    );
  },
};

const setOwner = (cmd: "chown" | "chgrp", args: string[], fs: ShellSession): TerminalLine[] => {
  const f: ParsedFlags = parseFlags(args, { bool: "Rvfh", long: ["recursive", "verbose"] });
  if (f.unknown) return [badFlag(cmd, f.unknown)];
  const [spec, ...files] = f.operands;
  if (spec === undefined) return [missing(cmd, "operand")];
  if (files.length === 0) return [missing(cmd, `operand after '${spec}'`)];
  let owner: string | undefined;
  let group: string | undefined;
  if (cmd === "chgrp") group = spec;
  else {
    const [name, rest] = spec.split(/[:.](.*)/s);
    owner = name || undefined;
    // "user:" means the user's own group.
    group = rest === "" && spec.includes(":") ? findUser(fs.vfs, name)?.groups[0] : rest;
  }
  if (owner !== undefined && !findUser(fs.vfs, owner)) return [err(`chown: invalid user: '${spec}'`)];
  if (group && group !== "root" && !listGroups(fs.vfs).some((g) => g.name === group)) return [err(`${cmd}: invalid group: '${spec}'`)];
  return each(cmd, fs, files, f.has("R", "recursive"), (path) =>
    fs.setOwner(path, owner, group) ? null : `${cmd}: changing ${cmd === "chown" ? "ownership" : "group"} of '${path}': ${fs.problem}`
  );
};

export const chown: Command = { name: "chown", description: "Change the owner of a file", execute: (args, fs) => setOwner("chown", args, fs) };
export const chgrp: Command = { name: "chgrp", description: "Change the group of a file", execute: (args, fs) => setOwner("chgrp", args, fs) };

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
