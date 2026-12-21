import { Command, CommandStream, TerminalLine } from "@/types/types";
import type { FileSystemItem } from "@/lib/vfs";

/** The part of the session facade tail uses. */
interface TailFs {
  getFile(path: string): FileSystemItem | null;
  resolvePath(path: string): string;
}

/**
 * tail, with -f / -F to keep following. Following runs live (`follow`): the
 * file is checked every POLL_MS and whatever was added is printed, so
 * `echo more >> log.txt` in another pane shows up here at once. Ctrl+C stops.
 */

const line = (type: TerminalLine["type"], content: string): TerminalLine => ({
  id: Date.now().toString() + Math.random().toString(36).slice(2),
  type,
  content,
  timestamp: new Date(),
});

/** How often a followed file is checked. Real tail is woken by the kernel; this is close enough. */
const POLL_MS = 250;

interface TailOptions {
  count: number;
  /** -f: follow the open file. -F: follow the name, waiting for it to (re)appear. */
  follow: "none" | "descriptor" | "name";
  files: string[];
}

const parse = (args: string[]): TailOptions => {
  const files: string[] = [];
  let count = 10;
  let follow: TailOptions["follow"] = "none";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-n" && args[i + 1] !== undefined) {
      count = parseInt(args[++i].replace(/^\+/, ""), 10);
    } else if (/^-n\d+$/.test(a)) {
      count = parseInt(a.slice(2), 10);
    } else if (/^-\d+$/.test(a)) {
      count = parseInt(a.slice(1), 10);
    } else if (a === "-f" || a === "--follow" || a === "--follow=descriptor") {
      if (follow === "none") follow = "descriptor";
    } else if (a === "-F" || a === "--follow=name") {
      follow = "name";
    } else if (a === "-s" && args[i + 1] !== undefined) {
      i++; // sleep interval: accepted, the playground polls at its own pace
    } else if (a === "--retry" || a === "-q" || a === "--quiet") {
      /* accepted */
    } else {
      files.push(a);
    }
  }
  if (Number.isNaN(count)) count = 10;
  return { count, follow, files };
};

const lastLines = (content: string, n: number) => (n <= 0 ? "" : content.split("\n").slice(-n).join("\n"));

/** The initial output, as plain `tail` prints it. */
const initial = (o: TailOptions, fs: TailFs): TerminalLine[] => {
  const results: TerminalLine[] = [];
  const showHeader = o.files.length > 1;
  o.files.forEach((filename) => {
    const file = fs.getFile(filename);
    if (!file) {
      results.push(line("error", `tail: cannot open '${filename}' for reading: No such file or directory`));
      return;
    }
    if (file.type === "directory") {
      results.push(line("error", `tail: error reading '${filename}': Is a directory`));
      return;
    }
    const body = lastLines(file.content || "", o.count);
    const head = results.some((r) => r.type === "output") ? "\n" : "";
    results.push(line("output", showHeader ? `${head}==> ${filename} <==\n${body}` : body));
  });
  return results;
};

export const tail: Command = {
  name: "tail",
  description: "Display last lines of file (-f to follow)",

  execute: (args, fs, _history, stdin) => {
    const o = parse(args);
    if (o.files.length === 0) {
      if (stdin === undefined) return [line("error", "tail: missing file operand")];
      return [line("output", lastLines(stdin, o.count))];
    }
    return initial(o, fs);
  },

  follow: (args, session) => {
    const fs = session as TailFs;
    const o = parse(args);
    if (o.follow === "none" || o.files.length === 0) return null;

    const lines = initial(o, fs);
    const watched = o.files
      .map((name) => {
        const file = fs.getFile(name);
        const ok = file && file.type !== "directory";
        return { name, path: fs.resolvePath(name), content: ok ? file.content || "" : null, gone: false };
      })
      // -f follows what it could open; -F also waits for missing names.
      .filter((w) => w.content !== null || o.follow === "name");

    if (watched.length === 0) {
      return { lines: [...lines, line("error", "tail: no files remaining")], stream: null };
    }

    const multi = o.files.length > 1;
    let lastShown = watched.filter((w) => w.content !== null).pop()?.name ?? null;

    const stream: CommandStream = {
      delay: POLL_MS,
      tick: () => {
        const out: TerminalLine[] = [];
        const print = (w: (typeof watched)[number], text: string) => {
          if (!text) return;
          if (multi && lastShown !== w.name) out.push(line("output", `\n==> ${w.name} <==`));
          lastShown = w.name;
          out.push(line("output", text));
        };

        for (const w of watched) {
          if (w.gone) continue;
          const file = fs.getFile(w.path);
          const now: string | null = file && file.type !== "directory" ? file.content || "" : null;

          if (now === null) {
            if (w.content === null) continue;
            if (o.follow === "name") {
              out.push(line("error", `tail: '${w.name}' has become inaccessible: No such file or directory`));
              w.content = null;
            } else {
              // -f keeps reading the deleted file, which will never grow again.
              w.gone = true;
            }
            continue;
          }

          if (w.content === null) {
            out.push(line("error", `tail: '${w.name}' has appeared;  following new file`));
            w.content = "";
            print(w, now);
          } else if (now === w.content) {
            continue;
          } else if (now.startsWith(w.content)) {
            // The VFS keeps no trailing newline, so an appended line starts with one.
            const added = now.slice(w.content.length);
            print(w, w.content === "" ? added : added.replace(/^\n/, ""));
          } else {
            out.push(line("error", `tail: ${w.name}: file truncated`));
            print(w, now);
          }
          w.content = now;
        }
        return { lines: out, next: POLL_MS };
      },
      interrupt: () => [],
    };
    return { lines, stream };
  },
};
