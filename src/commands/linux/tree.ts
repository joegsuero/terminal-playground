import { Command } from "@/types/types";
import type { ShellSession } from "@/lib/ShellSession";
import { err, joinPath, lines } from "./util";

export const tree: Command = {
  name: "tree",
  description: "List contents of directories in a tree-like format",
  execute: (args, fs: ShellSession) => {
    const showAll = args.includes("-a");
    const start = args.find((a) => !a.startsWith("-")) || ".";
    if (!fs.isDirectory(start)) return [err(`${start} [error opening dir]`)];

    const rows: string[] = [start];
    let dirs = 0;
    let files = 0;
    const walk = (path: string, prefix: string) => {
      const items = fs
        .getDirectory(path)
        .filter((it) => showAll || !it.name.startsWith("."))
        .sort((a, b) => a.name.localeCompare(b.name));
      items.forEach((item, i) => {
        const last = i === items.length - 1;
        const at = joinPath(path, item.name);
        rows.push(prefix + (last ? "└── " : "├── ") + item.name + (item.type === "link" ? ` -> ${item.target}` : ""));
        // A link to a directory counts as one, but the tree does not go in.
        if (fs.isDirectory(at)) dirs++;
        else files++;
        if (item.type === "directory") walk(at, prefix + (last ? "    " : "│   "));
      });
    };
    walk(start, "");
    return lines([...rows, "", `${dirs} ${dirs === 1 ? "directory" : "directories"}, ${files} ${files === 1 ? "file" : "files"}`]);
  },
};
