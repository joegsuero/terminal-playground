import { Command, TerminalLine, TerminalSegment } from "@/types/types";
import { FileSystemItem } from "@/lib/vfs";
import { formatDateForLs } from "@/lib/terminalUtils";
import { archiveKind } from "@/lib/archive";
import { findUser, listGroups } from "@/lib/access";
import { globRegex } from "@/lib/glob";
import { rawText } from "@/lib/process";
import { byName } from "@/lib/collate";
import { deviceNumbers } from "@/lib/devices";
import type { ShellSession } from "@/lib/ShellSession";
import { strftime } from "@/lib/strftime";
import { err, flagProblem, joinPath, out, parseFlags } from "./util";

const humanSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes}`;
  const units = ["K", "M", "G", "T"];
  let size = bytes / 1024;
  let i = 0;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i++;
  }
  // Like ls: one decimal under 10, none above, always rounded up.
  return size < 10 ? `${(Math.ceil(size * 10) / 10).toFixed(1)}${units[i]}` : `${Math.ceil(size)}${units[i]}`;
};

const colorOf = (item: FileSystemItem): TerminalSegment["color"] => {
  if (item.type === "link") return "link";
  if (item.type === "directory") return "dir";
  if (item.device) return "device";
  if (item.content && archiveKind(item.content)) return "compressed";
  if (item.permissions.includes("x")) return "exec";
  return "default";
};

/** 1K blocks an entry takes on disk: files are stored in 4K blocks. */
const blocks = (item: FileSystemItem) => (item.type === "directory" ? 4 : item.type === "link" ? 0 : Math.ceil(item.size / 4096) * 4);

/** An entry with where it is, to follow it if it is a link. */
interface Entry extends FileSystemItem {
  path: string;
}

const mark = (item: FileSystemItem) => (item.type === "directory" ? "/" : item.type === "link" ? "@" : item.permissions.includes("x") ? "*" : "");

/** How many rows it takes to fit the names in columns, filled top to bottom. */
const rowsNeeded = (names: string[], columns: number): number => {
  for (let rows = 1; rows < names.length; rows++) {
    let width = -2;
    for (let i = 0; i < names.length; i += rows) width += Math.max(...names.slice(i, i + rows).map((n) => n.length)) + 2;
    if (width <= columns) return rows;
  }
  return names.length;
};

/** The same for names that go from side to side. */
const rowsAcross = (names: string[], columns: number): number => {
  for (let across = names.length; across > 1; across--) {
    let width = -2;
    for (let c = 0; c < across; c++) width += Math.max(...names.filter((_, i) => i % across === c).map((n) => n.length)) + 2;
    if (width <= columns) return Math.ceil(names.length / across);
  }
  return names.length;
};

const SORTS = ["none", "size", "time", "version", "extension"];
const STYLES: Record<string, (d: Date) => string> = {
  "full-iso": (d) => strftime("%F %T.%N %z", d), "long-iso": (d) => strftime("%F %R", d), iso: (d) => (Date.now() - d.getTime() > 182 * 86_400_000 ? strftime("%F ", d) : strftime("%m-%d %R", d)),
};
const ending = (name: string) => name.match(/.(\.[^.]*)$/)?.[1] ?? "";
const ownerOf = (session: ShellSession, item: FileSystemItem) => ({ uid: findUser(session.vfs, item.owner)?.uid ?? 0, gid: listGroups(session.vfs).find((g) => g.name === item.group)?.gid ?? 0 });

export const ls: Command = {
  name: "ls",
  description: "List directory contents",
  execute: (args, fs: ShellSession) => {
    const o = parseFlags(args, {
      bool: "1AadFhiklnRrSstUmQpCxgoGNBXvcuTfHL",
      value: "wI",
      long: ["all", "almost-all", "directory", "human-readable", "recursive", "reverse", "color", "classify", "group-directories-first", "full-time", "size", "inode", "numeric-uid-gid", "no-group", "quote-name", "literal", "ignore-backups", "zero", "si", "kibibytes", "dereference", "dereference-command-line", "file-type"],
      longValue: ["sort", "time-style", "time", "ignore", "hide", "width", "format", "indicator-style"],
    });
    const problem = flagProblem("ls", o);
    const order = o.get("sort");
    const bad = !problem && order !== undefined && !SORTS.includes(order);
    if (problem || bad) {
      fs.status = 2;
      return [problem ?? err(`ls: invalid argument ‘${order}’ for ‘--sort’\nValid arguments are:\n${SORTS.map((s) => `  - ‘${s}’`).join("\n")}\nTry 'ls --help' for more information.`)];
    }

    // The last of these decides between a long list, columns and one per line.
    const shape = o.given.filter(([n]) => /^[lgonCx1m]$|^full-time$|^format$/.test(n)).map(([n, v]) => (n === "format" ? { long: "l", verbose: "l", "single-column": "1", commas: "m", across: "x", horizontal: "x", vertical: "C" }[v as string] ?? "C" : n)).filter((n, i, all) => !(n === "1" && all.some((other) => /^[lgon]$|full/.test(other)))).pop();
    const long = shape !== undefined && /^[lgon]$|^full-time$/.test(shape);
    const all = o.has("a", "all");
    const hidden = all || o.has("A", "almost-all");
    const human = o.has("h", "human-readable");
    const recursive = o.has("R", "recursive");
    const itself = o.has("d", "directory");
    const classify = o.has("F", "classify") || o.get("indicator-style") === "classify";
    const slashes = classify || o.has("p") || o.get("indicator-style") === "slash";
    const style = o.has("full-time") ? "full-iso" : o.get("time-style");
    const dateOf = (d: Date) => (style?.startsWith("+") ? strftime(style.slice(1).split("\n")[0], d) : style && Object.hasOwn(STYLES, style) ? STYLES[style](d) : formatDateForLs(d));
    const quoted = (name: string) => (o.has("Q", "quote-name") ? `"${name.replace(/["\\]/g, "\\$&")}"` : name);
    const skipped = [...o.all("I", "ignore"), ...(o.has("B", "ignore-backups") ? ["*~"] : []), ...(hidden ? [] : o.all("hide"))].map((g) => globRegex(g));

    const follow = o.has("L", "dereference");
    const first = (it: Entry) => (fs.isDirectory(it.path) ? 0 : 1);

    const byAlphabet = byName(fs);
    const compare = (a: FileSystemItem, b: FileSystemItem) => {
      // Of several orders the last one counts.
      const by = o.given.filter(([n]) => /^[tSXvU]$|^sort$/.test(n)).map(([n, v]) => (n === "sort" ? v : { t: "time", S: "size", X: "extension", v: "version", U: "none" }[n])).pop();
      if (by === "none") return 0;
      if (by === "extension") return byAlphabet(ending(a.name), ending(b.name)) || byAlphabet(a.name, b.name);
      if (by === "version") return a.name.localeCompare(b.name, "en", { numeric: true });
      if (by === "time") return b.modified.getTime() - a.modified.getTime() || byAlphabet(a.name, b.name);
      if (by === "size") return b.size - a.size || byAlphabet(a.name, b.name);
      return byAlphabet(a.name, b.name);
    };
    const sorted = (items: Entry[]) => {
      const list = [...items].sort(compare);
      if (o.has("r", "reverse")) list.reverse();
      return o.has("group-directories-first") ? list.sort((a, b) => first(a) - first(b)) : list;
    };

    const lines: TerminalLine[] = [];
    const suffix = (item: FileSystemItem) =>
      classify ? mark(item) : slashes && item.type === "directory" ? "/" : o.has("file-type") || o.get("indicator-style") === "file-type" ? mark(item).replace("*", "") : "";
    const at = (it: Entry) => (follow ? fs.realPath(it.path) : null) ?? fs.resolvePath(it.path);
    const sizes = o.has("s", "size");
    /** What goes before a name: its number and the blocks it takes. */
    const ahead = (items: Entry[]) => {
      const parts = [...(o.has("i", "inode") ? [(it: Entry) => String(fs.vfs.inode(at(it)))] : []), ...(sizes ? [(it: Entry) => (human ? humanSize(blocks(it) * 1024) : String(blocks(it)))] : [])];
      const widths = parts.map((get) => Math.max(...items.map((it) => get(it).length)));
      return (it: Entry) => parts.map((get, i) => `${get(it).padStart(widths[i])} `).join("");
    };
    // With where a link points, in the long format. A broken one is in red, as is what it wants.
    const named = (it: Entry): TerminalSegment[] => {
      const to = it.type === "link" ? fs.getFile(it.path) : null;
      const name = { text: quoted(it.name), color: it.type === "link" && !to ? "broken" as const : colorOf(it) };
      if (!long || it.type !== "link") return [name, { text: suffix(it) }];
      return [name, { text: " -> " }, { text: quoted(it.target!), color: to ? colorOf(to) : "broken" }, { text: to ? suffix(to) : "" }];
    };

    const show = (items: Entry[]) => {
      if (items.length === 0) return;
      if (long) {
        const size = (it: FileSystemItem) => (it.device ? deviceNumbers(it.device) : human ? humanSize(it.size) : String(it.size));
        const width = (get: (it: Entry) => string) => Math.max(...items.map((it) => get(it).length));
        const numbers = o.has("n", "numeric-uid-gid");
        const people = [
          ...(o.has("g") ? [] : [(it: FileSystemItem) => (numbers ? String(ownerOf(fs, it).uid) : it.owner)]),
          ...(o.has("o", "G", "no-group") ? [] : [(it: FileSystemItem) => (numbers ? String(ownerOf(fs, it).gid) : it.group)]),
        ];
        const widths = people.map(width);
        const links = (it: Entry) => String(fs.vfs.links(at(it)));
        const [sw, lw] = [width(size), width(links)];
        const before = ahead(items);
        for (const it of items) {
          const owners = (get: (it: FileSystemItem) => string, i: number) => `${get(it).padEnd(widths[i])} `;
          if (follow && it.type === "link") {
            lines.push(out(`l????????? ${"?".padStart(lw)} ${people.map((_, i) => owners(() => "?", i)).join("")}${"?".padStart(sw)} ${"?".padStart(12)} ${it.name}`));
            continue;
          }
          const head = `${before(it)}${it.permissions} ${links(it).padStart(lw)} ${people.map(owners).join("")}${size(it).padStart(sw)} ${dateOf(it.modified)} `;
          const name = named(it);
          lines.push(out(head + name.map((n) => n.text).join(""), [{ text: head }, ...name]));
        }
        return;
      }
      // On screen names share a row; a pipe or a file gets one per line, which
      // is what makes `ls | wc -l` and `ls | grep txt` work.
      const front = ahead(items);
      const names = items.map((it) => front(it) + quoted(it.name) + suffix(it));
      if (o.has("zero")) {
        lines.push(rawText(names.map((n) => `${n}\0`).join("")));
        return;
      }
      if (shape === "m") {
        lines.push(out(names.reduce((text, n) => (text === "" ? n : text.length - text.lastIndexOf("\n") + n.length + 2 > (fs.columns ?? 80) ? `${text},\n${n}` : `${text}, ${n}`), "")));
        return;
      }
      const columns = Number(o.get("w", "width") ?? fs.columns ?? 80) || Infinity;
      const rows = shape === "1" ? items.length : shape === "x" ? rowsAcross(names, columns) : rowsNeeded(names, columns);
      // -C and -x ask for columns, in a pipe too.
      if (shape === "x" || shape === "C") {
        const across = Math.ceil(items.length / rows);
        const cell = (r: number, c: number) => (shape === "x" ? r * across + c : c * rows + r);
        const wide = Array.from({ length: across }, (_, c) => Math.max(0, ...Array.from({ length: rows }, (_x, r) => names[cell(r, c)]?.length ?? 0)));
        for (let r = 0; r < rows; r++) {
          const row = Array.from({ length: across }, (_, c) => cell(r, c)).filter((i) => i < items.length);
          const parts = row.flatMap((i, c): TerminalSegment[] => [{ text: front(items[i]) }, ...named(items[i]), { text: c < row.length - 1 ? " ".repeat(wide[c] - names[i].length + 2) : "" }]);
          lines.push(out(parts.map((p) => p.text).join(""), parts));
        }
        return;
      }
      const segments: TerminalSegment[] = [];
      for (let row = 0; row < rows; row++) {
        for (let i = row; i < items.length; i += rows) {
          const last = i + rows >= items.length;
          const column = names.slice(i - row, i - row + rows);
          const gap = last ? (row < rows - 1 ? "\n" : "") : " ".repeat(Math.max(...column.map((n) => n.length)) - names[i].length + 2);
          segments.push({ text: front(items[i]) }, ...named(items[i]), { text: gap });
        }
      }
      lines.push(out(names.join("\n"), segments));
    };

    const operands = o.operands.length > 0 ? o.operands : ["."];
    const files: Entry[] = [];
    const dirs: string[] = [];
    // A link to a directory shows what is in it, unless the link itself is what they ask about.
    const through = follow || o.has("H", "dereference-command-line") || !(long || itself || classify);
    for (const path of operands) {
      const entry = fs.getEntry(path);
      const item = (follow || through ? fs.getFile(path) : null) ?? (follow ? null : entry);
      if (!item) {
        fs.status = 2;
        lines.push(err(`ls: cannot access '${path}': ${fs.whyMissing(path)}`));
      } else if (item.type === "directory" && !itself) dirs.push(path);
      else files.push({ ...(follow ? item : entry!), name: path, path });
    }

    show(sorted(files));

    const titled = operands.length > 1 || recursive;
    let started = files.length > 0;
    const list = (path: string) => {
      if (started) lines.push(out(""));
      started = true;
      if (titled) lines.push(out(`${path}:`));
      if (!fs.can(path, "r")) {
        fs.status = 2;
        lines.push(err(`ls: cannot open directory '${path}': Permission denied`));
        return;
      }
      const shown = fs.getDirectory(path).filter((it) => (hidden || !it.name.startsWith(".")) && !skipped.some((g) => g.test(it.name)));
      const entries = shown.map((it): Entry => {
        const at = joinPath(path, it.name);
        const real = follow && it.type === "link" ? fs.getFile(at) : it;
        if (!real && long) {
          fs.status = 1;
          lines.push(err(`ls: cannot access '${o.operands.length > 0 ? at : it.name}': ${fs.whyMissing(at)}`));
        }
        return { ...(real ?? it), name: it.name, path: at };
      });
      const dots = all ? [".", ".."].map((name): Entry => ({ ...fs.getFile(joinPath(path, name))!, name, path: joinPath(path, name) })) : [];
      const items = [...dots, ...sorted(entries)];
      if (long || sizes) lines.push(out(`total ${human ? humanSize(items.reduce((sum, it) => sum + blocks(it), 0) * 1024) : items.reduce((sum, it) => sum + blocks(it), 0)}`));
      show(items);
      if (recursive) {
        for (const it of sorted(entries)) if (it.type === "directory") list(joinPath(path, it.name));
      }
    };
    [...dirs].sort(byAlphabet).forEach(list);
    return lines;
  },
};
