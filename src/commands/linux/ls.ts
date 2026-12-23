import { Command, TerminalLine, TerminalSegment } from "@/types/types";
import { FileSystemItem } from "@/lib/vfs";
import { formatDateForLs } from "@/lib/terminalUtils";
import { archiveKind } from "@/lib/archive";
import { findUser, listGroups } from "@/lib/access";
import { globRegex } from "@/lib/glob";
import { rawText } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { strftime } from "@/lib/strftime";
import { CommandFs, err, flagProblem, joinPath, out, parseFlags } from "./util";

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
  if (item.type === "directory") return "dir";
  if (item.content && archiveKind(item.content)) return "compressed";
  if (item.permissions.includes("x")) return "exec";
  return "default";
};

/** 1K blocks an entry takes on disk: files are stored in 4K blocks. */
const blocks = (item: FileSystemItem) => (item.type === "directory" ? 4 : Math.ceil(item.size / 4096) * 4);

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
/** A number for each file, always the same for the same one. */
export const inode = (item: FileSystemItem) => 131_072 + ([...`${item.name}${item.type}${item.owner}`].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 900_000);
const ownerOf = (session: ShellSession, item: FileSystemItem) => ({ uid: findUser(session.vfs, item.owner)?.uid ?? 0, gid: listGroups(session.vfs).find((g) => g.name === item.group)?.gid ?? 0 });

export const ls: Command = {
  name: "ls",
  description: "List directory contents",
  execute: (args, session) => {
    const fs = session as CommandFs;
    const o = parseFlags(args, {
      bool: "1AadFhiklnRrSstUmQpCxgoGNBXvcuTfHL",
      value: "wI",
      long: ["all", "almost-all", "directory", "human-readable", "recursive", "reverse", "color", "classify", "group-directories-first", "full-time", "size", "inode", "numeric-uid-gid", "no-group", "quote-name", "literal", "ignore-backups", "zero", "si", "kibibytes"],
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
    const classify = o.has("F", "classify");
    const slashes = classify || o.has("p") || o.get("indicator-style") === "slash";
    const style = o.has("full-time") ? "full-iso" : o.get("time-style");
    const dateOf = (d: Date) => (style?.startsWith("+") ? strftime(style.slice(1).split("\n")[0], d) : style && Object.hasOwn(STYLES, style) ? STYLES[style](d) : formatDateForLs(d));
    const quoted = (name: string) => (o.has("Q", "quote-name") ? `"${name.replace(/["\\]/g, "\\$&")}"` : name);
    const skipped = [...o.all("I", "ignore"), ...(o.has("B", "ignore-backups") ? ["*~"] : []), ...(hidden ? [] : o.all("hide"))].map((g) => globRegex(g));

    const compare = (a: FileSystemItem, b: FileSystemItem) => {
      // Of several orders the last one counts.
      const by = o.given.filter(([n]) => /^[tSXvU]$|^sort$/.test(n)).map(([n, v]) => (n === "sort" ? v : { t: "time", S: "size", X: "extension", v: "version", U: "none" }[n])).pop();
      if (o.has("group-directories-first") && a.type !== b.type) return (a.type === "directory" ? -1 : 1) * (o.has("r", "reverse") ? -1 : 1);
      if (by === "none") return 0;
      if (by === "extension") return ending(a.name).localeCompare(ending(b.name)) || a.name.localeCompare(b.name);
      if (by === "version") return a.name.localeCompare(b.name, "en", { numeric: true });
      if (by === "time") return b.modified.getTime() - a.modified.getTime() || a.name.localeCompare(b.name);
      if (by === "size") return b.size - a.size || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    };
    const sorted = (items: FileSystemItem[]) => {
      const list = [...items].sort(compare);
      return o.has("r", "reverse") ? list.reverse() : list;
    };

    const lines: TerminalLine[] = [];
    const suffix = (item: FileSystemItem) =>
      item.type === "directory" ? (slashes ? "/" : "") : classify && item.permissions.includes("x") ? "*" : "";
    const sizes = o.has("s", "size");
    /** What goes before a name: its number and the blocks it takes. */
    const ahead = (items: FileSystemItem[]) => {
      const parts = [...(o.has("i", "inode") ? [(it: FileSystemItem) => String(inode(it))] : []), ...(sizes ? [(it: FileSystemItem) => (human ? humanSize(blocks(it) * 1024) : String(blocks(it)))] : [])];
      const widths = parts.map((get) => Math.max(...items.map((it) => get(it).length)));
      return (it: FileSystemItem) => parts.map((get, i) => `${get(it).padStart(widths[i])} `).join("");
    };

    const show = (items: FileSystemItem[]) => {
      if (items.length === 0) return;
      if (long) {
        const size = (it: FileSystemItem) => (human ? humanSize(it.size) : String(it.size));
        const width = (get: (it: FileSystemItem) => string) => Math.max(...items.map((it) => get(it).length));
        const numbers = o.has("n", "numeric-uid-gid");
        const people = [
          ...(o.has("g") ? [] : [(it: FileSystemItem) => (numbers ? String(ownerOf(session, it).uid) : it.owner)]),
          ...(o.has("o", "G", "no-group") ? [] : [(it: FileSystemItem) => (numbers ? String(ownerOf(session, it).gid) : it.group)]),
        ];
        const widths = people.map(width);
        const sw = width(size);
        const before = ahead(items);
        for (const it of items) {
          const links = it.type === "directory" ? 2 : 1;
          const head = `${before(it)}${it.permissions} ${links} ${people.map((get, i) => `${get(it).padEnd(widths[i])} `).join("")}${size(it).padStart(sw)} ${dateOf(it.modified)} `;
          const name = quoted(it.name);
          lines.push(out(head + name + suffix(it), [{ text: head }, { text: name, color: colorOf(it) }, { text: suffix(it) }]));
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
          const parts = row.flatMap((i, c): TerminalSegment[] => [{ text: front(items[i]) }, { text: quoted(items[i].name), color: colorOf(items[i]) }, { text: suffix(items[i]) + (c < row.length - 1 ? " ".repeat(wide[c] - names[i].length + 2) : "") }]);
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
          segments.push({ text: front(items[i]) }, { text: quoted(items[i].name), color: colorOf(items[i]) }, { text: suffix(items[i]) + gap });
        }
      }
      lines.push(out(names.join("\n"), segments));
    };

    const operands = o.operands.length > 0 ? o.operands : ["."];
    const files: FileSystemItem[] = [];
    const dirs: string[] = [];
    for (const path of operands) {
      const item = fs.getFile(path);
      if (!item) {
        fs.status = 2;
        lines.push(err(`ls: cannot access '${path}': ${fs.whyMissing(path)}`));
      } else if (item.type === "directory" && !itself) dirs.push(path);
      else files.push({ ...item, name: path });
    }

    show(sorted(files));

    const titled = operands.length > 1 || recursive;
    let first = files.length === 0;
    const list = (path: string) => {
      if (!first) lines.push(out(""));
      first = false;
      if (titled) lines.push(out(`${path}:`));
      if (!fs.can(path, "r")) {
        fs.status = 2;
        lines.push(err(`ls: cannot open directory '${path}': Permission denied`));
        return;
      }
      const entries = fs.getDirectory(path).filter((it) => (hidden || !it.name.startsWith(".")) && !skipped.some((g) => g.test(it.name)));
      const dots = all
        ? [".", ".."].map((name) => ({ ...fs.getFile(name === "." ? path : joinPath(path, ".."))!, name }))
        : [];
      const items = [...dots, ...sorted(entries)];
      if (long || sizes) lines.push(out(`total ${human ? humanSize(items.reduce((sum, it) => sum + blocks(it), 0) * 1024) : items.reduce((sum, it) => sum + blocks(it), 0)}`));
      show(items);
      if (recursive) {
        for (const it of sorted(entries)) if (it.type === "directory") list(joinPath(path, it.name));
      }
    };
    [...dirs].sort((a, b) => a.localeCompare(b)).forEach(list);
    return lines;
  },
};
