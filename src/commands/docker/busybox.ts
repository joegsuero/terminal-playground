/** The commands BusyBox has its own version of: those of Alpine. */
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { ps as procps, table } from "@/commands/linux/ps";
import { lines } from "@/commands/linux/util";
import { busyboxAccounts } from "./accounts";

/** Everything that runs in the container, always in the same columns unless -o asks for others. */
const ps: Command = {
  ...procps,
  execute: (args, session: ShellSession) => {
    if (args.some((a) => a.startsWith("-o"))) return procps.execute(["-e", ...args], session, []);
    return lines(["PID   USER     TIME  COMMAND", ...table(session, ["ps", ...args].join(" ")).map((p) => `${String(p.pid).padStart(5)} ${p.user.padEnd(8)}  0:00 ${p.command}`)]);
  },
};

export const busybox: Record<string, Command> = { ...busyboxAccounts, ps };
