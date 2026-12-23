import { Command } from "@/types/types";
import { globRegex } from "@/lib/glob";
import type { FileSystemItem } from "@/lib/vfs";
import type { ShellSession } from "@/lib/ShellSession";
import { byName } from "@/lib/collate";
import { err, joinPath, lines, parseFlags } from "./util";

export const tree: Command = {
  name: "tree",
  description: "List contents of directories in a tree-like format",
  execute: (args, fs: ShellSession) => {
    const f = parseFlags(args, { bool: "adfFirsC", value: "LIP", long: ["noreport", "dirsfirst"] });
    if (f.unknown) return [err(`tree: Invalid argument ${f.unknown.startsWith("--") ? f.unknown : `-\`${f.unknown}'`}.\nusage: tree [-adfFirsC] [-L level] [-I pattern] [-P pattern] [--dirsfirst] [--noreport] [<directory list>]`)];
    const depth = Number(f.get("L") ?? Infinity);
    if (f.lacks === "L") return [err("tree: Missing argument to -L option.")];
    if (!(depth > 0)) return [err("tree: Invalid level, must be greater than 0.")];
    // One pattern may hold several: "node_modules|dist".
    const patterns = (flag: string) => f.all(flag).flatMap((p) => p.split("|")).map((p) => globRegex(p.replace(/\/$/, "")));
    const [ignored, wanted] = [patterns("I"), patterns("P")];
    const compare = byName(fs);
    const shown = (item: FileSystemItem) =>
      (f.has("a") || !item.name.startsWith(".")) && (!f.has("d") || item.type === "directory") && !ignored.some((g) => g.test(item.name)) &&
      (wanted.length === 0 || item.type === "directory" || wanted.some((g) => g.test(item.name)));
    const mark = (item: FileSystemItem) => (!f.has("F") ? "" : item.type === "directory" ? "/" : item.type === "file" && item.permissions.includes("x") ? "*" : "");

    const rows: string[] = [];
    let dirs = 0;
    let files = 0;
    const walk = (path: string, prefix: string, level: number) => {
      const items = fs.getDirectory(path).filter(shown).sort((a, b) => compare(a.name, b.name) * (f.has("r") ? -1 : 1));
      if (f.has("dirsfirst")) items.sort((a, b) => Number(b.type === "directory") - Number(a.type === "directory"));
      items.forEach((item, i) => {
        const last = i === items.length - 1;
        const at = joinPath(path, item.name);
        const branch = f.has("i") ? "" : prefix + (last ? "└── " : "├── ");
        const size = f.has("s") ? `[${String(item.size).padStart(11)}]  ` : "";
        rows.push(branch + size + (f.has("f") ? at : item.name) + mark(item) + (item.type === "link" ? ` -> ${item.target}` : ""));
        // A link to a directory counts as one, but the tree does not go in.
        if (fs.isDirectory(at)) dirs++;
        else files++;
        if (item.type === "directory" && level < depth) walk(at, prefix + (last ? "    " : "│   "), level + 1);
      });
    };
    for (const start of f.operands.length > 0 ? f.operands : ["."]) {
      rows.push(fs.isDirectory(start) ? start : `${start}  [error opening dir]`);
      if (fs.isDirectory(start)) walk(start, "", 1);
      else fs.status = 2;
    }
    const count = `${dirs} ${dirs === 1 ? "directory" : "directories"}${f.has("d") ? "" : `, ${files} ${files === 1 ? "file" : "files"}`}`;
    return lines(f.has("noreport") ? rows : [...rows, "", count]);
  },
};
