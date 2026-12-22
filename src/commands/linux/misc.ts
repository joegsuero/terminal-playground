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

export const diff: Command = {
  name: "diff",
  description: "Compare files line by line",
  execute: (args, fs) => {
    const files = args.filter((a) => !a.startsWith("-"));
    if (files.length < 2) return [line("error", "diff: missing operand")];
    const a = fs.getFile(files[0]);
    const b = fs.getFile(files[1]);
    if (!a) return [line("error", `diff: ${files[0]}: No such file or directory`)];
    if (!b) return [line("error", `diff: ${files[1]}: No such file or directory`)];

    const la = (a.content || "").split("\n");
    const lb = (b.content || "").split("\n");
    const out: string[] = [];
    const max = Math.max(la.length, lb.length);
    for (let i = 0; i < max; i++) {
      if (la[i] !== lb[i]) {
        if (la[i] !== undefined) out.push(`${i + 1}c${i + 1}`);
        if (la[i] !== undefined) out.push(`< ${la[i]}`);
        if (lb[i] !== undefined) out.push(`> ${lb[i]}`);
      }
    }
    return [line("output", out.join("\n"))];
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
