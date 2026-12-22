import { Command, TerminalLine } from "@/types/types";
import { applyMode } from "@/lib/mode";
import { CommandFs, err, joinPath } from "./util";

export const chmod: Command = {
  name: "chmod",
  description: "Change file permissions",
  execute: (args, session) => {
    const fs = session as CommandFs;
    const recursive = args.some((a) => a === "-R" || a === "--recursive");
    // Not parsed as flags: "-x" and "-w" are modes ("take execute away").
    const [mode, ...files] = args.filter((a) => !["-R", "--recursive", "-v", "-f"].includes(a));

    if (!mode) return [err("chmod: missing operand\nTry 'chmod --help' for more information.")];
    if (applyMode(mode, "----------") === null) return [err(`chmod: invalid mode: '${mode}'\nTry 'chmod --help' for more information.`)];
    if (files.length === 0) return [err(`chmod: missing operand after '${mode}'\nTry 'chmod --help' for more information.`)];

    const lines: TerminalLine[] = [];
    const change = (path: string) => {
      const item = fs.getFile(path);
      if (!item) {
        lines.push(err(`chmod: cannot access '${path}': No such file or directory`));
        return;
      }
      fs.setPermissions(path, applyMode(mode, item.permissions)!);
      if (recursive && item.type === "directory") {
        for (const child of fs.getDirectory(path)) change(joinPath(path, child.name));
      }
    };
    files.forEach(change);
    return lines;
  },
};
