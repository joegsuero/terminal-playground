/** The commands BusyBox has its own version of: those of Alpine. */
import type { ShellSession } from "@/lib/ShellSession";
import type { ProcessIO, Running } from "@/lib/process";
import type { Command } from "@/types/types";
import { ps as procps, table } from "@/commands/linux/ps";
import { err, lines } from "@/commands/linux/util";
import { busyboxAccounts } from "./accounts";
import { applets } from "./packages";

/** Everything that runs in the container, always in the same columns unless -o asks for others. */
const ps: Command = {
  ...procps,
  execute: (args, session: ShellSession) => {
    if (args.some((a) => a.startsWith("-o"))) return procps.execute(["-e", ...args], session, []);
    return lines(["PID   USER     TIME  COMMAND", ...table(session, ["ps", ...args].join(" ")).map((p) => `${String(p.pid).padStart(5)} ${p.user.padEnd(8)}  0:00 ${p.command}`)]);
  },
};

/** The program itself: `busybox ls` is its ls. */
const multi: Command = {
  name: "busybox",
  description: "Many small programs in one",
  ownHelp: true,
  execute: () => [],
  *run([name, ...args]: string[], _session: ShellSession, io: ProcessIO): Running<number | void> {
    const names = applets();
    if (name === "--list") return void io.write(lines(names));
    if (name === undefined || name === "--help") {
      const rows = names.reduce<string[]>((all, n) => (all.length > 0 && all[all.length - 1].length + n.length < 70 ? [...all.slice(0, -1), `${all[all.length - 1]}, ${n}`] : [...all, n]), []);
      return void io.write(lines(["BusyBox v1.36.1 (2023-11-07 18:53:09 UTC) multi-call binary.", "", "Usage: busybox [function [arguments]...]", "   or: busybox --list", "", "Currently defined functions:", `\t${rows.join(",\n\t")}`]));
    }
    if (names.includes(name)) return yield* io.interpreter.call([name, ...args], io, { functions: false });
    io.write([err(`${name}: applet not found`)]);
    return 127;
  },
};

export const busybox: Record<string, Command> = { ...busyboxAccounts, ps, busybox: multi };
