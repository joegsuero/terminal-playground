import { Command } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { findUser, listGroups } from "@/lib/access";
import { modeToOctal } from "@/lib/mode";
import { badFlag, baseName, err, flagProblem, lines, parseFlags } from "./util";

export const basename: Command = {
  name: "basename",
  description: "Keep only the last part of a path",
  execute: (args) => {
    const f = parseFlags(args, { bool: "a", value: "s", longValue: ["suffix"], long: ["multiple"] });
    const wrong = flagProblem("basename", f);
    if (wrong) return [wrong];
    if (f.operands.length === 0) return [err("basename: missing operand\nTry 'basename --help' for more information.")];
    const many = f.has("a", "multiple", "s", "suffix");
    const suffix = f.get("s", "suffix") ?? (many ? undefined : f.operands[1]);
    return lines((many ? f.operands : f.operands.slice(0, 1)).map((path) => {
      const name = baseName(path);
      return suffix && name !== suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
    }));
  },
};

export const dirname: Command = {
  name: "dirname",
  description: "Drop the last part of a path",
  execute: (args) => {
    if (args.length === 0) return [err("dirname: missing operand\nTry 'dirname --help' for more information.")];
    return lines(args.map((path) => {
      const trimmed = path.replace(/(.)\/+$/, "$1");
      const at = trimmed.lastIndexOf("/");
      return at < 0 ? "." : trimmed.slice(0, at).replace(/\/+$/, "") || "/";
    }));
  },
};

export const stat: Command = {
  name: "stat",
  description: "Show everything the system knows about a file",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "L", value: "c", long: ["dereference"], longValue: ["format"] });
    if (f.unknown) return [badFlag("stat", f.unknown)];
    const follow = f.has("L", "dereference");
    if (f.operands.length === 0) return [err("stat: missing operand\nTry 'stat --help' for more information.")];
    const template = f.get("c", "format");
    return f.operands.flatMap((path) => {
      const item = follow ? session.getFile(path) : session.getEntry(path);
      if (!item) return [err(`stat: cannot statx '${path}': ${session.whyMissing(path)}`)];
      const at = follow ? session.realPath(path)! : session.resolvePath(path);
      const [links, inode] = [session.vfs.links(at), session.vfs.inode(at)];
      const kind = item.type === "directory" ? "directory" : item.type === "link" ? "symbolic link" : item.device ? `${item.permissions[0] === "b" ? "block" : "character"} special file` : item.size === 0 ? "regular empty file" : "regular file";
      const uid = findUser(session.vfs, item.owner)?.uid ?? 0;
      const gid = listGroups(session.vfs).find((g) => g.name === item.group)?.gid ?? 0;
      const octal = modeToOctal(item.permissions);
      const seconds = Math.floor(item.modified.getTime() / 1000);
      if (template !== undefined) {
        const table: Record<string, string> = { n: path, s: String(item.size), a: octal.replace(/^0/, ""), A: item.permissions, U: item.owner, G: item.group, u: String(uid), g: String(gid), F: kind, Y: String(seconds), y: item.modified.toISOString().replace("T", " ").replace("Z", " +0000"), h: String(links), i: String(inode), N: item.type === "link" ? `'${path}' -> '${item.target}'` : `'${path}'`, "%": "%" };
        return lines([template.replace(/%([a-zA-Z%])/g, (whole, c) => table[c] ?? whole)]);
      }
      const when = item.modified.toISOString().replace("T", " ").replace("Z", "000000 +0000");
      return lines([
        `  File: ${path}${item.type === "link" ? ` -> ${item.target}` : ""}`,
        `  Size: ${String(item.size).padEnd(10)}\tBlocks: ${String(item.type === "link" ? 0 : Math.ceil(item.size / 4096) * 8).padEnd(10)} IO Block: 4096   ${kind}`,
        `Device: 254,0\tInode: ${String(inode).padEnd(11)} Links: ${links}`,
        `Access: (${octal}/${item.permissions})  Uid: (${String(uid).padStart(5)}/${item.owner.padStart(8)})   Gid: (${String(gid).padStart(5)}/${item.group.padStart(8)})`,
        `Modify: ${when}`,
      ]);
    });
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
