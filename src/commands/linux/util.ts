/** Small helpers shared by the Linux command modules. */
import type { TerminalLine, TerminalSegment } from "@/types/types";
import type { FileSystemItem } from "@/lib/vfs";
import { rawText } from "@/lib/process";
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
  /** The first flag that is neither in `bool` nor in `value`, if any. */
  unknown?: string;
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

/** getopt-style parsing: `-la`, `-n 5`, `-n5`, `--long`, `--long=value`, `--`. */
export const parseFlags = (args: string[], spec: FlagSpec = {}): ParsedFlags => {
  const seen: [string, string | true][] = [];
  const operands: string[] = [];
  let unknown: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const [name, value] = a.slice(2).split(/=(.*)/s);
      if (spec.longValue?.includes(name)) seen.push([name, value ?? args[++i] ?? ""]);
      else {
        if (spec.long && !spec.long.includes(name)) unknown ??= a;
        seen.push([name, value ?? true]);
      }
    } else if (a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j];
        if (spec.value?.includes(c)) {
          seen.push([c, a.slice(j + 1) || (args[++i] ?? "")]);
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
    unknown,
  };
};

/** What coreutils print for a flag they do not know. */
export const badFlag = (cmd: string, flag: string): TerminalLine =>
  err(
    `${cmd}: ${flag.startsWith("--") ? `unrecognized option '${flag}'` : `invalid option -- '${flag}'`}\nTry '${cmd} --help' for more information.`
  );

/** The part of the session most commands use. */
export interface CommandFs {
  currentPath: string;
  envVars: Record<string, string>;
  resolvePath(path: string): string;
  isDirectory(path: string): boolean;
  pathExists(path: string): boolean;
  getFile(path: string): FileSystemItem | null;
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
  readForRedirect(path: string): { content: string } | { error: string };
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
 * `complain` words the message for a file that cannot be read.
 */
export const readSources = (
  fs: CommandFs,
  files: string[],
  stdin: string | undefined,
  complain: (name: string, reason: string) => string
): { sources: Source[]; problems: TerminalLine[] } => {
  const sources: Source[] = [];
  const problems: TerminalLine[] = [];
  for (const name of files.length > 0 ? files : ["-"]) {
    if (name === "-" || name === "/dev/stdin") {
      sources.push({ name: "-", content: stdin ?? "" });
      continue;
    }
    const file = fs.readForRedirect(name);
    if ("error" in file) problems.push(err(complain(name, file.error)));
    else sources.push({ name, content: file.content });
  }
  return { sources, problems };
};
