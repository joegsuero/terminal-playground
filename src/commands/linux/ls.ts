import { Command, TerminalLine, TerminalSegment } from "@/types/types";
import { FileSystemItem } from "@/lib/vfs";
import { formatDateForLs } from "@/lib/terminalUtils";
import { archiveKind } from "@/lib/archive";
import { badFlag, CommandFs, err, joinPath, out, parseFlags } from "./util";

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

export const ls: Command = {
  name: "ls",
  description: "List directory contents",
  execute: (args, session) => {
    const fs = session as CommandFs;
    const o = parseFlags(args, {
      bool: "1AadFhiklnRrSstU",
      long: ["all", "almost-all", "directory", "human-readable", "recursive", "reverse", "color", "classify"],
    });
    if (o.unknown) return [badFlag("ls", o.unknown)];

    const long = o.has("l", "n");
    const all = o.has("a", "all");
    const hidden = all || o.has("A", "almost-all");
    const human = o.has("h", "human-readable");
    const recursive = o.has("R", "recursive");
    const itself = o.has("d", "directory");
    const classify = o.has("F", "classify");

    const compare = (a: FileSystemItem, b: FileSystemItem) => {
      if (o.has("t")) return b.modified.getTime() - a.modified.getTime() || a.name.localeCompare(b.name);
      if (o.has("S")) return b.size - a.size || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    };
    const sorted = (items: FileSystemItem[]) => {
      const list = [...items].sort(compare);
      return o.has("r", "reverse") ? list.reverse() : list;
    };

    const lines: TerminalLine[] = [];
    const suffix = (item: FileSystemItem) =>
      !classify ? "" : item.type === "directory" ? "/" : item.permissions.includes("x") ? "*" : "";

    const show = (items: FileSystemItem[]) => {
      if (items.length === 0) return;
      if (long) {
        const size = (it: FileSystemItem) => (human ? humanSize(it.size) : String(it.size));
        const width = (get: (it: FileSystemItem) => string) => Math.max(...items.map((it) => get(it).length));
        const [ow, gw, sw] = [width((it) => it.owner), width((it) => it.group), width(size)];
        for (const it of items) {
          const links = it.type === "directory" ? 2 : 1;
          const head = `${it.permissions} ${links} ${it.owner.padEnd(ow)} ${it.group.padEnd(gw)} ${size(it).padStart(sw)} ${formatDateForLs(it.modified)} `;
          const name = it.name;
          lines.push(out(head + name + suffix(it), [{ text: head }, { text: name, color: colorOf(it) }, { text: suffix(it) }]));
        }
        return;
      }
      // On screen names share a row; a pipe or a file gets one per line, which
      // is what makes `ls | wc -l` and `ls | grep txt` work.
      const names = items.map((it) => it.name + suffix(it));
      const rows = o.has("1") ? items.length : rowsNeeded(names, fs.columns ?? 80);
      const segments: TerminalSegment[] = [];
      for (let row = 0; row < rows; row++) {
        for (let i = row; i < items.length; i += rows) {
          const last = i + rows >= items.length;
          const column = names.slice(i - row, i - row + rows);
          const gap = last ? (row < rows - 1 ? "\n" : "") : " ".repeat(Math.max(...column.map((n) => n.length)) - names[i].length + 2);
          segments.push({ text: items[i].name, color: colorOf(items[i]) }, { text: suffix(items[i]) + gap });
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
      const entries = fs.getDirectory(path).filter((it) => hidden || !it.name.startsWith("."));
      const dots = all
        ? [".", ".."].map((name) => ({ ...fs.getFile(name === "." ? path : joinPath(path, ".."))!, name }))
        : [];
      const items = [...dots, ...sorted(entries)];
      if (long) lines.push(out(`total ${items.reduce((sum, it) => sum + blocks(it), 0)}`));
      show(items);
      if (recursive) {
        for (const it of sorted(entries)) if (it.type === "directory") list(joinPath(path, it.name));
      }
    };
    [...dirs].sort((a, b) => a.localeCompare(b)).forEach(list);
    return lines;
  },
};
