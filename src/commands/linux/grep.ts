import { Command, TerminalLine, TerminalSegment } from "@/types/types";
import type { FileSystemItem } from "@/lib/vfs";
import { globRegex } from "@/lib/glob";
import { escapeRegex, posixRegex } from "@/lib/regex";
import { badFlag, CommandFs, err, joinPath, linesOf, out, parseFlags, ParsedFlags } from "./util";

const LONG: Record<string, string> = {
  "ignore-case": "i", "invert-match": "v", "line-number": "n", count: "c", "files-with-matches": "l", "files-without-match": "L",
  "only-matching": "o", "word-regexp": "w", "line-regexp": "x", quiet: "q", silent: "q", recursive: "r", "with-filename": "H",
  "no-filename": "h", "extended-regexp": "E", "fixed-strings": "F", "perl-regexp": "P", "no-messages": "s",
};
const LONG_VALUE: Record<string, string> = { regexp: "e", file: "f", "max-count": "m", "after-context": "A", "before-context": "B", context: "C" };

const options = (args: string[]): ParsedFlags =>
  parseFlags(
    args.map((a) => {
      const [name, value] = a.replace(/^--/, "").split(/=(.*)/s);
      if (!a.startsWith("--") || a === "--") return /^-\d+$/.test(a) ? `-C${a.slice(1)}` : a;
      return LONG[name] ? `-${LONG[name]}` : LONG_VALUE[name] && value !== undefined ? `-${LONG_VALUE[name]}${value}` : a;
    }),
    { bool: "ivnclLowxqrRHhEFPsGaIU", value: "efmABC", long: ["color", "colour"], longValue: ["include", "exclude", "exclude-dir", ...Object.keys(LONG_VALUE)] }
  );

const hasPattern = (f: ParsedFlags) => f.get("e", "regexp") !== undefined || f.get("f", "file") !== undefined;

export const grep: Command = {
  name: "grep",
  description: "Find the lines that match a pattern",
  readsKeyboard: (args) => {
    const f = options(args);
    return f.operands.length === (hasPattern(f) ? 0 : 1) && !f.has("r", "R");
  },
  execute: (args, fs: CommandFs, _history, stdin) => {
    const f = options(args);
    const fail = (message: string) => {
      fs.status = 2;
      return [err(message)];
    };
    if (f.unknown) {
      fs.status = 2;
      return [badFlag("grep", f.unknown)];
    }
    const operands = [...f.operands];
    const patterns = f.all("e", "regexp").flatMap((p) => p.split("\n"));
    for (const name of f.all("f", "file")) {
      const file = fs.readForRedirect(name);
      if ("error" in file) return fail(`grep: ${name}: ${file.error}`);
      patterns.push(...linesOf(file.content));
    }
    if (!hasPattern(f)) {
      const first = operands.shift();
      if (first === undefined) return fail("Usage: grep [OPTION]... PATTERNS [FILE]...\nTry 'grep --help' for more information.");
      patterns.push(...first.split("\n"));
    }

    let regex: RegExp;
    try {
      const flags = f.has("i") ? "gi" : "g";
      const sources = patterns.map((p) => {
        const source = f.has("F") ? escapeRegex(p) : f.has("P") ? p : posixRegex(p, { extended: f.has("E") }).source;
        return f.has("x") ? `^(?:${source})$` : f.has("w") ? `(?<!\\w)(?:${source})(?!\\w)` : source;
      });
      regex = new RegExp(sources.map((s) => (sources.length > 1 ? `(?:${s})` : s)).join("|"), flags);
    } catch (e) {
      return fail(`grep: ${(e as Error).message}`);
    }

    // ---- Which files ----
    const problems: TerminalLine[] = [];
    const inputs: { name: string; content: string }[] = [];
    const recursive = f.has("r", "R");
    const problem = (message: string) => {
      fs.status = 2;
      if (!f.has("s")) problems.push(err(message));
    };
    const matches = (globs: string[], name: string) => globs.some((g) => globRegex(g).test(name));
    const wanted = (name: string) => (f.all("include").length === 0 || matches(f.all("include"), name)) && !matches(f.all("exclude"), name);
    const walk = (path: string) => {
      for (const item of [...fs.getDirectory(path)].sort((a: FileSystemItem, b: FileSystemItem) => a.name.localeCompare(b.name))) {
        const child = path === "." && operands.length === 0 ? item.name : joinPath(path, item.name);
        if (item.type === "directory") {
          if (!matches(f.all("exclude-dir"), item.name)) walk(child);
        } else if (wanted(item.name)) read(child);
      }
    };
    const read = (name: string) => {
      const file = fs.readForRedirect(name);
      if ("error" in file) problem(`grep: ${name}: ${file.error}`);
      else inputs.push({ name, content: file.content });
    };
    if (operands.length === 0 && recursive) walk(".");
    else if (operands.length === 0) inputs.push({ name: "(standard input)", content: stdin ?? "" });
    for (const name of operands) {
      if (name === "-") inputs.push({ name: "(standard input)", content: stdin ?? "" });
      else if (fs.isDirectory(name)) {
        if (recursive) walk(name.replace(/(.)\/+$/, "$1"));
        else problems.push(err(`grep: ${name}: Is a directory`));
      } else read(name);
    }

    // ---- Search ----
    const showName = (operands.length > 1 || recursive || f.has("H")) && !f.has("h");
    const context = Number(f.get("C", "context") ?? 0);
    const after = Number(f.get("A", "after-context") ?? context);
    const before = Number(f.get("B", "before-context") ?? context);
    const limit = Number(f.get("m", "max-count") ?? Infinity);
    const results: TerminalLine[] = [];
    let found = false;

    for (const { name, content } of inputs) {
      const rows = linesOf(content);
      const hits: number[] = [];
      for (let i = 0; i < rows.length && hits.length < limit; i++) {
        regex.lastIndex = 0;
        if (regex.test(rows[i]) !== f.has("v")) hits.push(i);
      }
      if (f.has("L") ? hits.length === 0 : hits.length > 0) found = true;
      if (f.has("q")) continue;
      if (f.has("l") || f.has("L")) {
        if (hits.length > 0 === f.has("l")) results.push(out(name));
        continue;
      }
      if (f.has("c")) {
        results.push(out((showName ? `${name}:` : "") + hits.length));
        continue;
      }

      const print = (i: number, sign: ":" | "-") => {
        const prefix: TerminalSegment[] = [];
        if (showName) prefix.push({ text: name, color: "file" }, { text: sign, color: "separator" });
        if (f.has("n")) prefix.push({ text: String(i + 1), color: "number" }, { text: sign, color: "separator" });
        const add = (segments: TerminalSegment[]) => {
          const all = [...prefix, ...segments];
          results.push(out(all.map((s) => s.text).join(""), all));
        };
        const spans = sign === ":" && !f.has("v") ? [...rows[i].matchAll(regex)].filter((m) => m[0] !== "") : [];
        if (f.has("o")) {
          for (const m of spans) add([{ text: m[0], color: "match" }]);
          return;
        }
        const segments: TerminalSegment[] = [];
        let at = 0;
        for (const m of spans) {
          segments.push({ text: rows[i].slice(at, m.index) }, { text: m[0], color: "match" });
          at = m.index! + m[0].length;
        }
        add([...segments, { text: rows[i].slice(at) }]);
      };

      if (after + before === 0) hits.forEach((i) => print(i, ":"));
      else {
        const hit = new Set(hits);
        const shown = new Set(hits.flatMap((i) => Array.from({ length: before + after + 1 }, (_, k) => i - before + k)).filter((i) => i >= 0 && i < rows.length));
        let previous: number | undefined;
        for (const i of [...shown].sort((a, b) => a - b)) {
          if (results.length > 0 && previous !== i - 1) results.push(out("--", [{ text: "--", color: "separator" }]));
          print(i, hit.has(i) ? ":" : "-");
          previous = i;
        }
      }
    }
    // 0: found, 1: not found, 2: something could not be read.
    if (fs.status === undefined || (found && f.has("q"))) fs.status = found ? 0 : 1;
    return [...problems, ...results];
  },
};
