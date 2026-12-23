import { Command, CommandStream, TerminalLine } from "@/types/types";
import { cannotOpen, countFlag, titled } from "./text";
import { fromBytes, toBytes } from "@/lib/bytes";
import { parseSize } from "./pieces";
import { badFlag, CommandFs, err, parseFlags, readSources, text } from "./util";

/**
 * tail, with -f / -F to keep following. Following runs live (`follow`): the
 * file is checked every POLL_MS and whatever was added is printed, so
 * `echo more >> log.txt` in another pane shows up here at once. Ctrl+C stops.
 */

/** How often a followed file is checked. Real tail is woken by the kernel; this is close enough. */
const POLL_MS = 250;

interface TailOptions {
  /** Prints the part of a text the options ask for. */
  cut: (content: string) => string;
  /** -f: follow the open file. -F: follow the name, waiting for it to (re)appear. */
  follow: "none" | "descriptor" | "name";
  files: string[];
  titles: boolean;
  problem?: TerminalLine;
}

const parse = (args: string[]): TailOptions => {
  // tail +5 is an old way to write tail -n +5.
  const modern = countFlag(args).map((a, i) => (i === 0 && /^\+\d+$/.test(a) ? `-n${a}` : a));
  const f = parseFlags(modern, { bool: "fFqv", value: "ncs", long: ["follow", "retry", "quiet", "verbose"], longValue: ["lines", "bytes", "sleep-interval", "pid"] });
  const bytes = f.get("c", "bytes");
  const wanted = bytes ?? f.get("n", "lines") ?? "10";
  const size = parseSize(wanted.replace(/^[-+]/, ""));
  const n = size ?? 0;
  const cut = (content: string) => {
    // +5: from the fifth on. 5: the last five.
    if (bytes) {
      const all = toBytes(content);
      return fromBytes(wanted.startsWith("+") ? all.slice(Math.max(0, n - 1)) : all.slice(Math.max(0, all.length - n)));
    }
    const rows = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    return (wanted.startsWith("+") ? rows.slice(Math.max(0, n - 1)) : n === 0 ? [] : rows.slice(-n)).join("");
  };
  const byName = f.has("F") || args.includes("--follow=name");
  return {
    cut,
    follow: byName ? "name" : f.has("f", "follow") ? "descriptor" : "none",
    files: f.operands,
    titles: !f.has("q", "quiet") && (f.operands.length > 1 || f.has("v", "verbose")),
    problem: f.unknown
      ? badFlag("tail", f.unknown)
      : size !== null
        ? undefined
        : err(`tail: invalid number of ${bytes ? "bytes" : "lines"}: ‘${wanted}’`),
  };
};

/** The initial output, as plain `tail` prints it. */
const initial = (o: TailOptions, fs: CommandFs, stdin?: string): TerminalLine[] => {
  const { sources, problems } = readSources(fs, o.files, stdin, cannotOpen("tail"));
  return [...problems, ...titled(sources.map((s) => ({ name: s.name, content: o.cut(s.content) })), o.titles)];
};

export const tail: Command = {
  name: "tail",
  description: "Print the last lines of a file (-f to follow it)",
  readsKeyboard: (args) => parse(args).files.length === 0,

  execute: (args, fs: CommandFs, _history, stdin) => {
    const o = parse(args);
    return o.problem ? [o.problem] : initial(o, fs, stdin);
  },

  follow: (args, fs: CommandFs) => {
    const o = parse(args);
    if (o.problem || o.follow === "none" || o.files.length === 0) return null;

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
      return { lines: [...lines, err("tail: no files remaining")], stream: null };
    }

    let lastShown = watched.filter((w) => w.content !== null).pop()?.name ?? null;

    const stream: CommandStream = {
      delay: POLL_MS,
      tick: () => {
        const out: TerminalLine[] = [];
        const print = (w: (typeof watched)[number], added: string) => {
          if (!added) return;
          if (o.titles && lastShown !== w.name) out.push(...text(`\n==> ${w.name} <==\n`));
          lastShown = w.name;
          out.push(...text(added));
        };

        for (const w of watched) {
          if (w.gone) continue;
          const file = fs.getFile(w.path);
          const now: string | null = file && file.type !== "directory" ? file.content || "" : null;

          if (now === null) {
            if (w.content === null) continue;
            if (o.follow === "name") {
              out.push(err(`tail: '${w.name}' has become inaccessible: No such file or directory`));
              w.content = null;
            } else {
              // -f keeps reading the deleted file, which will never grow again.
              w.gone = true;
            }
            continue;
          }

          if (w.content === null) {
            out.push(err(`tail: '${w.name}' has appeared;  following new file`));
            w.content = "";
            print(w, now);
          } else if (now === w.content) {
            continue;
          } else if (now.startsWith(w.content)) {
            print(w, now.slice(w.content.length));
          } else {
            out.push(err(`tail: ${w.name}: file truncated`));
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
