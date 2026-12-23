/** The stream editor: its commands, with addresses, { } and labels to jump to. */
import { Command, TerminalLine } from "@/types/types";
import { toBytes } from "@/lib/bytes";
import { unescape } from "@/lib/format";
import { posixRegex } from "@/lib/regex";
import { badFlag, CommandFs, err, parseFlags, text } from "./util";

type Address = { line: number } | { last: true } | { regex: RegExp } | { first: number; step: number } | { plus: number };

interface Step {
  from?: Address;
  to?: Address;
  negate: boolean;
  name: string;
  regex?: RegExp;
  text?: string;
  print?: boolean;
  /** s///3: replace only the third match (and those after it, with g). */
  nth?: number;
  all?: boolean;
  file?: string;
  map?: Map<string, string>;
  body?: Step[];
  /** Where to go: the end of a block that does not apply, or a label. */
  jump?: number;
  label?: string;
  /** Exit status of q and Q. */
  code?: number;
  /** Whether a from,to range is open. */
  open?: boolean;
  closes?: number;
}

class SedError extends Error {}

const parseScript = (src: string, extended: boolean): Step[] => {
  let i = 0;
  const fail = (message: string, at = Math.min(i + 1, src.length)): never => {
    throw new SedError(`-e expression #1, char ${at}: ${message}`);
  };
  const blanks = () => {
    while (/[ \t]/.test(src[i] ?? "")) i++;
  };
  /** Text up to the next delimiter that is not escaped or inside [ ]. */
  const upTo = (delimiter: string, what: string, pattern = true): string => {
    let out = "";
    let set = false;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "\\" && i + 1 < src.length) {
        out += src[i + 1] === delimiter ? delimiter : c + src[i + 1];
        i++;
      } else if (c === delimiter && !set) {
        i++;
        return out;
      } else {
        if (c === "[" && pattern) set = src.indexOf("]", i + 2) > 0;
        else if (c === "]") set = false;
        out += c;
      }
    }
    return fail(what);
  };
  const compile = (pattern: string, flags = "") => {
    // An empty one is the last one used.
    if (pattern === "") return undefined;
    try {
      return posixRegex(pattern, { extended, flags });
    } catch (e) {
      return fail((e as Error).message);
    }
  };
  const address = (second = false): Address | undefined => {
    const n = src.slice(i).match(/^(\d+)(?:~(\d+))?/);
    if (n) {
      i += n[0].length;
      return n[2] !== undefined ? { first: Number(n[1]), step: Number(n[2]) } : { line: Number(n[1]) };
    }
    if (second && src[i] === "+") {
      const plus = src.slice(i).match(/^\+(\d+)/);
      if (plus) i += plus[0].length;
      return plus ? { plus: Number(plus[1]) } : fail("unexpected `,'");
    }
    if (src[i] === "$") {
      i++;
      return { last: true };
    }
    if (src[i] === "/" || (src[i] === "\\" && src[i + 1])) {
      if (src[i] === "\\") i++;
      const delimiter = src[i++];
      const pattern = upTo(delimiter, "unterminated address regex");
      const flags = src[i] === "I" ? (i++, "i") : "";
      return { regex: compile(pattern, flags) };
    }
    return undefined;
  };

  const steps = (nested: boolean): Step[] => {
    const list: Step[] = [];
    for (;;) {
      while (/[\s;]/.test(src[i] ?? "")) i++;
      if (i >= src.length) return nested ? fail("unmatched `{'", 0) : list;
      if (src[i] === "}") {
        if (!nested) fail("unexpected `}'");
        i++;
        return list;
      }
      if (src[i] === "#") {
        while (i < src.length && src[i] !== "\n") i++;
        continue;
      }
      const step: Step = { from: address(), negate: false, name: "" };
      blanks();
      if (step.from && src[i] === ",") {
        i++;
        blanks();
        step.to = address(true) ?? fail("unexpected `,'");
        blanks();
      }
      while (src[i] === "!") {
        step.negate = true;
        i++;
        blanks();
      }
      step.name = src[i++] ?? fail("missing command");
      switch (step.name) {
        case "{":
          step.body = steps(true);
          break;
        case "s": {
          const delimiter = src[i++];
          if (!delimiter) fail("unterminated `s' command");
          const pattern = upTo(delimiter, "unterminated `s' command");
          step.text = upTo(delimiter, "unterminated `s' command", false);
          const flags = src.slice(i).match(/^[gpiI\d]*/)![0];
          i += flags.length;
          step.all = flags.includes("g");
          step.print = flags.includes("p");
          step.nth = Number(flags.match(/\d+/)?.[0] ?? 1);
          step.regex = compile(pattern, /i/i.test(flags) ? "gi" : "g");
          blanks();
          if (src[i] === "w") {
            i++;
            blanks();
            step.file = src.slice(i).match(/^[^\n]*/)![0];
            i += step.file.length;
          } else if (src[i] !== undefined && !/[;\n}#]/.test(src[i])) fail("unknown option to `s'");
          break;
        }
        case "y": {
          const delimiter = src[i++];
          const from = [...unescape(upTo(delimiter, "unterminated `y' command", false))];
          const to = [...unescape(upTo(delimiter, "unterminated `y' command", false))];
          if (from.length !== to.length) fail("strings for `y' command are different lengths");
          step.map = new Map(from.map((c, n) => [c, to[n]]));
          break;
        }
        case "a":
        case "i":
        case "c": {
          blanks();
          if (src[i] === "\\") i++;
          if (src[i] === "\n") i++;
          else blanks();
          const body = src.slice(i).match(/^(?:\\[^]|[^\n])*/)![0];
          if (body === "") fail(`expected \\ after \`a', \`c' or \`i'`);
          i += body.length;
          step.text = body.replace(/\\([^])/g, (_, c) => ({ n: "\n", t: "\t" })[c as string] ?? c);
          break;
        }
        case ":":
          if (step.from) fail(": doesn't want any addresses");
        // falls through
        case "b": case "t": case "T":
          step.label = src.slice(i).match(step.name === ":" ? /^[ \t]*([^\n;]*)/ : /^[ \t]*([^\n;}]*)/)![0];
          i += step.label.length;
          step.label = step.label.trim();
          if (step.name === ":" && step.label === "") fail('":" lacks a label');
          break;
        case "r": case "w":
          blanks();
          step.file = src.slice(i).match(/^[^\n]*/)![0];
          i += step.file.length;
          if (step.file === "") fail("missing filename in r/R/w/W commands");
          break;
        case "p": case "d": case "D": case "q": case "Q": case "=": case "n": case "N": case "G": case "g": case "h": case "H": case "x": case "P": case "l": case "z":
          if (step.name === "q" || step.name === "Q" || step.name === "l") {
            const code = src.slice(i).match(/^\s*(\d*)/)!;
            i += code[0].length;
            step.code = Number(code[1] || 0);
          }
          blanks();
          if (src[i] !== undefined && !/[;\n}#]/.test(src[i])) fail("extra characters after command");
          break;
        default:
          i--;
          fail(`unknown command: \`${step.name}'`);
      }
      list.push(step);
    }
  };
  return steps(false);
};

/** Fill \1, & and \U...\E in the replacement of an s command. */
const replacement = (template: string, match: string[]): string => {
  let mode = "";
  let once = "";
  let out = "";
  const add = (s: string) => {
    if (mode) s = mode === "U" ? s.toUpperCase() : s.toLowerCase();
    if (once && s) {
      s = (once === "u" ? s[0].toUpperCase() : s[0].toLowerCase()) + s.slice(1);
      once = "";
    }
    out += s;
  };
  for (let i = 0; i < template.length; i++) {
    const c = template[i];
    if (c === "&") add(match[0]);
    else if (c !== "\\") add(c);
    else {
      const next = template[++i] ?? "\\";
      if (/\d/.test(next)) add(match[Number(next)] ?? "");
      else if (next === "U" || next === "L") mode = next;
      else if (next === "E") mode = "";
      else if (next === "u" || next === "l") once = next;
      else if (next === "n" || next === "t") add(next === "n" ? "\n" : "\t");
      else add(next);
    }
  }
  return out;
};

/** The blocks taken apart into one list, so that a jump is a place in it. */
const flatten = (steps: Step[]): Step[] => {
  const list: Step[] = [];
  const add = (some: Step[]) => {
    for (const s of some) {
      list.push(s);
      if (!s.body) continue;
      add(s.body);
      s.jump = list.length;
    }
  };
  add(steps);
  for (const s of list) if ("btT".includes(s.name)) {
    s.jump = s.label === "" ? list.length : list.findIndex((x) => x.name === ":" && x.label === s.label);
    if (s.jump < 0) throw new SedError(`can't find label for jump to \`${s.label}'`);
  }
  return list;
};

/** How `l` shows a line: what cannot be seen as escapes, cut every 69 characters. */
const plainly = (line: string): string => {
  const parts = Array.from(line, (c) => {
    const known = ({ "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r", "\b": "\\b", "\f": "\\f", "\v": "\\v", "\x07": "\\a" } as Record<string, string>)[c];
    return known ?? (c < " " || c > "~" ? Array.from(toBytes(c), (b) => `\\${b.toString(8).padStart(3, "0")}`).join("") : c);
  });
  let row = "";
  let out = "";
  for (const p of parts) {
    if (row.length + p.length > 69) {
      out += `${row}\\\n`;
      row = "";
    }
    row += p;
  }
  return `${out + row}$`;
};

/** More steps than this in one text, and the script goes round for ever. */
const MOST_STEPS = 2_000_000;

interface Files {
  read(name: string): string;
  write(name: string, line: string): void;
}
const runScript = (steps: Step[], content: string, options: { quiet: boolean; end: string }, files: Files): { output: string; quit: boolean; code: number } => {
  const { quiet, end } = options;
  const unended = content !== "" && !content.endsWith(end);
  const rows = content === "" ? [] : (unended ? content : content.slice(0, -1)).split(end);
  let output = "";
  let hold = "";
  let at = 0;
  let quit = false;
  let code = 0;
  let space = "";
  let last = /^/;
  let count = 0;
  /** D: the next round starts with what is left, without reading. */
  let kept = false;

  const using = (regex: RegExp | undefined) => (last = regex ?? last);
  const matches = (a: Address): boolean => {
    if ("line" in a) return at === a.line;
    if ("last" in a) return at === rows.length;
    if ("regex" in a) {
      const regex = using(a.regex);
      regex.lastIndex = 0;
      return regex.test(space);
    }
    if ("step" in a) return a.step === 0 ? at === a.first : at >= a.first && (at - a.first) % a.step === 0;
    return false;
  };
  const applies = (s: Step): boolean => {
    if (!s.from) return true;
    if (!s.to) return matches(s.from) !== s.negate;
    // 0,/re/ may end on the first line.
    if ("line" in s.from && s.from.line === 0 && at === 1 && s.open === undefined) s.open = true;
    let inside = false;
    if (s.open) {
      inside = true;
      const { to } = s;
      if ("line" in to || "plus" in to ? at >= s.closes! : matches(to)) s.open = false;
      if ("line" in to && at > s.closes!) inside = matches(s.from);
    } else if (matches(s.from)) {
      inside = true;
      s.closes = "line" in s.to ? s.to.line : "plus" in s.to ? at + s.to.plus : 0;
      s.open = "line" in s.to || "plus" in s.to ? s.closes > at : true;
    }
    return inside !== s.negate;
  };
  const emit = (l: string) => {
    output += l + end;
  };

  while ((at < rows.length || kept) && !quit) {
    if (!kept) space = rows[at++];
    kept = false;
    let after = "";
    let deleted = false;
    let changedSince = false;
    let pc = 0;
    while (pc < steps.length) {
      if (++count > MOST_STEPS) throw new SedError("the script goes round for ever: the playground stops it");
      const s = steps[pc++];
      if (s.name === ":") continue;
      if (!applies(s)) {
        if (s.body) pc = s.jump!;
        continue;
      }
      if (s.name === "s") {
        let n = 0;
        let changed = false;
        const wanted = using(s.regex);
        const regex = wanted.global ? wanted : new RegExp(wanted.source, `${wanted.flags}g`);
        regex.lastIndex = 0;
        space = space.replace(regex, (...args) => {
          n++;
          if (n < s.nth! || (n > s.nth! && !s.all)) return args[0];
          changed = true;
          return replacement(s.text!, args.filter((a) => typeof a !== "number").slice(0, -1).map((a) => a ?? "") as string[]);
        });
        if (changed) changedSince = true;
        if (changed && s.print) emit(space);
        if (changed && s.file) {
          if (s.file === "/dev/stdout") emit(space);
          else files.write(s.file, space);
        }
      } else if (s.name === "y") space = [...space].map((c) => s.map!.get(c) ?? c).join("");
      else if (s.name === "p") emit(space);
      else if (s.name === "P") emit(space.split("\n")[0]);
      else if (s.name === "l") output += `${plainly(space)}\n`;
      else if (s.name === "=") output += `${at}\n`;
      else if (s.name === "b") pc = s.jump!;
      else if (s.name === "t" || s.name === "T") {
        if (changedSince === (s.name === "t")) pc = s.jump!;
        changedSince = false;
      } else if (s.name === "d" || (s.name === "D" && !space.includes("\n"))) deleted = true;
      else if (s.name === "D") {
        space = space.slice(space.indexOf("\n") + 1);
        deleted = kept = true;
      } else if (s.name === "q" || s.name === "Q") {
        quit = true;
        code = s.code ?? 0;
        deleted = s.name === "Q";
        break;
      } else if (s.name === "a") after += `${s.text}\n`;
      else if (s.name === "i") output += `${s.text}\n`;
      else if (s.name === "r") after += files.read(s.file!);
      else if (s.name === "w") {
        if (s.file === "/dev/stdout") emit(space);
        else files.write(s.file!, space);
      } else if (s.name === "c") {
        if (!s.to || !s.open) output += `${s.text}\n`;
        deleted = true;
      } else if (s.name === "z") space = "";
      else if (s.name === "n" || s.name === "N") {
        // With no more lines it stops here, and prints what it has.
        if (at >= rows.length) break;
        if (s.name === "N") space += `\n${rows[at++]}`;
        else {
          if (!quiet) emit(space);
          space = rows[at++];
        }
      } else if (s.name === "h") hold = space;
      else if (s.name === "H") hold += `\n${space}`;
      else if (s.name === "g") space = hold;
      else if (s.name === "G") space += `\n${hold}`;
      else if (s.name === "x") [space, hold] = [hold, space];
      if (deleted) break;
    }
    if (!deleted && !quiet) emit(space);
    output += after;
  }
  // A file without a line break at the end keeps it that way.
  return { output: unended && !quit && output.endsWith(end) ? output.slice(0, -1) : output, quit, code };
};

export const sed: Command = {
  name: "sed",
  description: "Edit text as it goes by",
  readsKeyboard: (args) => {
    const f = parseFlags(args.filter((a) => !a.startsWith("-i")), { value: "ef" });
    return f.operands.length === (f.get("e", "f") === undefined ? 1 : 0);
  },
  execute: (args, fs: CommandFs, _history, stdin) => {
    // -i may carry a suffix for the backup, glued to it.
    const inPlace = args.find((a) => /^-[nErs]*i/.test(a) || a.startsWith("--in-place"));
    const suffix = inPlace?.startsWith("--") ? inPlace.split("=")[1] ?? "" : inPlace?.replace(/^-[nErs]*i/, "") ?? "";
    const rest = args.flatMap((a) => (a !== inPlace ? [a] : /^-[nErs]+i/.test(a) ? [a.replace(/i.*$/, "")] : []));
    const f = parseFlags(rest, { bool: "nErsuz", value: "ef", long: ["quiet", "silent", "version", "regexp-extended", "separate", "unbuffered", "null-data", "posix", "debug", "sandbox"], longValue: ["expression", "file"] });
    const status = (code: number, message: string) => {
      fs.status = code;
      return [err(`sed: ${message}`)];
    };
    if (args.includes("--version")) return text("sed (GNU sed) 4.9\n");
    if (f.unknown) return [badFlag("sed", f.unknown)];
    const operands = [...f.operands];
    const scripts = f.all("e", "expression");
    for (const name of f.all("f", "file")) {
      const file = fs.readForRedirect(name);
      if ("error" in file) return status(1, `couldn't open file ${name}: ${file.error}`);
      scripts.push(file.content);
    }
    if (scripts.length === 0) {
      const first = operands.shift();
      if (first === undefined) return [err("Usage: sed [OPTION]... {script-only-if-no-other-script} [input-file]...")];
      scripts.push(first);
    }
    const load = () => flatten(parseScript(scripts.join("\n"), f.has("E", "r", "regexp-extended")));
    try {
      load();
    } catch (e) {
      if (!(e instanceof SedError)) throw e;
      return status(1, e.message);
    }

    const options = { quiet: f.has("n", "quiet", "silent"), end: f.has("z", "null-data") ? "\0" : "\n" };
    const problems: TerminalLine[] = [];
    const written = new Map<string, string>();
    const files: Files = {
      write: (file, line) => written.set(file, (written.get(file) ?? "") + line + "\n"),
      // A file that is not there is not an error.
      read: (name) => {
        const file = fs.readForRedirect(name);
        return "error" in file ? "" : file.content;
      },
    };
    const run = (content: string): ReturnType<typeof runScript> => runScript(load(), content, options, files);
    const inputs: { name: string; content: string }[] = [];
    for (const name of operands.length > 0 ? operands : ["-"]) {
      if (name === "-") inputs.push({ name, content: stdin ?? "" });
      else {
        const file = fs.readForRedirect(name);
        if ("error" in file) {
          problems.push(err(file.error === "Is a directory" ? (inPlace ? `sed: couldn't edit ${name}: not a regular file` : `sed: read error on ${name}: ${file.error}`) : `sed: can't read ${name}: ${file.error}`));
          fs.status = 2;
        } else inputs.push({ name, content: file.content });
      }
    }

    let output = "";
    try {
    if (inPlace) {
      if (operands.length === 0) return status(1, "no input files");
      for (const { name, content } of inputs) {
        const problem = fs.openForWrite(name, true);
        if (problem) {
          problems.push(err(`sed: couldn't open file ${name}: ${problem}`));
          fs.status = 4;
          continue;
        }
        if (suffix) fs.createFile(suffix.includes("*") ? suffix.replace("*", name) : name + suffix, content);
        const { output } = run(content);
        const entry = fs.getEntry(name);
        const { permissions } = fs.getFile(name)!;
        // The result is a new file with that name: what other names lead to stays as it was.
        if (entry?.type === "link" || entry?.inode !== undefined) fs.removeItem(name);
        fs.createFile(name, output);
        fs.setPermissions(name, permissions);
      }
    } else {
      // Without -i or -s the files are one long text: line numbers go on.
      for (const content of f.has("s", "separate") ? inputs.map((i) => i.content) : [inputs.map((i) => i.content).join("")]) {
        const result = run(content);
        output += result.output;
        if (result.code) fs.status = result.code;
        if (result.quit) break;
      }
    }
    } catch (e) {
      if (!(e instanceof SedError)) throw e;
      return status(1, e.message);
    }
    for (const [file, content] of written) {
      if (!fs.openForWrite(file, false)) fs.createFile(file, content);
    }
    return [...problems, ...text(output)];
  },
};
