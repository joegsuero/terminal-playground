import { Command } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { err, lines } from "./util";

export const env: Command = {
  name: "env",
  description: "Print the environment, or run a command with it changed",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const saved = { ...session.envVars };
    const vars = { ...saved };
    let i = 0;
    for (; i < args.length; i++) {
      const a = args[i];
      if (a === "-i" || a === "-") for (const name of Object.keys(vars)) delete vars[name];
      else if (a === "-u") delete vars[args[++i]];
      else if (/^[^=]+=/.test(a)) vars[a.slice(0, a.indexOf("="))] = a.slice(a.indexOf("=") + 1);
      else break;
    }
    if (i === args.length) {
      io.write(lines(Object.entries(vars).map(([k, v]) => `${k}=${v}`)));
      return;
    }
    if (!session.findCommand(args[i]) && !session.findProgram(args[i])) {
      io.write([err(`env: '${args[i]}': No such file or directory`)]);
      return 127;
    }
    session.envVars = vars;
    try {
      return yield* io.interpreter.call(args.slice(i), io, { functions: false });
    } finally {
      session.envVars = saved;
    }
  },
};

export const printenv: Command = {
  name: "printenv",
  description: "Print environment variables",
  execute: (args, session) => {
    const vars: Record<string, string> = session.envVars;
    if (args.length === 0) return lines(Object.entries(vars).map(([k, v]) => `${k}=${v}`));
    const found = args.filter((n) => Object.hasOwn(vars, n));
    if (found.length < args.length) session.status = 1;
    return lines(found.map((n) => vars[n]));
  },
};
