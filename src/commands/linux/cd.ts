import { Command } from "@/types/types";
import type { ShellSession } from "@/lib/ShellSession";
import { err, lines } from "./util";

export const cd: Command = {
  name: "cd",
  description: "Go to another directory",
  execute: (args, session: ShellSession) => {
    const operands = args.filter((a) => !["-L", "-P", "--"].includes(a));
    if (operands.length > 1) return [err("bash: cd: too many arguments")];
    const [target] = operands;
    const path = target === "-" ? session.envVars.OLDPWD : target ?? session.envVars.HOME;
    if (path === undefined) return [err(`bash: cd: ${target === "-" ? "OLDPWD" : "HOME"} not set`)];

    const item = session.getFile(path);
    if (!item) return [err(`bash: cd: ${path}: ${session.whyMissing(path)}`)];
    if (item.type !== "directory") return [err(`bash: cd: ${path}: Not a directory`)];
    if (!session.can(path, "x")) return [err(`bash: cd: ${path}: Permission denied`)];
    session.setCurrentPath(session.resolvePath(path));
    // `cd -` says where it went.
    return target === "-" ? lines([session.cwd]) : [];
  },
};
