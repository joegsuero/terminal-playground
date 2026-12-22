/** find: tests joined with -and, -or and !, then what to do with each match. */
import { Command, TerminalLine } from "@/types/types";
import { globRegex } from "@/lib/glob";
import { modeToNumber } from "@/lib/mode";
import type { ProcessIO, Running } from "@/lib/process";
import { posixRegex } from "@/lib/regex";
import type { ShellSession } from "@/lib/ShellSession";
import type { FileSystemItem } from "@/lib/vfs";
import { baseName, err, joinPath, lines, text } from "./util";

interface Found {
  /** As printed: it starts with the path the user gave. */
  path: string;
  item: FileSystemItem;
  depth: number;
}
type Test = (f: Found) => Running<boolean>;

class FindError extends Error {}

/** "+5", "-5" and "5": more than, less than, exactly. */
const amount = (value: string, name: string): ((n: number) => boolean) => {
  const m = value?.match(/^([-+]?)(\d+)$/);
  if (!m) throw new FindError(value === undefined ? `missing argument to \`${name}'` : `invalid argument \`${value}' to \`${name}'`);
  const n = Number(m[2]);
  return (x) => (m[1] === "+" ? x > n : m[1] === "-" ? x < n : x === n);
};

const UNITS: Record<string, number> = { c: 1, w: 2, b: 512, k: 1024, M: 1024 ** 2, G: 1024 ** 3 };

const run = function* (args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
  let i = 0;
  while (/^-[HLP]$/.test(args[i] ?? "")) i++;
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
  const say = (content: string) => io.write(text(content));
  const now = Date.now();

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
        if (args[i++] !== ")") throw new FindError("invalid expression; expected to find a ')' but didn't see one");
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
      case "-wholename": {
        const regex = globRegex(value(), name === "-ipath" ? "i" : "");
        return yes((f) => regex.test(f.path));
      }
      case "-regex": {
        const regex = new RegExp(`^(?:${posixRegex(value()).source})$`);
        return yes((f) => regex.test(f.path));
      }
      case "-type": {
        const kinds = value().split(",");
        const bad = kinds.find((k) => !/^[fdlbcps]$/.test(k));
        if (bad !== undefined) throw new FindError(`Unknown argument to -type: ${bad}`);
        return yes((f) => kinds.includes(f.item.type === "directory" ? "d" : "f"));
      }
      case "-empty":
        return yes((f) => (f.item.type === "directory" ? session.getDirectory(f.path).length === 0 : f.item.size === 0));
      case "-size": {
        const m = value().match(/^([-+]?\d+)([cwbkMG]?)$/);
        if (!m) throw new FindError(`Invalid argument \`${args[i - 1]}' to -size`);
        const matches = amount(m[1], "-size");
        // Sizes round up to whole units, as in find.
        return yes((f) => matches(Math.ceil(f.item.size / UNITS[m[2] || "b"])));
      }
      case "-mtime":
      case "-mmin": {
        const matches = amount(value(), name);
        const unit = name === "-mtime" ? 86_400_000 : 60_000;
        return yes((f) => matches(Math.floor((now - f.item.modified.getTime()) / unit)));
      }
      case "-newer": {
        const other = value();
        const time = session.getFile(other)?.modified.getTime();
        if (time === undefined) throw new FindError(`'${other}': No such file or directory`);
        return yes((f) => f.item.modified.getTime() > time);
      }
      case "-user": {
        const who = value();
        return yes((f) => f.item.owner === who);
      }
      case "-group": {
        const who = value();
        return yes((f) => f.item.group === who);
      }
      case "-perm": {
        const m = value().match(/^([-/]?)([0-7]{1,4})$/);
        if (!m) throw new FindError(`invalid mode '${args[i - 1]}'`);
        const mode = parseInt(m[2], 8);
        return yes((f) => {
          const has = modeToNumber(f.item.permissions);
          return m[1] === "-" ? (has & mode) === mode : m[1] === "/" ? mode === 0 || (has & mode) !== 0 : has === mode;
        });
      }
      case "-maxdepth":
        maxDepth = Number(value());
        return yes(() => true);
      case "-mindepth":
        minDepth = Number(value());
        return yes(() => true);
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
      case "-ls":
        acts = true;
        return yes((f) => (say(`${f.item.permissions} ${f.item.owner} ${f.item.group} ${String(f.item.size).padStart(8)} ${f.path}\n`), true));
      case "-delete":
        acts = true;
        depthFirst = true;
        return yes((f) => {
          if (f.path === ".") return true;
          if (f.item.type === "directory" && session.getDirectory(f.path).length > 0) {
            io.write([err(`find: cannot delete '${f.path}': Directory not empty`)]);
            failed = true;
            return false;
          }
          if (session.removeItem(f.path, true)) return true;
          io.write([err(`find: cannot delete '${f.path}': ${session.problem}`)]);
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
          return (yield* execute(command)) === 0;
        };
      }
      default:
        if (name === ")" || !name) throw new FindError("invalid expression");
        throw new FindError(name.startsWith("-") ? `unknown predicate \`${name}'` : `paths must precede expression: \`${name}'`);
    }
  };

  const execute = function* (argv: string[]): Running {
    if (!session.isProgram(argv[0])) {
      io.write([err(`find: '${argv[0]}': No such file or directory`)]);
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

  const visit = function* (f: Found): Running<void> {
    const check = function* (): Running<void> {
      if (f.depth >= minDepth && (yield* test(f)) && !acts) say(f.path + "\n");
    };
    if (!depthFirst) yield* check();
    if (f.item.type === "directory" && f.depth < maxDepth && !pruned.has(f.path)) {
      if (!session.can(f.path, "r")) {
        io.write([err(`find: '${f.path}': Permission denied`)]);
        failed = true;
      }
      const inside = [...session.getDirectory(f.path)].sort((a, b) => a.name.localeCompare(b.name));
      for (const item of inside) yield* visit({ path: joinPath(f.path, item.name), item, depth: f.depth + 1 });
    }
    if (depthFirst) yield* check();
  };
  for (const start of starts) {
    const item = session.getFile(start);
    if (item) yield* visit({ path: start, item, depth: 0 });
    else {
      io.write([err(`find: '${start}': ${session.whyMissing(start)}`)]);
      failed = true;
    }
  }
  for (const { argv, paths } of batches) if (paths.length > 0 && (yield* execute([...argv, ...paths])) !== 0) failed = true;
  return Number(failed);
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
    const flags = args.filter((a) => /^-/.test(a)).join("");
    const depth = args.findIndex((a) => a === "-d" || a === "--max-depth");
    const limit = Number(args.find((a) => /^(-d|--max-depth=)\d+$/.test(a))?.replace(/^\D+/, "") ?? (depth >= 0 ? args[depth + 1] : flags.includes("s") ? 0 : Infinity));
    const starts = args.filter((a, k) => !a.startsWith("-") && !(depth >= 0 && k === depth + 1));
    const show = (blocks: number) => {
      if (flags.includes("b")) return String(blocks);
      if (!flags.includes("h")) return String(blocks / 1024);
      for (const [unit, size] of [["G", 1024 ** 3], ["M", 1024 ** 2], ["K", 1024]] as const) {
        if (blocks >= size) return (blocks / size < 10 ? (Math.ceil((blocks / size) * 10) / 10).toFixed(1) : String(Math.ceil(blocks / size))) + unit;
      }
      return String(blocks);
    };
    const rows: string[] = [];
    const problems: TerminalLine[] = [];
    // A file takes whole blocks of 4 KiB, unless -b asks for its real size.
    const space = (item: FileSystemItem) => (flags.includes("b") ? item.size : item.type === "directory" ? 4096 : Math.ceil(item.size / 4096) * 4096);
    const measure = (path: string, item: FileSystemItem, level: number): number => {
      let total = space(item);
      if (item.type === "directory" && !session.can(path, "r")) problems.push(err(`du: cannot read directory '${path}': Permission denied`));
      for (const child of session.getDirectory(path)) {
        if (item.type === "directory") total += measure(joinPath(path, child.name), child, level + 1);
      }
      if ((item.type === "directory" || flags.includes("a") || level === 0) && level <= limit) rows.push(`${show(total)}\t${path}`);
      return total;
    };
    let sum = 0;
    for (const start of starts.length > 0 ? starts : ["."]) {
      const item = session.getFile(start);
      if (item) sum += measure(start, item, 0);
      else problems.push(err(`du: cannot access '${start}': ${session.whyMissing(start)}`));
    }
    if (flags.replace("--max-depth", "").includes("c")) rows.push(`${show(sum)}\ttotal`);
    return [...problems, ...lines(rows)];
  },
};
