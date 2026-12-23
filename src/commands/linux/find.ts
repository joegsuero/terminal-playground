/** find: tests joined with -and, -or and !, then what to do with each match. */
import { Command, TerminalLine } from "@/types/types";
import { listGroups, listUsers } from "@/lib/access";
import { unescape } from "@/lib/format";
import { globRegex } from "@/lib/glob";
import { applyMode, modeToNumber } from "@/lib/mode";
import type { ProcessIO, Running } from "@/lib/process";
import { posixRegex } from "@/lib/regex";
import { parseDate } from "@/lib/parseDate";
import type { ShellSession } from "@/lib/ShellSession";
import { strftime } from "@/lib/strftime";
import { formatDateForLs } from "@/lib/terminalUtils";
import type { FileSystemItem } from "@/lib/vfs";
import { baseName, err, flagProblem, joinPath, lines, parseFlags, text } from "./util";

interface Found {
  /** As printed: it starts with the path the user gave. */
  path: string;
  item: FileSystemItem;
  depth: number;
  /** The path of the command this one was found under. */
  start: string;
}
type Test = (f: Found) => Running<boolean>;

/** The kind of an entry, as -type and -xtype name it. */
const letterOf = (item: FileSystemItem) => (item.device ? item.permissions[0] : { directory: "d", file: "f", link: "l" }[item.type]);

class FindError extends Error {}

/** "+5", "-5" and "5": more than, less than, exactly. */
const amount = (value: string, name: string): ((n: number) => boolean) => {
  const m = value?.match(/^([-+]?)(\d+)$/);
  if (!m) throw new FindError(value === undefined ? `missing argument to \`${name}'` : `invalid argument \`${value}' to \`${name}'`);
  const n = Number(m[2]);
  return (x) => (m[1] === "+" ? x > n : m[1] === "-" ? x < n : x === n);
};

/** `-perm`: 644, or u+x,g=r with letters. */
const modeOf = (text: string): number | null => {
  if (/^[0-7]{1,4}$/.test(text)) return parseInt(text, 8);
  const made = applyMode(text, "----------");
  return made === null ? null : modeToNumber(made);
};

const UNITS: Record<string, number> = { c: 1, w: 2, b: 512, k: 1024, M: 1024 ** 2, G: 1024 ** 3 };

/** The KiB something takes on the disk. */
const disk = (item: FileSystemItem) => (item.type === "directory" ? 4 : item.type === "link" ? 0 : Math.ceil(item.size / 4096) * 4);

/** The line -ls prints. */
const listed = ({ path, item }: Found, session: ShellSession): string => {
  const at = session.resolvePath(path);
  const numbers = `${String(session.vfs.inode(at)).padStart(9)} ${String(disk(item)).padStart(6)} ${item.permissions} ${String(session.vfs.links(at)).padStart(3)}`;
  return `${numbers} ${item.owner.padEnd(8)} ${item.group.padEnd(8)} ${String(item.size).padStart(8)} ${formatDateForLs(item.modified)} ${path}${item.type === "link" ? ` -> ${item.target}` : ""}\n`;
};

const run = function* (args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
  let i = 0;
  // -L follows every link, -H only those it is given.
  let mode = "P";
  while (/^-[HLP]$/.test(args[i] ?? "")) mode = args[i++][1];
  const starts: string[] = [];
  while (i < args.length && !/^[-(!]/.test(args[i])) starts.push(args[i++]);
  if (starts.length === 0) starts.push(".");

  let minDepth = 0;
  let maxDepth = Infinity;
  let depthFirst = false;
  let acts = false;
  let failed = false;
  const pruned = new Set<string>();
  /** Commands of `-exec ... {} +`, run once at the end with every match. */
  const batches: { argv: string[]; paths: string[] }[] = [];
  /** `-quit`: leave everything at once. */
  let over = false;
  let extended = false;
  let sinceMidnight = false;
  /** Files of -fprint, with what goes in them. */
  const reports = new Map<string, string>();
  const say = (content: string) => io.write(text(content));

  const primary = (): Test => {
    const name = args[i++];
    const value = () => {
      if (i >= args.length) throw new FindError(`missing argument to \`${name}'`);
      return args[i++];
    };
    const yes = (fn: (f: Found) => boolean): Test => function* (f) { return fn(f); };
    switch (name) {
      case "(": {
        const inner = either();
        if (args[i++] !== ")") throw new FindError("invalid expression; I was expecting to find a ')' somewhere but did not see one.");
        return inner;
      }
      case "!":
      case "-not": {
        const inner = primary();
        return function* (f) { return !(yield* inner(f)); };
      }
      case "-name":
      case "-iname": {
        const regex = globRegex(value(), name === "-iname" ? "i" : "");
        return yes((f) => regex.test(f.path === "/" ? "/" : baseName(f.path)));
      }
      case "-path":
      case "-ipath":
      case "-iwholename":
      case "-wholename": {
        const regex = globRegex(value(), name.startsWith("-i") ? "i" : "");
        return yes((f) => regex.test(f.path));
      }
      case "-regextype": {
        const kind = value();
        if (!/^(posix-|gnu-)?(extended|egrep|awk|basic|minimal-basic|grep|emacs|sed)$|^(emacs|grep|sed|ed|findutils-default)$/.test(kind)) throw new FindError(`Unknown regular expression type ‘${kind}’; valid types are ‘findutils-default’, ‘ed’, ‘emacs’, ‘gnu-awk’, ‘grep’, ‘posix-awk’, ‘awk’, ‘posix-basic’, ‘posix-egrep’, ‘egrep’, ‘posix-extended’, ‘posix-minimal-basic’, ‘sed’, ‘svr4-ed’.`);
        extended = /extended|egrep|awk/.test(kind);
        return yes(() => true);
      }
      case "-regex":
      case "-iregex": {
        const regex = new RegExp(`^(?:${posixRegex(value(), { extended }).source})$`, name === "-iregex" ? "i" : "");
        return yes((f) => regex.test(f.path));
      }
      case "-type": {
        const kinds = value().split(",");
        const bad = kinds.find((k) => !/^[fdlbcps]$/.test(k));
        if (bad !== undefined) throw new FindError(`Unknown argument to -type: ${bad}`);
        return yes((f) => kinds.includes(letterOf(f.item)));
      }
      case "-xtype": {
        // The type of what a link leads to; a broken one is still a link.
        const kinds = value().split(",");
        return yes((f) => kinds.includes(letterOf(session.getFile(f.path) ?? f.item)));
      }
      case "-lname":
      case "-ilname": {
        const regex = globRegex(value(), name === "-ilname" ? "i" : "");
        return yes((f) => f.item.type === "link" && regex.test(f.item.target!));
      }
      case "-samefile": {
        const other = value();
        if (!session.getEntry(other)) throw new FindError(`‘${other}’: ${session.whyMissing(other)}`);
        return yes((f) => f.item.type !== "link" && session.sameFile(f.path, other));
      }
      case "-links": {
        const matches = amount(value(), "-links");
        return yes((f) => matches(session.vfs.links(session.resolvePath(f.path))));
      }
      case "-inum": {
        const matches = amount(value(), "-inum");
        return yes((f) => matches(session.vfs.inode(session.resolvePath(f.path))));
      }
      case "-empty":
        return yes((f) => (f.item.type === "directory" ? session.getDirectory(f.path).length === 0 : f.item.size === 0));
      case "-size": {
        const m = value().match(/^([-+]?\d+)([cwbkMG]?)$/);
        if (!m) throw new FindError(`invalid -size type \`${args[i - 1].replace(/^[-+]?\d*/, "")[0] ?? ""}'`);
        const matches = amount(m[1], "-size");
        // Sizes round up to whole units, as in find.
        return yes((f) => matches(Math.ceil(f.item.size / UNITS[m[2] || "b"])));
      }
      case "-mtime":
      case "-mmin":
      case "-atime":
      case "-amin":
      case "-ctime":
      case "-cmin": {
        // A file has one date here: when it was read is not kept.
        const matches = amount(value(), name);
        const unit = name.endsWith("time") ? 86_400_000 : 60_000;
        const now = sinceMidnight ? new Date().setHours(24, 0, 0, 0) : Date.now();
        return yes((f) => matches(Math.floor((now - f.item.modified.getTime()) / unit)));
      }
      case "-daystart":
        sinceMidnight = true;
        return yes(() => true);
      case "-newer":
      case "-newermm":
      case "-newermt": {
        const other = value();
        const time = (name === "-newermt" ? parseDate(other) : session.getFile(other)?.modified)?.getTime();
        if (time === undefined) throw new FindError(name === "-newermt" ? `I cannot figure out how to interpret ‘${other}’ as a date or time` : `‘${other}’: ${session.whyMissing(other)}`);
        return yes((f) => f.item.modified.getTime() > time);
      }
      case "-user": {
        const given = value();
        const who = listUsers(session.vfs).find((u) => u.name === given || String(u.uid) === given)?.name;
        if (!who) throw new FindError(`‘${given}’ is not the name of a known user`);
        return yes((f) => f.item.owner === who);
      }
      case "-group": {
        const who = value();
        return yes((f) => f.item.group === who);
      }
      case "-nouser":
        return yes((f) => !listUsers(session.vfs).some((u) => u.name === f.item.owner));
      case "-nogroup":
        return yes((f) => !listGroups(session.vfs).some((g) => g.name === f.item.group));
      case "-readable":
      case "-writable":
      case "-executable":
        return yes((f) => session.can(f.path, name === "-readable" ? "r" : name === "-writable" ? "w" : "x"));
      case "-perm": {
        const m = value().match(/^([-/]?)(.+)$/);
        const mode = m && modeOf(m[2]);
        if (!m || mode === null) throw new FindError(`invalid mode ‘${args[i - 1]}’`);
        return yes((f) => {
          const has = modeToNumber(f.item.permissions);
          return m[1] === "-" ? (has & mode) === mode : m[1] === "/" ? mode === 0 || (has & mode) !== 0 : has === mode;
        });
      }
      case "-maxdepth":
      case "-mindepth": {
        const levels = value();
        if (!/^\d+$/.test(levels)) throw new FindError(`Expected a positive decimal integer argument to ${name}, but got ‘${levels}’`);
        if (name === "-maxdepth") maxDepth = Number(levels);
        else minDepth = Number(levels);
        return yes(() => true);
      }
      case "-noleaf":
      case "-mount":
      case "-xdev":
      case "-ignore_readdir_race":
        return yes(() => true);
      case "-false":
        return yes(() => false);
      case "-depth":
        depthFirst = true;
        return yes(() => true);
      case "-true":
        return yes(() => true);
      case "-prune":
        return yes((f) => {
          pruned.add(f.path);
          return true;
        });

      case "-print":
        acts = true;
        return yes((f) => (say(f.path + "\n"), true));
      case "-print0":
        acts = true;
        return yes((f) => (say(f.path + "\0"), true));
      case "-fprint": {
        acts = true;
        const file = value();
        const problem = session.openForWrite(file, false);
        if (problem) throw new FindError(`‘${file}’: ${problem}`);
        reports.set(file, "");
        return yes((f) => (reports.set(file, `${reports.get(file)}${f.path}\n`), true));
      }
      case "-printf": {
        acts = true;
        const template = value();
        return yes((f) => (say(filled(template, f, session)), true));
      }
      case "-quit":
        acts = true;
        return yes(() => (over = true));
      case "-ls":
        acts = true;
        return yes((f) => (say(listed(f, session)), true));
      case "-delete":
        acts = true;
        depthFirst = true;
        return yes((f) => {
          if (f.path === ".") return true;
          if (f.item.type === "directory" && session.getDirectory(f.path).length > 0) {
            io.write([err(`find: cannot delete ‘${f.path}’: Directory not empty`)]);
            failed = true;
            return false;
          }
          if (session.removeItem(f.path, true)) return true;
          io.write([err(`find: cannot delete ‘${f.path}’: ${session.problem}`)]);
          failed = true;
          return false;
        });
      case "-exec":
      case "-execdir":
      case "-ok": {
        acts = true;
        const end = args.findIndex((a, k) => k >= i && (a === ";" || (a === "+" && args[k - 1] === "{}")));
        if (end === -1) throw new FindError(`missing argument to \`${name}'`);
        const argv = args.slice(i, end);
        i = end + 1;
        if (argv.length === 0) throw new FindError(`invalid argument \`;' to \`${name}'`);
        if (args[end] === "+") {
          const batch = { argv: argv.slice(0, -1), paths: [] as string[] };
          batches.push(batch);
          return yes((f) => (batch.paths.push(f.path), true));
        }
        return function* (f) {
          const command = argv.map((a) => a.split("{}").join(f.path));
          if (name === "-ok") {
            const reply = yield { ask: { prompt: `< ${command[0]} ... ${f.path} > ? ` } };
            if (!/^y/i.test(reply ?? "")) return false;
          }
          if (name !== "-execdir") return (yield* execute(command)) === 0;
          // From the directory of the file, and with its name alone.
          const back = session.cwd;
          const inside = argv.map((a) => a.split("{}").join(`./${baseName(f.path)}`));
          session.cwd = session.resolvePath(joinPath(f.path, ".."));
          try {
            return (yield* execute(inside)) === 0;
          } finally {
            session.cwd = back;
          }
        };
      }
      default:
        if (name === ")" || !name) throw new FindError("invalid expression");
        throw new FindError(name.startsWith("-") ? `unknown predicate \`${name}'` : `paths must precede expression: \`${name}'`);
    }
  };

  const execute = function* (argv: string[]): Running {
    if (!session.isProgram(argv[0])) {
      io.write([err(`find: ‘${argv[0]}’: No such file or directory`)]);
      return 127;
    }
    return yield* io.interpreter.call(argv, io, { functions: false });
  };

  const both = (): Test => {
    let left = primary();
    while (i < args.length && !["-o", "-or", ")"].includes(args[i])) {
      if (args[i] === "-a" || args[i] === "-and") i++;
      const a = left;
      const b = primary();
      left = function* (f) { return (yield* a(f)) && (yield* b(f)); };
    }
    return left;
  };
  const either = (): Test => {
    let left = both();
    while (args[i] === "-o" || args[i] === "-or") {
      i++;
      const a = left;
      const b = both();
      left = function* (f) { return (yield* a(f)) || (yield* b(f)); };
    }
    return left;
  };

  let test: Test = function* () { return true; };
  try {
    if (i < args.length) {
      test = either();
      if (i < args.length) throw new FindError("you have too many ')'");
    }
  } catch (e) {
    if (!(e instanceof Error)) throw e;
    io.write([err(`find: ${e.message}`)]);
    return 1;
  }

  const visit = function* (f: Found, above: string[] = []): Running<void> {
    if (over) return;
    const check = function* (): Running<void> {
      if (f.depth >= minDepth && (yield* test(f)) && !acts) say(f.path + "\n");
    };
    if (!depthFirst) yield* check();
    if (f.item.type === "directory" && f.depth < maxDepth && !pruned.has(f.path)) {
      if (!session.can(f.path, "r")) {
        io.write([err(`find: ‘${f.path}’: Permission denied`)]);
        failed = true;
      }
      const inside = [...session.getDirectory(f.path)].sort((a, b) => a.name.localeCompare(b.name));
      const real = session.realPath(f.path)!;
      for (const item of inside) {
        const path = joinPath(f.path, item.name);
        const led = item.type === "link" && mode === "L" ? session.realPath(path) : null;
        if (led !== null && [...above, real].includes(led)) {
          io.write([err(`find: File system loop detected; ‘${path}’ is part of the same file system loop as ‘${path.split("/").slice(0, f.depth - above.length + 1 + [...above, real].indexOf(led)).join("/")}’.`)]);
          failed = true;
          continue;
        }
        yield* visit({ path, item: led === null ? item : session.getFile(path) ?? item, depth: f.depth + 1, start: f.start }, [...above, real]);
      }
    }
    if (depthFirst) yield* check();
  };
  for (const start of starts) {
    const item = (mode === "P" ? null : session.getFile(start)) ?? session.getEntry(start);
    if (item) yield* visit({ path: start, item, depth: 0, start });
    else {
      io.write([err(`find: ‘${start}’: ${session.whyMissing(start)}`)]);
      failed = true;
    }
  }
  for (const { argv, paths } of batches) if (paths.length > 0 && (yield* execute([...argv, ...paths])) !== 0) failed = true;
  for (const [file, content] of reports) session.createFile(file, content);
  return Number(failed);
};

/** Fill a -printf format: %p, %-10f, \\n... */
const filled = (template: string, { path, item, depth, start }: Found, session: ShellSession): string => {
  const date = (kind: string) => (kind === "@" ? `${Math.floor(item.modified.getTime() / 1000)}.0000000000` : kind === "+" ? strftime("%Y-%m-%d+%H:%M:%S.0000000000", item.modified) : strftime(`%${kind}`, item.modified));
  const blocks = disk(item);
  const at = session.resolvePath(path);
  const values: Record<string, () => string> = {
    p: () => path, f: () => baseName(path), h: () => (path.includes("/") ? path.replace(/\/[^/]*$/, "") || "/" : "."), P: () => (path === start ? "" : path.slice(joinPath(start, "").length)), H: () => start, d: () => String(depth),
    s: () => String(item.size), k: () => String(blocks), b: () => String(blocks * 2), m: () => modeToNumber(item.permissions).toString(8), M: () => item.permissions,
    u: () => item.owner, g: () => item.group, y: () => letterOf(item), Y: () => (item.type === "link" && !session.getFile(path) ? "N" : letterOf(session.getFile(path) ?? item)), l: () => item.target ?? "", n: () => String(session.vfs.links(at)), i: () => String(session.vfs.inode(at)), t: () => strftime("%a %b %e %H:%M:%S.0000000000 %Y", item.modified), a: () => date("c"), c: () => date("c"), "%": () => "%",
  };
  return unescape(template.replace(/%([-0]?)(\d*)([TAC])(.)|%([-0]?)(\d*)([a-zA-Z%])/g, (whole, _f1, _w1, dated, kind, flag, width, c) => {
    if (dated) return date(kind);
    const text = Object.hasOwn(values, c) ? values[c]() : whole;
    return flag === "-" ? text.padEnd(Number(width)) : text.padStart(Number(width), flag === "0" ? "0" : " ");
  }));
};

export const find: Command = {
  name: "find",
  description: "Look for files by name, type, size...",
  execute: () => [],
  run,
};

/** Lines of the paths under a directory, sizes included: what du adds up. */
export const du: Command = {
  name: "du",
  description: "Show how much space directories take",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "abchkmsxLHPl", value: "d", long: ["all", "bytes", "apparent-size", "total", "human-readable", "summarize", "one-file-system", "dereference"], longValue: ["max-depth", "exclude"] });
    const wrong = flagProblem("du", f);
    if (wrong) return [wrong];
    const given = f.get("d", "max-depth");
    if (given !== undefined && !/^\d+$/.test(given)) return [err(`du: invalid maximum depth '${given}'\nTry 'du --help' for more information.`)];
    const limit = given !== undefined ? Number(given) : f.has("s", "summarize") ? 0 : Infinity;
    const bytes = f.has("b", "bytes");
    const exact = bytes || f.has("apparent-size");
    const skipped = f.all("exclude").map((p) => globRegex(p));
    const show = (blocks: number) => {
      if (bytes) return String(blocks);
      if (f.has("m")) return String(Math.ceil(blocks / 1024 ** 2));
      if (!f.has("h", "human-readable")) return String(Math.ceil(blocks / 1024));
      for (const [unit, size] of [["G", 1024 ** 3], ["M", 1024 ** 2], ["K", 1024]] as const) {
        if (blocks >= size) return (blocks / size < 10 ? (Math.ceil((blocks / size) * 10) / 10).toFixed(1) : String(Math.ceil(blocks / size))) + unit;
      }
      return String(blocks);
    };
    const rows: string[] = [];
    const problems: TerminalLine[] = [];
    // A file takes whole blocks of 4 KiB, unless its real size is asked for.
    const space = (item: FileSystemItem) => (exact ? item.size : item.type === "directory" ? 4096 : item.type === "link" ? 0 : Math.ceil(item.size / 4096) * 4096);
    const counted = new Set<number>();
    const measure = (path: string, item: FileSystemItem, level: number): number => {
      let total = space(item);
      if (item.type === "directory" && !session.can(path, "r")) problems.push(err(`du: cannot read directory '${path}': Permission denied`));
      for (const child of item.type === "directory" ? session.getDirectory(path) : []) {
        if (skipped.some((p) => p.test(child.name))) continue;
        // A file with several names takes its space once.
        if (child.inode !== undefined && counted.has(child.inode)) continue;
        if (child.inode !== undefined) counted.add(child.inode);
        total += measure(joinPath(path, child.name), child, level + 1);
      }
      if ((item.type === "directory" || f.has("a", "all") || level === 0) && level <= limit) rows.push(`${show(total)}\t${path}`);
      return total;
    };
    let sum = 0;
    for (const start of f.operands.length > 0 ? f.operands : ["."]) {
      const item = start.endsWith("/") || f.has("L", "dereference") ? session.getFile(start) : session.getEntry(start);
      if (item) sum += measure(start, item, 0);
      else problems.push(err(`du: cannot access '${start}': ${session.whyMissing(start)}`));
    }
    if (f.has("c", "total")) rows.push(`${show(sum)}\ttotal`);
    return [...problems, ...lines(rows)];
  },
};
