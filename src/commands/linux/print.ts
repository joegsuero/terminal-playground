/** Commands that print what they are told to. */
import { Command } from "@/types/types";
import { format, unescape } from "@/lib/format";
import { badFlag, err, info, lines, text } from "./util";

export const echo: Command = {
  name: "echo",
  description: "Print text",
  execute: (args) => {
    let newline = true;
    let escapes = false;
    let i = 0;
    for (; i < args.length && /^-[neE]+$/.test(args[i]); i++) {
      for (const c of args[i].slice(1)) {
        if (c === "n") newline = false;
        else escapes = c === "e";
      }
    }
    let content = args.slice(i).join(" ");
    if (escapes) {
      // \c ends the output there, line break included.
      const end = content.search(/\\c/);
      if (end >= 0) {
        content = content.slice(0, end);
        newline = false;
      }
      content = unescape(content, true);
    }
    return text(content + (newline ? "\n" : ""));
  },
};

export const printf: Command = {
  name: "printf",
  description: "Print text following a format",
  execute: ([template, ...args]) => {
    if (template === undefined) return [err("printf: usage: printf [-v var] format [arguments]")];
    const problems = new Set<string>();
    let used = 0;
    let content = "";
    // The format repeats until every argument is used.
    do {
      const before = used;
      content += format(unescape(template), () => args[used++], (arg) => problems.add(arg));
      if (used === before) break;
    } while (used < args.length);
    return [...[...problems].map((p) => err(`printf: ${p}: invalid number`)), ...text(content)];
  },
};

export const seq: Command = {
  name: "seq",
  description: "Print a sequence of numbers",
  execute: (args) => {
    let separator = "\n";
    let pad = false;
    const numbers: string[] = [];
    let template: string | undefined;
    for (let i = 0; i < args.length; i++) {
      const [flag, value] = args[i].startsWith("--") ? args[i].split(/=(.*)/s) : [args[i].slice(0, 2), args[i].slice(2)];
      if (flag === "-s" || flag === "--separator") separator = value || (args[++i] ?? "");
      else if (flag === "-f" || flag === "--format") template = value || (args[++i] ?? "");
      else if (flag === "-w" || flag === "--equal-width") pad = true;
      else if (/^-[^\d.]/.test(args[i])) return [badFlag("seq", args[i].startsWith("--") ? args[i] : args[i][1])];
      else numbers.push(args[i]);
    }
    if (numbers.length === 0) return [err("seq: missing operand\nTry 'seq --help' for more information.")];
    const bad = numbers.find((n) => n === "" || Number.isNaN(Number(n)));
    if (bad !== undefined) return [err(`seq: invalid floating point argument: ‘${bad}’\nTry 'seq --help' for more information.`)];
    if (numbers.length > 3) return [err(`seq: extra operand ‘${numbers[3]}’\nTry 'seq --help' for more information.`)];
    const first = numbers.length > 1 ? Number(numbers[0]) : 1;
    const step = numbers.length > 2 ? Number(numbers[1]) : 1;
    const last = Number(numbers[numbers.length - 1]);
    if (step === 0) return [err("seq: invalid Zero increment value: ‘0’\nTry 'seq --help' for more information.")];

    const count = Math.floor((last - first) / step + 1e-9) + 1;
    const LIMIT = 100_000;
    const decimals = Math.max(...numbers.map((n) => (n.split(".")[1] ?? "").length));
    const list = Array.from({ length: Math.max(0, Math.min(count, LIMIT)) }, (_, i) => (first + i * step).toFixed(decimals));
    const width = pad ? Math.max(0, ...list.map((n) => n.length)) : 0;
    if (template !== undefined && !/^([^%]|%%)*%[-+ 0#']*\d*(\.\d*)?[efgaEFGA]([^%]|%%)*$/.test(template)) return [err(`seq: format ‘${template}’ ${template.includes("%") ? `has unknown %${template.match(/%[-+ 0#']*\d*(?:\.\d*)?(.?)/)![1]} directive` : "has no % directive"}`)];
    const shown = list.map((n) => (template !== undefined ? format(template, () => n) : n.startsWith("-") ? `-${n.slice(1).padStart(width - 1, "0")}` : n.padStart(width, "0")));
    return [...lines(shown.length ? [shown.join(separator)] : []), ...(count > LIMIT ? [info(`seq: stopped after ${LIMIT} numbers`)] : [])];
  },
};
