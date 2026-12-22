/** bc: a calculator that reads lines. */
import { Bc } from "@/lib/bc";
import type { ProcessIO, Running } from "@/lib/process";
import { rawText } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { err, flagProblem, lines, parseFlags } from "./util";

const WELCOME = `bc 1.07.1
Copyright 1991-1994, 1997, 1998, 2000, 2004, 2006, 2008, 2012-2017 Free Software Foundation, Inc.
This is free software with ABSOLUTELY NO WARRANTY.
For details type \`warranty'. `;

export const bc: Command = {
  name: "bc",
  description: "Calculate, with as many digits as you want",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { bool: "lqswiv", long: ["mathlib", "quiet", "standard", "warn", "interactive", "version"] });
    const problem = flagProblem("bc", f);
    if (problem) {
      io.write([problem]);
      return 1;
    }
    if (f.has("v", "version")) return void io.write(lines(WELCOME.split("\n").slice(0, 2)));
    const calculator = new Bc(f.has("l", "mathlib"));
    /** Returns whether it was told to stop. */
    const feed = (line: string): boolean => {
      const { output, over } = calculator.feed(line);
      for (const o of output) io.write([o.error ? { ...err(o.text.replace(/\n$/, "")), info: true } : rawText(o.text)]);
      return over;
    };
    for (const name of f.operands) {
      const file = session.readForRedirect(name);
      if ("error" in file) {
        io.write([err(`File ${name} is unavailable.`)]);
        return 1;
      }
      for (const line of file.content.match(/[^\n]*\n|[^\n]+$/g) ?? []) if (feed(line.endsWith("\n") ? line : `${line}\n`)) return;
    }
    if (io.in) {
      for (let line = io.in.line(); line !== null; line = io.in.line()) if (feed(`${line}\n`)) return;
      return;
    }
    if (!f.has("q", "quiet")) io.write(lines([WELCOME]));
    for (;;) {
      const line = yield { ask: { prompt: "" } };
      if (line === null || line === undefined || feed(`${line}\n`)) return;
    }
  },
};
