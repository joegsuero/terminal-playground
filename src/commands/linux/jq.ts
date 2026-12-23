/** jq: read, filter and change JSON. */
import { dump, Json, JsonError, JsonReader, parseJson, pieces, truthy } from "@/lib/jq/json";
import { ProgramError } from "@/lib/jq/parser";
import { compile, Compiled, Halt, JqError, textOf } from "@/lib/jq/run";
import type { ProcessIO, Running } from "@/lib/process";
import { rawText } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command, TerminalSegment } from "@/types/types";
import { err, info, text } from "./util";

const USAGE = `Usage:\tjq [OPTIONS] FILTER [FILES...]
\tjq [OPTIONS] --args FILTER [ARGUMENTS...]
\tjq [OPTIONS] --jsonargs FILTER [JSON_VALUES...]

jq is a tool for processing JSON inputs, applying the given filter to
its JSON text inputs and producing the filter's results as JSON on
standard output.`;

const LONG: Record<string, string> = {
  "null-input": "n", "raw-input": "R", slurp: "s", "compact-output": "c", "raw-output": "r", "join-output": "j", "ascii-output": "a",
  "sort-keys": "S", "color-output": "C", "monochrome-output": "M", "exit-status": "e", tab: "tab", "from-file": "f", help: "h", version: "V", "raw-output0": "raw-output0",
};
const COLORS = { key: "dir", string: "exec", other: undefined } as const;

/** Results between two moments when Ctrl+C and the screen get a turn. */
const BATCH = 500;

interface Options {
  flags: Set<string>;
  indent: number;
  variables: Record<string, Json>;
  /** What comes after --args or --jsonargs. */
  positional: Json[];
  program?: string;
  files: string[];
}

/** What is wrong with the command line. */
class UsageError extends Error {
  constructor(
    message: string,
    readonly hint = true
  ) {
    super(message);
  }
}
const HINT = "\nUse jq --help for help with command-line options,\nor see the jq manpage, or online docs  at https://jqlang.github.io/jq";

const read = (args: string[], fs: ShellSession): Options => {
  const o: Options = { flags: new Set(), indent: 2, variables: {}, positional: [], files: [] };
  let rest: "files" | "args" | "jsonargs" = "files";
  let onlyOperands = false;
  const named: Record<string, Json> = {};
  const json = (value: string, wrong: string): Json => {
    try {
      return parseJson(value);
    } catch (e) {
      if (e instanceof JsonError) throw new UsageError(wrong);
      throw e;
    }
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (onlyOperands || !a.startsWith("-") || a === "-") {
      if (o.program === undefined) o.program = a;
      else if (rest === "files") o.files.push(a);
      else o.positional.push(rest === "args" ? a : json(a, "invalid JSON text passed to --jsonargs"));
      continue;
    }
    const take = (n: number, form: string): string[] => {
      if (i + n >= args.length) throw new UsageError(`${a} takes ${form}`);
      i += n;
      return args.slice(i - n + 1, i + 1);
    };
    const content = (flag: string, name: string, file: string): string => {
      const found = fs.readForRedirect(file);
      if ("error" in found) throw new UsageError(`Bad JSON in --${flag} ${name} ${file}: Could not open ${file}: ${found.error}`, false);
      return found.content;
    };
    const name = a.replace(/^--/, "");
    if (a === "--") onlyOperands = true;
    else if (a === "--arg") {
      const [key, value] = take(2, "two parameters (e.g. --arg varname value)");
      named[key] ??= value;
    } else if (a === "--argjson") {
      const [key, value] = take(2, "two parameters (e.g. --argjson varname text)");
      named[key] ??= json(value, "invalid JSON text passed to --argjson");
    } else if (a === "--slurpfile" || a === "--rawfile") {
      const [key, file] = take(2, `two parameters (e.g. ${a} varname filename)`);
      const source = content(name, key, file);
      if (a === "--rawfile") named[key] ??= source;
      else {
        const reader = new JsonReader(source);
        const list: Json[] = [];
        for (let v = reader.read(); v !== undefined; v = reader.read()) list.push(v);
        named[key] ??= list;
      }
    } else if (a === "--args" || a === "--jsonargs") rest = name as "args";
    else if (a === "--indent") {
      const [n] = take(1, "one parameter");
      if (!/^[0-7]$/.test(n)) throw new UsageError("--indent takes a number between -1 and 7");
      o.indent = Number(n);
    } else if (a.startsWith("--")) {
      if (!Object.hasOwn(LONG, name)) throw new UsageError(name === "seq" ? `${a} is not available in the playground` : `Unknown option ${a}`);
      o.flags.add(LONG[name]);
    } else {
      for (const c of a.slice(1)) {
        if (!"nRscrjaSCMefhV".includes(c)) throw new UsageError(`Unknown option ${a}`);
        o.flags.add(c);
      }
    }
  }
  o.variables = { ...named, ARGS: new Map<string, Json>([["positional", o.positional], ["named", new Map(Object.entries(named))]]) };
  return o;
};

export const jq: Command = {
  name: "jq",
  description: "Read, filter and change JSON",
  execute: () => [],
  *run(args: string[], fs: ShellSession, io: ProcessIO): Running<number | void> {
    const wrong = (message: string, code = 2) => {
      io.write([err(message)]);
      return code;
    };
    let o: Options;
    try {
      o = read(args, fs);
    } catch (e) {
      if (e instanceof UsageError) return wrong(`jq: ${e.message}${e.hint ? HINT : ""}`);
      throw e;
    }
    const { flags } = o;
    if (flags.has("V")) {
      io.write(text("jq-1.7\n"));
      return;
    }
    if (flags.has("f") && o.program !== undefined) {
      // With -f the first word is the file that holds the program.
      const file = fs.readForRedirect(o.program);
      if ("error" in file) return wrong(`jq: Could not open ${o.program}: ${file.error}`);
      o.program = file.content;
    }
    if (o.program === undefined) {
      if (!io.in || flags.has("n")) return wrong(`${USAGE}\nUse jq --help for options and examples.`);
      o.program = ".";
    }

    let program: Compiled;
    try {
      program = compile(o.program, o.variables);
    } catch (e) {
      if (!(e instanceof ProgramError)) throw e;
      const problems = (e as { problems?: string[] }).problems ?? [e.message];
      return wrong([...problems.map((p) => `jq: error: ${p} at <top-level>, line 1:\n${o.program}`), `jq: ${problems.length} compile error${problems.length === 1 ? "" : "s"}`].join("\n"), 3);
    }

    // ---- Inputs, one after another through all the files ----
    const files: { name: string | null; content: string }[] = [];
    let missing = false;
    if (o.files.length === 0 && !flags.has("n")) files.push({ name: null, content: io.in ? io.in.rest() : yield* io.interpreter.typed() });
    else if (o.files.length === 0) files.push({ name: null, content: io.in?.rest() ?? "" });
    for (const name of o.files) {
      const file = fs.readForRedirect(name);
      if ("error" in file) {
        io.write([err(`jq: error: Could not open file ${name}: ${file.error}`)]);
        missing = true;
      } else files.push({ name, content: file.content });
    }
    let current: { name: string | null; reader: JsonReader; rows?: string[]; row: number } | null = null;
    const readValue = (): Json | undefined => {
      for (;;) {
        if (!current) {
          const file = files.shift();
          if (!file) return undefined;
          current = { name: file.name, reader: new JsonReader(file.content), row: 0, ...(flags.has("R") && { rows: file.content.match(/[^\n]*\n|[^\n]+$/g) ?? [] }) };
        }
        const value = current.rows ? current.rows[current.row++]?.replace(/\n$/, "") : current.reader.read();
        if (value !== undefined) return value;
        if (files.length === 0) return undefined;
        current = null;
      }
    };
    // --stream: the leaves of each value, one by one.
    const leaves = flags.has("stream") ? compile("tostream") : null;
    const waiting: Json[] = [];
    const nextValue = (): Json | undefined => {
      if (!leaves) return readValue();
      if (waiting.length === 0) {
        const value = readValue();
        if (value !== undefined) waiting.push(...leaves.run(value, outside));
      }
      return waiting.shift();
    };
    let started = false;
    const place = () => (!started ? "<unknown>" : `${current?.name ?? "<stdin>"}:${current?.rows ? current.row : current?.reader.lines ?? 0}`);

    let slurped = false;
    const next = (): Json | undefined => {
      started = true;
      if (!flags.has("s")) return nextValue();
      if (slurped) return undefined;
      slurped = true;
      if (flags.has("R")) return files.splice(0).map((f) => f.content).join("");
      const all: Json[] = [];
      for (let v = nextValue(); v !== undefined; v = nextValue()) all.push(v);
      return all;
    };

    // ---- Output ----
    const indent = flags.has("c") || o.indent === 0 ? undefined : flags.has("tab") ? "\t" : " ".repeat(o.indent);
    const style = { indent, sortKeys: flags.has("S"), ascii: flags.has("a") };
    const raw = flags.has("r") || flags.has("j") || flags.has("raw-output0");
    const end = flags.has("j") ? "" : flags.has("raw-output0") ? "\0" : "\n";
    const show = (value: Json) => {
      if (raw && typeof value === "string") return io.write([rawText((flags.has("a") ? dump(value, style).slice(1, -1) : value) + end)]);
      const parts = pieces(value, style);
      const content = parts.map(([t]) => t).join("") + end;
      const segments: TerminalSegment[] = [...parts.map(([t, paint]) => ({ text: t, color: COLORS[paint] })), { text: end }];
      io.write([flags.has("M") ? rawText(content) : { ...rawText(content), segments: segments.filter((s) => s.text !== "") }]);
    };

    const outside = { next, stderr: (t: string) => io.write([info(t.replace(/\n$/, ""))]), env: fs.envVars, file: () => (started ? current?.name ?? null : null), line: () => current?.reader.lines ?? 0 };
    let last: Json | undefined;
    let status = 0;
    let shown = 0;
    try {
      for (let input = flags.has("n") ? null : next(); input !== undefined; input = flags.has("n") ? undefined : next()) {
        try {
          for (const value of program.run(input, outside)) {
            last = value;
            status = 0;
            show(value);
            if (++shown % BATCH === 0) yield { wait: 0 };
          }
        } catch (e) {
          if (e instanceof RangeError) throw new ProgramError("the program calls itself too many times");
          if (!(e instanceof JqError)) throw e;
          status = 5;
          io.write([err(`jq: error (at ${place()})${typeof e.value === "string" ? `: ${e.value}` : ` (not a string): ${dump(e.value)}`}`)]);
        }
      }
    } catch (e) {
      if (e instanceof JsonError) return wrong(`jq: parse error: ${e.message}`, 5);
      if (e instanceof ProgramError) return wrong(`jq: error: ${e.message}`, 5);
      if (!(e instanceof Halt)) throw e;
      if (e.message !== undefined) io.write([{ ...rawText(typeof e.message === "string" ? e.message : `${textOf(e.message)}\n`, "error"), info: true }]);
      return e.code;
    }
    if (status !== 0) return status;
    if (missing) return 2;
    if (flags.has("e")) return last === undefined ? 4 : truthy(last) ? 0 : 1;
  },
};
