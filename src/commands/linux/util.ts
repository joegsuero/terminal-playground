/** Small helpers shared by the Linux command modules. */
import type { ProcessIO, Running } from "@/lib/process";
import type { Command, TerminalLine, TerminalSegment } from "@/types/types";
import type { FileSystemItem } from "@/lib/vfs";
import { rawText } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Host, ParsedUrl, WebResult } from "@/lib/web";
import { generateId } from "@/lib/terminalUtils";

const line = (type: TerminalLine["type"], content: string): TerminalLine => ({
  id: generateId(),
  type,
  content,
  timestamp: new Date(),
});

/** A line of standard output. `segments` is how it looks on screen; pipes get `content`. */
export const out = (content: string, segments?: TerminalSegment[]): TerminalLine => ({
  ...line("output", content),
  ...(segments ? { segments } : {}),
});

/** A line of standard error. */
export const err = (content: string): TerminalLine => line("error", content);

/** Printed to stderr without being a failure: progress, warnings. */
export const info = (content: string): TerminalLine => ({ ...line("error", content), info: true });

/** An aside from the simulator, dimmed so it is not mistaken for program output. */
export const note = (text: string): TerminalLine => out(text, [{ text, color: "note" }]);

export interface ParsedFlags {
  has: (...names: string[]) => boolean;
  /** The last value given for any of the names. */
  get: (...names: string[]) => string | undefined;
  /** Every value given for any of the names. */
  all: (...names: string[]) => string[];
  operands: string[];
  /** The flags in the order they were given, for commands where it matters. */
  given: [name: string, value: string | true][];
  /** The first flag that is neither in `bool` nor in `value`, if any. */
  unknown?: string;
  /** The first flag that wants a value and did not get one, if any. */
  lacks?: string;
}

export interface FlagSpec {
  /** Short letters without a value, e.g. "lah". Leave out to accept any letter. */
  bool?: string;
  /** Short letters that take a value, e.g. "n" for `-n 5` and `-n5`. */
  value?: string;
  /** Long flags without a value, e.g. ["recursive"]. */
  long?: string[];
  /** Long flags that take a value: `--name=x` or `--name x`. */
  longValue?: string[];
}

/** getopt-style parsing: `-la`, `-n 5`, `-n5`, `--long`, `--long=value`, `--lon`, `--`. */
export const parseFlags = (args: string[], spec: FlagSpec = {}): ParsedFlags => {
  const seen: [string, string | true][] = [];
  const operands: string[] = [];
  let unknown: string | undefined;
  let lacks: string | undefined;
  const known = [...(spec.long ?? []), ...(spec.longValue ?? [])];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const next = () => {
      if (i + 1 >= args.length) lacks ??= a.startsWith("--") ? a : a[a.length - 1];
      return args[++i] ?? "";
    };
    if (a === "--") {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const [typed, value] = a.slice(2).split(/=(.*)/s);
      // A long flag may be cut short, as long as only one starts like that.
      const like = known.includes(typed) ? [typed] : known.filter((n) => n.startsWith(typed));
      const name = like.length === 1 ? like[0] : typed;
      if (spec.longValue?.includes(name)) seen.push([name, value ?? next()]);
      else {
        if (spec.long && !spec.long.includes(name)) unknown ??= a;
        seen.push([name, value ?? true]);
      }
    } else if (a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j];
        if (spec.value?.includes(c)) {
          seen.push([c, a.slice(j + 1) || next()]);
          break;
        }
        if (spec.bool !== undefined && !spec.bool.includes(c)) unknown ??= c;
        seen.push([c, true]);
      }
    } else {
      operands.push(a);
    }
  }
  const values = (names: string[]) => seen.filter(([n, v]) => names.includes(n) && v !== true).map(([, v]) => v as string);
  return {
    has: (...names) => seen.some(([n]) => names.includes(n)),
    get: (...names) => values(names).pop(),
    all: (...names) => values(names),
    operands,
    given: seen,
    unknown,
    lacks,
  };
};

/** What coreutils print for a flag they do not know. */
export const badFlag = (cmd: string, flag: string): TerminalLine =>
  err(
    `${cmd}: ${flag.startsWith("--") ? `unrecognized option '${flag}'` : `invalid option -- '${flag}'`}\nTry '${cmd} --help' for more information.`
  );

/** What is wrong with the flags, in the words of coreutils, or null. */
export const flagProblem = (cmd: string, f: ParsedFlags): TerminalLine | null =>
  f.unknown
    ? badFlag(cmd, f.unknown)
    : f.lacks
      ? err(`${cmd}: option ${f.lacks.startsWith("--") ? `'${f.lacks}' requires an argument` : `requires an argument -- '${f.lacks}'`}\nTry '${cmd} --help' for more information.`)
      : null;
export const missing = (cmd: string, what: string): TerminalLine => err(`${cmd}: missing ${what}\nTry '${cmd} --help' for more information.`);

/** Whether the answer to a question starts with a y. */
export const yes = (reply: string | null | undefined) => /^\s*[yY]/.test(reply ?? "");

/** Ask for a line, at the keyboard or from a pipe. null when there is none. */
export function* ask(io: ProcessIO, prompt: string, secret = false): Running<string | null> {
  if (!io.in) return (yield { ask: { prompt, secret } }) ?? null;
  io.write([rawText(prompt, "error")]);
  return io.in.line();
}

/** The part of the session most commands use. */
export interface CommandFs {
  currentPath: string;
  envVars: Record<string, string>;
  resolvePath(path: string): string;
  isDirectory(path: string): boolean;
  pathExists(path: string): boolean;
  /** What a path leads to. */
  getFile(path: string): FileSystemItem | null;
  /** The entry with this name: a link is not followed. */
  getEntry(path: string): FileSystemItem | null;
  /** Where a path leads through every link, or null when they go in circles. */
  realPath(path: string): string | null;
  createLink(target: string, path: string): boolean;
  getDirectory(path: string): FileSystemItem[];
  createDirectory(path: string, parents?: boolean): boolean;
  createFile(path: string, content?: string): boolean;
  removeItem(path: string, recursive?: boolean): boolean;
  setPermissions(path: string, permissions: string): boolean;
  /** Why getFile found nothing. */
  whyMissing(path: string): string;
  can(path: string, what: "r" | "w" | "x"): boolean;
  /** Why the last change to a file was refused. */
  problem: string;
  /** The content of a file, or why it cannot be read. */
  readForRedirect(path: string, bytes?: number): { content: string } | { error: string };
  /** Get a file ready to be written: null, or why it cannot be. */
  openForWrite(path: string, append: boolean): string | null;
  /** A host that only this computer knows, or null. */
  lookup(host: string): Host | null;
  /** Whether there is no way out to the internet. */
  readonly offline: boolean;
  /** Ask a web server for something. */
  request(url: ParsedUrl, method?: string, data?: string): WebResult;
  /** Width of the pane, when there is one. */
  columns?: number;
  /** Exit status, when it is not simply 1 after an error and 0 otherwise. */
  status?: number;
}

export const joinPath = (dir: string, name: string) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);
export const baseName = (path: string) => path.replace(/\/+$/, "").split("/").pop() || "/";

/** Text with its line breaks as they are: nothing is added at the end. */
export const text = (content: string): TerminalLine[] => (content === "" ? [] : [rawText(content)]);

/** Whole lines, each ended with a line break. */
export const lines = (list: string[]): TerminalLine[] => (list.length === 0 ? [] : [out(list.join("\n"))]);

/** The lines of a text. The last one may or may not end in a line break. */
export const linesOf = (content: string): string[] => (content === "" ? [] : content.replace(/\n$/, "").split("\n"));

export interface Source {
  /** As the user wrote it; "-" for standard input. */
  name: string;
  content: string;
}

/**
 * Read the files a filter was given, or standard input when there are none.
 * `complain` words the message for a file that cannot be read. `inOrder` prints
 * something about each, with the problems where they came up.
 */
export const readSources = (
  fs: CommandFs,
  files: string[],
  stdin: string | undefined,
  complain: (name: string, reason: string) => string,
  /** How many bytes will be used, when that is known. Some devices never end. */
  bytes?: number
): { sources: Source[]; problems: TerminalLine[]; inOrder: (print: (s: Source, i: number) => TerminalLine[]) => TerminalLine[] } => {
  const sources: Source[] = [];
  const problems: TerminalLine[] = [];
  const all: (Source | TerminalLine)[] = [];
  for (const name of files.length > 0 ? files : ["-"]) {
    if (name === "-" || name === "/dev/stdin") {
      sources.push({ name: "-", content: stdin ?? "" });
      all.push(sources[sources.length - 1]);
      continue;
    }
    const file = fs.readForRedirect(name, bytes);
    if ("error" in file) problems.push(err(complain(name, file.error)));
    else sources.push({ name, content: file.content });
    all.push("error" in file ? problems[problems.length - 1] : sources[sources.length - 1]);
  }
  let n = 0;
  return { sources, problems, inOrder: (print) => all.flatMap((x) => ("type" in x ? [x] : print(x, n++))) };
};

/** "cmd: name: reason", what most programs say about a file they cannot read. */
export const named = (cmd: string) => (name: string, reason: string) => `${cmd}: ${name}: ${reason}`;

type Body = (f: ParsedFlags, fs: ShellSession, stdin: string | undefined) => TerminalLine[];
interface Extra {
  /** Exit status after a flag it does not know. */
  badStatus?: number;
  /** Operands that are not files: with only these it reads the keyboard. false: it never does. */
  before?: number | false;
}

/** A command that reads files or its input and prints: the flags are checked before `body` runs. */
export const filter = (name: string, description: string, spec: FlagSpec, body: Body, { badStatus = 1, before = 0 }: Extra = {}): Command => ({
  name,
  description,
  ...(before !== false && { readsKeyboard: (args: string[]) => parseFlags(args, spec).operands.slice(before).every((f) => f === "-") }),
  execute: (args, session: ShellSession, _history, stdin) => {
    const f = parseFlags(args, { bool: "", long: [], ...spec });
    const problem = flagProblem(name, f);
    if (!problem) return body(f, session, stdin);
    session.status = badStatus;
    return [problem];
  },
});

/** Write a file, or say why not. */
export const save = (fs: CommandFs, path: string, content: string): string | null => {
  const problem = fs.openForWrite(path, false);
  if (problem) return problem;
  return fs.createFile(path, content) ? null : fs.problem;
};

/** Set the date of a file. */
export const setTime = (fs: ShellSession, path: string, when: Date): void => {
  const abs = fs.resolvePath(path);
  const item = fs.vfs.getItem(abs);
  if (item && abs !== "/") fs.vfs.put(abs, { ...item, modified: when });
};

/** Ask before going on, on the screen or, in a pipe, with the next line of the input (`yes | rm -i *`). */
export function* confirm(prompt: string, fs: ShellSession, io: ProcessIO): Running<boolean> {
  let reply: string | null = null;
  if (io.in) {
    io.write([{ ...info(prompt), partial: true }]);
    reply = io.in.line();
  } else if (fs.interactive) reply = yield { ask: { prompt } };
  return /^\s*[yY]/.test(reply ?? "");
}
