import { Command } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import { Input } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { unescape } from "@/lib/format";
import { err, info } from "./util";

/** Split like xargs: at blanks and line breaks, minding quotes and backslashes. */
const split = (text: string): string[] => (text.match(/(?:"[^"\n]*"|'[^'\n]*'|\\[^]|[^\s"'\\])+/g) ?? []).map((w) => w.replace(/"([^"]*)"|'([^']*)'|\\([^])/g, (_, a, b, c) => a ?? b ?? c));

const LONG: Record<string, string> = { "max-args": "n", "max-lines": "L", replace: "i", delimiter: "d", eof: "E", null: "0", "max-procs": "P", verbose: "t", "no-run-if-empty": "r", "max-chars": "s", "arg-file": "a", interactive: "p", exit: "x" };

export const xargs: Command = {
  name: "xargs",
  description: "Turn the input into arguments of a command",
  readsKeyboard: () => true,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    let perCall = 0;
    let perLine = 0;
    let most = Infinity;
    let replace: string | undefined;
    let delimiter: string | undefined;
    let source: string | undefined;
    let end: string | undefined;
    let trace = false;
    let ask = false;
    let skipEmpty = false;
    let i = 0;
    const wrong = (message: string) => {
      io.write([err(`xargs: ${message}\nTry 'xargs --help' for more information.`)]);
      return 1;
    };
    for (; i < args.length && args[i].startsWith("-") && args[i] !== "-"; i++) {
      if (args[i] === "--") {
        i++;
        break;
      }
      const long = args[i].startsWith("--");
      const [name, given] = long ? args[i].slice(2).split(/=(.*)/s) : [args[i][1], args[i].slice(2)];
      const flag = long ? LONG[name] : name;
      const value = () => given || args[++i];
      if (flag === undefined || !"nLIidE0Ptrsapx".includes(flag)) return wrong(long ? `unrecognized option '${args[i]}'` : `invalid option -- '${name}'`);
      // Letters without a value may go together: -0r.
      if (!long && "0trpx".includes(flag) && given) args = [...args.slice(0, i), `-${flag}`, `-${given}`, ...args.slice(i + 1)];
      if (flag === "i") replace = given || "{}";
      else if (flag === "0") delimiter = "\0";
      else if (flag === "t") trace = true;
      else if (flag === "p") ask = trace = true;
      else if (flag === "r") skipEmpty = true;
      else if (flag !== "x") {
        const v = value();
        if (v === undefined) return wrong(`option requires an argument -- '${flag}'`);
        if ("nLsP".includes(flag)) {
          if (!/^\d+$/.test(v)) return wrong(`invalid number "${v}" for -${flag} option`);
          if (Number(v) < 1 && flag !== "P") return wrong(`value ${v} for -${flag} option should be >= 1`);
        }
        // One at a time is what -I does already.
        if (flag === "n" && !(v === "1" && replace !== undefined)) [perCall, perLine, replace] = [Number(v), 0, undefined];
        else if (flag === "L") [perLine, perCall, replace] = [Number(v), 0, undefined];
        else if (flag === "I") [replace, perCall, perLine] = [v, 0, 0];
        else if (flag === "s") most = Number(v);
        else if (flag === "d") delimiter = unescape(v);
        else if (flag === "a") source = v;
        else if (flag === "E") end = v;
      }
    }
    const command = i < args.length ? args.slice(i) : ["echo"];
    let input: string;
    if (source !== undefined) {
      const file = session.readForRedirect(source);
      if ("error" in file) return wrong(`Cannot open input file ‘${source}’: ${file.error}`);
      input = file.content;
    } else input = io.in ? io.in.rest() : yield* io.interpreter.typed();
    const lone = delimiter === undefined && (input.match(/(?:"[^"\n]*"|'[^'\n]*'|\\[^]|[^\s"'\\])+|\s+|["']/g) ?? []).find((w) => w === '"' || w === "'");
    const items =
      delimiter !== undefined ? input.replace(delimiter === "\n" ? /\n$/ : /\0$/, "").split(delimiter).filter((s) => s !== "" || delimiter !== "\n")
      : replace !== undefined ? input.split("\n").map((l) => split(l.trimStart().replace(/ /g, "\\ ").replace(/(['"])([^'"]*)\1/g, (q) => q.replace(/\\ /g, " "))).join("")).filter(Boolean)
      : split(input);

    if (lone) {
      io.write([err(`xargs: unmatched ${lone === '"' ? "double" : "single"} quote; by default quotes are special to xargs unless you use the -0 option`)]);
      return 1;
    }
    if (end !== undefined && items.includes(end)) items.length = items.indexOf(end);

    const calls: string[][] = [];
    /** -s: as many arguments as fit in a line of that length. */
    const fitted = (list: string[]): string[][] => {
      const groups: string[][] = [[]];
      const size = (words: string[]) => [...command, ...words].reduce((n, w) => n + w.length + 1, 0);
      for (const item of list) {
        const group = groups[groups.length - 1];
        if (group.length > 0 && size([...group, item]) > most) groups.push([item]);
        else group.push(item);
      }
      return groups;
    };
    if (replace !== undefined) for (const item of items) calls.push(command.map((w) => w.split(replace!).join(item)));
    else if (perCall > 0) for (let k = 0; k < items.length; k += perCall) calls.push([...command, ...items.slice(k, k + perCall)]);
    else if (perLine > 0) {
      const rows = input.split("\n").filter((l) => l.trim() !== "").map(split);
      for (let k = 0; k < rows.length; k += perLine) calls.push([...command, ...rows.slice(k, k + perLine).flat()]);
    }
    if (calls.length === 0 && replace === undefined && !(skipEmpty && items.length === 0)) calls.push(...fitted(items).map((group) => [...command, ...group]));

    let failed = false;
    for (const argv of calls) {
      if (!session.isProgram(argv[0])) {
        io.write([err(`xargs: ${argv[0]}: No such file or directory`)]);
        return 127;
      }
      if (ask) {
        const answer = session.interactive ? yield { ask: { prompt: `${argv.join(" ")} ?...` } } : null;
        if (!/^\s*y/i.test(answer ?? "")) continue;
      } else if (trace) io.write([info(argv.join(" "))]);
      const code = yield* io.interpreter.call(argv, { ...io, in: new Input("") }, { functions: false });
      if (code === 255) {
        io.write([err(`xargs: ${argv[0]}: exited with status 255; aborting`)]);
        return 124;
      }
      if (code !== 0) failed = true;
    }
    return failed ? 123 : 0;
  },
};
