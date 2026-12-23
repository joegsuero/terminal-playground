import { Command } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import { Input } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { err, info } from "./util";

/** Split like xargs: at blanks and line breaks, minding quotes and backslashes. */
const split = (text: string): string[] => (text.match(/(?:"[^"\n]*"|'[^'\n]*'|\\[^]|[^\s"'\\])+/g) ?? []).map((w) => w.replace(/"([^"]*)"|'([^']*)'|\\([^])/g, (_, a, b, c) => a ?? b ?? c));

export const xargs: Command = {
  name: "xargs",
  description: "Turn the input into arguments of a command",
  readsKeyboard: () => true,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    let perCall = 0;
    let replace: string | undefined;
    let delimiter: string | undefined;
    let trace = false;
    let skipEmpty = false;
    let i = 0;
    for (; i < args.length && args[i].startsWith("-") && args[i] !== "-"; i++) {
      const [flag, glued] = [args[i].slice(0, 2), args[i].slice(2)];
      const value = () => glued || (args[++i] ?? "");
      if (flag === "-n" || flag === "-L") perCall = Number(value());
      else if (flag === "-I") replace = value();
      else if (flag === "-i") replace = glued || "{}";
      else if (flag === "-d") delimiter = value().replace("\\n", "\n").replace("\\t", "\t").replace("\\0", "\0");
      else if (flag === "-0") delimiter = "\0";
      else if (flag === "-P") value();
      else if (flag === "-t") trace = true;
      else if (flag === "-r" || args[i] === "--no-run-if-empty") skipEmpty = true;
      else {
        io.write([err(`xargs: invalid option -- '${args[i].replace(/^-+/, "")}'\nTry 'xargs --help' for more information.`)]);
        return 1;
      }
    }
    if (Number.isNaN(perCall) || perCall < 0) {
      io.write([err(`xargs: invalid number for -n option`)]);
      return 1;
    }
    const command = i < args.length ? args.slice(i) : ["echo"];
    const input = io.in ? io.in.rest() : yield* io.interpreter.typed();
    const items =
      delimiter !== undefined ? input.replace(delimiter === "\n" ? /\n$/ : /\0$/, "").split(delimiter).filter((s) => s !== "" || delimiter !== "\n")
      : replace !== undefined ? input.split("\n").map((l) => l.trimStart()).filter(Boolean)
      : split(input);

    const calls: string[][] = [];
    if (replace !== undefined) for (const item of items) calls.push(command.map((w) => w.split(replace!).join(item)));
    else if (perCall > 0) for (let k = 0; k < items.length; k += perCall) calls.push([...command, ...items.slice(k, k + perCall)]);
    if (calls.length === 0 && replace === undefined && !(skipEmpty && items.length === 0)) calls.push([...command, ...items]);

    let failed = false;
    for (const argv of calls) {
      if (!session.findCommand(argv[0]) && !session.findProgram(argv[0]) && !["true", "false", "test", "["].includes(argv[0])) {
        io.write([err(`xargs: ${argv[0]}: No such file or directory`)]);
        return 127;
      }
      if (trace) io.write([info(argv.join(" "))]);
      const code = yield* io.interpreter.call(argv, { ...io, in: new Input("") }, { functions: false });
      if (code !== 0) failed = true;
    }
    return failed ? 123 : 0;
  },
};
