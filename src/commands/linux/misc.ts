import { Command, TerminalLine } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { err } from "./util";

const line = (type: TerminalLine["type"], content: string): TerminalLine => ({
  id: Date.now().toString() + Math.random().toString(36).slice(2),
  type,
  content,
  timestamp: new Date(),
});

export const basename: Command = {
  name: "basename",
  description: "Strip directory and suffix from filenames",
  execute: (args) => {
    if (args.length === 0) return [line("error", "basename: missing operand")];
    let name = args[0].replace(/\/+$/, "");
    name = name.substring(name.lastIndexOf("/") + 1);
    if (args[1] && name.endsWith(args[1]) && name !== args[1]) {
      name = name.slice(0, -args[1].length);
    }
    return [line("output", name)];
  },
};

export const dirname: Command = {
  name: "dirname",
  description: "Strip last component from file name",
  execute: (args) => {
    if (args.length === 0) return [line("error", "dirname: missing operand")];
    const p = args[0].replace(/\/+$/, "");
    const idx = p.lastIndexOf("/");
    return [line("output", idx <= 0 ? (idx === 0 ? "/" : ".") : p.slice(0, idx))];
  },
};

export const stat: Command = {
  name: "stat",
  description: "Display file or file system status",
  execute: (args, fs) => {
    if (args.length === 0) return [line("error", "stat: missing operand")];
    const f = fs.getFile(args[0]);
    if (!f) return [line("error", `stat: cannot stat '${args[0]}': No such file or directory`)];
    const type = f.type === "directory" ? "directory" : "regular file";
    const mod = (f.modified as Date).toString();
    return [
      line(
        "output",
        `  File: ${args[0]}\n  Size: ${f.size}\tType: ${type}\nAccess: (${f.permissions})  Uid: (1000/${f.owner})  Gid: (1000/${f.group})\nModify: ${mod}`
      ),
    ];
  },
};

/** 5, 0.5, 2m, 1h: how `sleep` and `timeout` write a duration. */
export const seconds = (text: string): number | null => {
  const m = text.match(/^(\d+\.?\d*|\.\d+)([smhd]?)$/);
  return m && Number(m[1]) * { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2] as "" | "s" | "m" | "h" | "d"];
};

export const sleep: Command = {
  name: "sleep",
  description: "Wait for some seconds",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    if (args.length === 0) {
      io.write([err("sleep: missing operand\nTry 'sleep --help' for more information.")]);
      return 1;
    }
    let total = 0;
    for (const a of args) {
      const n = seconds(a);
      if (n === null) {
        io.write([err(`sleep: invalid time interval '${a}'\nTry 'sleep --help' for more information.`)]);
        return 1;
      }
      total += n;
    }
    if (session.interactive) yield { wait: total * 1000 };
  },
};
