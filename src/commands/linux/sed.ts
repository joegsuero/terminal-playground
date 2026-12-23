/** The stream editor: s, p, d, q, a, i, c, y, = and n, with addresses and { }. */
import { Command, TerminalLine } from "@/types/types";
import { unescape } from "@/lib/format";
import { posixRegex } from "@/lib/regex";
import { badFlag, CommandFs, err, linesOf, parseFlags, text } from "./util";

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
  /** Whether a from,to range is open. */
  open?: boolean;
  closes?: number;
}

class SedError extends Error {}

const parseScript = (src: string, extended: boolean): Step[] => {
  let i = 0;
  const fail = (message: string): never => {
    throw new SedError(`-e expression #1, char ${Math.min(i + 1, src.length)}: ${message}`);
  };
  const blanks = () => {
    while (/[ \t]/.test(src[i] ?? "")) i++;
  };
  /** Text up to the next delimiter that is not escaped or inside [ ]. */
  const upTo = (delimiter: string, what: string): string => {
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
        if (c === "[") set = src.indexOf("]", i + 2) > 0;
        else if (c === "]") set = false;
        out += c;
      }
    }
    return fail(what);
  };
  const compile = (pattern: string, flags = "") => {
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
    if (src[i] === "/") {
      i++;
      const pattern = upTo("/", "unterminated address regex");
      const flags = src[i] === "I" ? (i++, "i") : "";
      return { regex: compile(pattern, flags) };
    }
    return undefined;
  };

  const steps = (nested: boolean): Step[] => {
    const list: Step[] = [];
    for (;;) {
      while (/[\s;]/.test(src[i] ?? "")) i++;
      if (i >= src.length) return nested ? fail("unmatched `{'") : list;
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
          step.text = upTo(delimiter, "unterminated `s' command");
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
          const from = [...unescape(upTo(delimiter, "unterminated `y' command"))];
          const to = [...unescape(upTo(delimiter, "unterminated `y' command"))];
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
        case "p": case "d": case "q": case "=": case "n": case "N": case "G": case "g": case "h": case "H": case "x": case "P":
          if (step.name === "q") i += src.slice(i).match(/^\s*\d*/)![0].length;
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

const runScript = (steps: Step[], content: string, quiet: boolean, write: (file: string, line: string) => void): { output: string; quit: boolean } => {
  const rows = linesOf(content);
  const unended = content !== "" && !content.endsWith("\n");
  let output = "";
  let hold = "";
  let at = 0;
  let quit = false;
  let space = "";

  const matches = (a: Address): boolean => {
    if ("line" in a) return at === a.line;
    if ("last" in a) return at === rows.length;
    if ("regex" in a) return a.regex.test(space);
    if ("step" in a) return a.step === 0 ? at === a.first : at >= a.first && (at - a.first) % a.step === 0;
    return false;
  };
  const applies = (s: Step): boolean => {
    if (!s.from) return true;
    if (!s.to) return matches(s.from) !== s.negate;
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
    output += l + "\n";
  };

  while (at < rows.length && !quit) {
    space = rows[at++];
    let after = "";
    let deleted = false;
    const run = (list: Step[]): boolean => {
      for (const s of list) {
        if (!applies(s)) continue;
        switch (s.name) {
          case "{":
            if (!run(s.body!)) return false;
            break;
          case "s": {
            let n = 0;
            let changed = false;
            space = space.replace(s.regex!, (...args) => {
              n++;
              if (n < s.nth! || (n > s.nth! && !s.all)) return args[0];
              changed = true;
              return replacement(s.text!, args.filter((a) => typeof a !== "number").slice(0, -1).map((a) => a ?? "") as string[]);
            });
            if (changed && s.print) emit(space);
            if (changed && s.file) write(s.file, space);
            break;
          }
          case "y":
            space = [...space].map((c) => s.map!.get(c) ?? c).join("");
            break;
          case "p": emit(space); break;
          case "P": emit(space.split("\n")[0]); break;
          case "=": emit(String(at)); break;
          case "d": deleted = true; return false;
          case "q": quit = true; return false;
          case "a": after += s.text + "\n"; break;
          case "i": emit(s.text!); break;
          case "c":
            if (!s.to || !s.open) emit(s.text!);
            deleted = true;
            return false;
          case "n":
            if (at >= rows.length) return false;
            if (!quiet) emit(space);
            space = rows[at++];
            break;
          case "N":
            if (at >= rows.length) return false;
            space += "\n" + rows[at++];
            break;
          case "h": hold = space; break;
          case "H": hold += "\n" + space; break;
          case "g": space = hold; break;
          case "G": space += "\n" + hold; break;
          case "x": [space, hold] = [hold, space]; break;
        }
      }
      return true;
    };
    run(steps);
    if (!deleted && !quiet) emit(space);
    output += after;
  }
  // A file without a line break at the end keeps it that way.
  return { output: unended && !quit ? output.replace(/\n$/, "") : output, quit };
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
    const f = parseFlags(rest, { bool: "nErsuz", value: "ef", long: ["quiet", "silent", "regexp-extended"], longValue: ["expression", "file"] });
    const status = (code: number, message: string) => {
      fs.status = code;
      return [err(`sed: ${message}`)];
    };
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
    const load = () => parseScript(scripts.join("\n"), f.has("E", "r", "regexp-extended"));
    try {
      load();
    } catch (e) {
      if (!(e instanceof SedError)) throw e;
      return status(1, e.message);
    }

    const quiet = f.has("n", "quiet", "silent");
    const problems: TerminalLine[] = [];
    const written = new Map<string, string>();
    const write = (file: string, line: string) => written.set(file, (written.get(file) ?? "") + line + "\n");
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
        fs.createFile(name, runScript(load(), content, quiet, write).output);
      }
    } else {
      // Without -i or -s the files are one long text: line numbers go on.
      output = runScript(load(), inputs.map((i) => i.content).join(""), quiet, write).output;
    }
    for (const [file, content] of written) {
      if (!fs.openForWrite(file, false)) fs.createFile(file, content);
    }
    return [...problems, ...text(output)];
  },
};
