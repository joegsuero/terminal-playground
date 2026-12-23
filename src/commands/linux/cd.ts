import { Command } from "@/types/types";
import type { ShellSession } from "@/lib/ShellSession";
import { err, lines } from "./util";

export const cd: Command = {
  name: "cd",
  description: "Go to another directory",
  execute: (args, session: ShellSession) => {
    // -P: go where the links lead, and say so from then on.
    const flags = args.filter((a) => a === "-L" || a === "-P");
    const operands = args.filter((a) => !["-L", "-P", "--"].includes(a));
    if (operands.length > 1) return [err("bash: cd: too many arguments")];
    const [target] = operands;
    const path = target === "-" ? session.envVars.OLDPWD : target ?? session.envVars.HOME;
    if (path === undefined) return [err(`bash: cd: ${target === "-" ? "OLDPWD" : "HOME"} not set`)];

    const physical = flags[flags.length - 1] === "-P";
    const to = physical ? session.resolvePath(path) : session.logicalPath(path);
    const item = session.getFile(to);
    if (!item) return [err(`bash: cd: ${path}: ${session.whyMissing(to)}`)];
    if (item.type !== "directory") return [err(`bash: cd: ${path}: Not a directory`)];
    if (!session.can(to, "x")) return [err(`bash: cd: ${path}: Permission denied`)];
    session.setCurrentPath(physical ? session.realPath(to)! : to);
    // `cd -` says where it went.
    return target === "-" ? lines([session.cwd]) : [];
  },
};
