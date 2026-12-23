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
      const letters = args[i].match(/^[-+][a-z]+$/i)?.[0] ?? "";
      const kept = letters.replace(/[^efnuvxCo+-]/g, "");
      if (kept.length > 1) options.push(`set ${kept}${letters.includes("o") ? ` ${args[++i] ?? ""}` : ""}`);
      if (letters.includes("c")) command = args[++i];
      if (command !== undefined) {
        i++;
        break;
      }
    }
    // Keep line numbers right: the options go on the first line.
    const setup = options.length > 0 ? options.join("; ") + "; " : "";
    if (command !== undefined) return yield* io.interpreter.script(setup + command, args[i] ?? name, args.slice(i + 1), io);
    if (i < args.length) {
      const file = session.readForRedirect(args[i]);
      if ("error" in file) {
        io.write([err(`${name}: ${args[i]}: ${file.error}`)]);
        return file.error === "No such file or directory" ? 127 : 126;
      }
      return yield* io.interpreter.script(setup + file.content, args[i], args.slice(i + 1), io);
    }
    if (io.in) return yield* io.interpreter.script(setup + io.in.rest(), name, [], io);
    if (!session.interactive) return;
    const shell = session.openShell();
    shell.shellName = name;
    yield { attach: shell };
    return shell.lastExit;
  },
});

export const bash = shell("bash");
export const sh = shell("sh");
