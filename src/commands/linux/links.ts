/** Files with more than one name, and names that lead to others. */
import { Command, TerminalLine } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { badFlag, baseName, err, joinPath, missing, out, parseFlags, text, yes } from "./util";

/** The path from one directory to another place: ../lib/x. */
const relative = (from: string, to: string): string => {
  const [a, b] = [from, to].map((p) => p.split("/").filter(Boolean));
  let same = 0;
  while (same < a.length && a[same] === b[same]) same++;
  return [...a.slice(same).map(() => ".."), ...b.slice(same)].join("/") || ".";
};
const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

export const ln: Command = {
  name: "ln",
  description: "Give a file another name, or make a link to it",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { bool: "sfinrTvPL", value: "t", long: ["symbolic", "force", "interactive", "no-dereference", "relative", "no-target-directory", "verbose"], longValue: ["target-directory"] });
    const say = (line: TerminalLine) => io.write([line]);
    if (f.unknown) return void say(badFlag("ln", f.unknown));
    const soft = f.has("s", "symbolic");
    if (f.has("r", "relative") && !soft) return void say(err("ln: cannot do --relative without --symbolic"));
    const names = [...f.operands];
    if (names.length === 0) return void say(missing("ln", "file operand"));

    const exact = f.has("T", "no-target-directory");
    const isTarget = (path: string) => session.isDirectory(path) && !(f.has("n", "no-dereference") && session.isLink(path));
    let directory = f.get("t", "target-directory");
    let single: string | undefined;
    if (exact) {
      if (names.length === 1) return void say(err(`ln: missing destination file operand after '${names[0]}'\nTry 'ln --help' for more information.`));
      if (names.length > 2) return void say(err(`ln: extra operand '${names[2]}'\nTry 'ln --help' for more information.`));
      single = names.pop();
    } else if (directory === undefined) {
      if (names.length === 1) directory = ".";
      else if (isTarget(names[names.length - 1])) directory = names.pop();
      else if (names.length === 2) single = names.pop();
      else {
        const last = names[names.length - 1];
        return void say(err(`ln: target '${last}': ${session.pathExists(last) ? "Not a directory" : session.whyMissing(last)}`));
      }
    } else if (!session.isDirectory(directory)) return void say(err(`ln: target directory '${directory}': ${session.pathExists(directory) ? "Not a directory" : session.whyMissing(directory)}`));

    for (const target of names) {
      const path = single ?? joinPath(directory!, baseName(target));
      if (!soft) {
        const item = session.getEntry(target);
        if (!item) {
          say(err(`ln: failed to access '${target}': ${session.whyMissing(target)}`));
          continue;
        }
        if (item.type === "directory") {
          say(err(`ln: ${target}: hard link not allowed for directory`));
          continue;
        }
      }
      const kind = soft ? "symbolic" : "hard";
      const existing = session.getEntry(path);
      if (existing) {
        const ask = f.has("i", "interactive") && session.interactive;
        if (ask && !yes(yield { ask: { prompt: `ln: replace '${path}'? ` } })) continue;
        if (ask || f.has("f", "force")) {
          if (existing.type === "directory") {
            say(err(`ln: ${path}: cannot overwrite directory`));
            continue;
          }
          if (session.resolvePath(target) === session.resolvePath(path) || (!soft && session.sameFile(target, path))) {
            say(err(`ln: '${target}' and '${path}' are the same file`));
            continue;
          }
          if (!session.removeItem(path)) {
            say(err(`ln: cannot remove '${path}': ${session.problem}`));
            continue;
          }
        }
      }
      const shown = f.has("r", "relative") ? relative(session.realPath(parentOf(session.resolvePath(path))) ?? "/", session.realPath(target) ?? session.resolvePath(target)) : target;
      if (!(soft ? session.createLink(shown, path) : session.createHardLink(target, path))) say(err(`ln: failed to create ${kind} link '${path}'${soft || session.problem === "File exists" ? "" : ` => '${target}'`}: ${session.problem}`));
      else if (f.has("v", "verbose")) say(out(soft ? `'${path}' -> '${shown}'` : `'${path}' => '${target}'`));
    }
  },
};

/** How much of a path has to exist for readlink and realpath. */
type Strict = "all" | "parent" | "none";

/** The real path of a file, or why there is none. */
const canonical = (session: ShellSession, path: string, strict: Strict): { path: string } | { error: string } => {
  const real = session.realPath(path);
  const reason = session.whyMissing(path);
  if (real === null) return { error: "Too many levels of symbolic links" };
  if (strict === "none" || session.pathExists(path)) return { path: real };
  if (strict === "all" || !session.isDirectory(parentOf(real))) return { error: reason };
  return { path: real };
};

export const readlink: Command = {
  name: "readlink",
  description: "Say where a link points",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "femnqsvz", long: ["canonicalize", "canonicalize-existing", "canonicalize-missing", "no-newline", "quiet", "silent", "verbose", "zero"] });
    if (f.unknown) return [badFlag("readlink", f.unknown)];
    if (f.operands.length === 0) return [missing("readlink", "operand")];
    const strict: Strict | undefined = f.has("e", "canonicalize-existing") ? "all" : f.has("m", "canonicalize-missing") ? "none" : f.has("f", "canonicalize") ? "parent" : undefined;
    const end = f.has("z", "zero") ? "\0" : f.has("n", "no-newline") && f.operands.length === 1 ? "" : "\n";
    return f.operands.flatMap((path) => {
      const item = session.getEntry(path);
      const found = strict ? canonical(session, path, strict) : item?.type === "link" ? { path: item.target! } : { error: item ? "Invalid argument" : session.whyMissing(path) };
      if ("path" in found) return text(found.path + end);
      // It says nothing unless it is asked to: the status is the answer.
      session.status = 1;
      return f.has("v", "verbose") ? [err(`readlink: ${path}: ${found.error}`)] : [];
    });
  },
};

export const realpath: Command = {
  name: "realpath",
  description: "Print the whole path of a file, with no links in it",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "emqszLP", long: ["canonicalize-existing", "canonicalize-missing", "quiet", "strip", "no-symlinks", "zero", "logical", "physical"], longValue: ["relative-to", "relative-base"] });
    if (f.unknown) return [badFlag("realpath", f.unknown)];
    if (f.operands.length === 0) return [missing("realpath", "operand")];
    const strict: Strict = f.has("e", "canonicalize-existing") ? "all" : f.has("m", "canonicalize-missing") ? "none" : "parent";
    const base = f.get("relative-to");
    return f.operands.flatMap((path) => {
      const found = f.has("s", "strip", "no-symlinks") ? { path: session.logicalPath(path) } : canonical(session, path, strict);
      if ("error" in found) {
        session.status = 1;
        return f.has("q", "quiet") ? [] : [err(`realpath: ${path}: ${found.error}`)];
      }
      return text((base === undefined ? found.path : relative(session.realPath(base) ?? base, found.path)) + (f.has("z", "zero") ? "\0" : "\n"));
    });
  },
};

export const unlink: Command = {
  name: "unlink",
  description: "Remove one name of a file",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "" });
    if (f.unknown) return [badFlag("unlink", f.unknown)];
    const [path, extra] = f.operands;
    if (path === undefined) return [missing("unlink", "operand")];
    if (extra !== undefined) return [err(`unlink: extra operand '${extra}'\nTry 'unlink --help' for more information.`)];
    return !session.removeItem(path) ? [err(`unlink: cannot unlink '${path}': ${session.problem}`)] : [];
  },
};
