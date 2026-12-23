import { Command } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { err, note } from "./util";

const shell = (name: "bash" | "sh"): Command => ({
  name,
  description: "Run a script or a command in a new shell",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const options: string[] = [];
    let i = 0;
    let command: string | undefined;
    for (; i < args.length && /^[-+]./.test(args[i]); i++) {
      if (args[i] === "--version") {
        io.write([{ ...note(""), segments: undefined, content: "GNU bash, version 5.2.21(1)-release (x86_64-pc-linux-gnu)" }]);
        return;
      }
      if (/^-[a-z]*c$/.test(args[i])) command = args[++i];
      if (/^-[eux]+/.test(args[i])) options.push(`set ${args[i].replace(/c$/, "")}`);
      if (command !== undefined) {
        i++;
        break;
      }
    }
    const setup = options.length > 0 ? options.join("; ") + "\n" : "";
    if (command !== undefined) return yield* io.interpreter.script(setup + command, args[i] ?? name, args.slice(i + 1), io);
    if (i < args.length) {
      const file = session.readForRedirect(args[i]);
      if ("error" in file) {
        io.write([err(`${name}: ${args[i]}: ${file.error}`)]);
        return file.error === "No such file or directory" ? 127 : 126;
      }
      // Keep line numbers right: the options go on the script's first line.
      return yield* io.interpreter.script(setup.replace("\n", "; ") + file.content, args[i], args.slice(i + 1), io);
    }
    if (io.in) return yield* io.interpreter.script(setup + io.in.rest(), name, [], io);
    io.write([note(`You are already in a shell. Use "${name} script.sh" to run a script.`)]);
  },
});

export const bash = shell("bash");
export const sh = shell("sh");
