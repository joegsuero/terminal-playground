import { Command } from "@/types/types";
import type { ShellSession } from "@/lib/ShellSession";
import { err, lines } from "./util";

export const pwd: Command = {
  name: "pwd",
  description: "Print working directory",
  execute: (args, session: ShellSession) => {
    const bad = args.find((a) => a.startsWith("-") && !/^-[LP]*$/.test(a));
    if (bad) {
      session.status = 2;
      return [err(`bash: pwd: ${bad.slice(0, 2)}: invalid option\npwd: usage: pwd [-LP]`)];
    }
    // The way you came in, unless -P asks for the real path.
    const last = args.filter((a) => a.startsWith("-")).join("").replace(/-/g, "").slice(-1);
    return lines([last === "P" ? session.realPath(session.cwd) ?? session.cwd : session.cwd]);
  },
};
