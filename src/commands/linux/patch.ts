/** patch: apply what `diff` found to another copy of the files. */
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { badFlag, baseName, err, joinPath, lines, linesOf, parseFlags, save } from "./util";

interface Hunk {
  /** First line it changes, from 1, on each side. */
  from: number;
  to: number;
  /** " " in both, "-" only in the old one, "+" only in the new one. */
  rows: { sign: " " | "-" | "+"; text: string }[];
  /** The last line of a side has no line break: which side. */
  open: { old: boolean; new: boolean };
  /** A normal diff has no context to look around for. */
  exact?: boolean;
}
interface FilePatch {
  old?: string;
  new?: string;
  /** The two header lines as they came, with their dates. */
  header?: string[];
  hunks: Hunk[];
  /** Its first line in the patch, and the lines before its hunks. */
  at: number;
  lead: string[];
}

const RANGE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const NORMAL = /^(\d+)(?:,(\d+))?([acd])(\d+)(?:,(\d+))?$/;
const nameIn = (line: string) => line.slice(4).split("\t")[0].trim();

/** The files a patch changes, in the unified or the normal format. */
const read = (content: string): FilePatch[] => {
  const rows = linesOf(content);
  const files: FilePatch[] = [];
  let lead: string[] = [];
  const file = (names: Pick<FilePatch, "old" | "new" | "header"> = {}) => {
    files.push({ ...names, hunks: [], at: 0, lead });
    lead = [];
    return files[files.length - 1];
  };
  let current: FilePatch | undefined;
  for (let i = 0; i < rows.length; ) {
    const range = rows[i].match(RANGE);
    const normal = rows[i].match(NORMAL);
    if (rows[i].startsWith("--- ") && rows[i + 1]?.startsWith("+++ ")) {
      lead.push(rows[i], rows[i + 1]);
      current = file({ old: nameIn(rows[i]), new: nameIn(rows[i + 1]), header: [rows[i], rows[i + 1]] });
      i += 2;
      current.at = i + 1;
    } else if (range && current) {
      const hunk: Hunk = { from: Number(range[1]), to: Number(range[3]), rows: [], open: { old: false, new: false } };
      let [old, fresh] = [Number(range[2] ?? 1), Number(range[4] ?? 1)];
      for (i++; i < rows.length && (old > 0 || fresh > 0 || rows[i].startsWith("\\")); i++) {
        const sign = (rows[i][0] ?? " ") as " " | "-" | "+" | "\\";
        if (sign === "\\") {
          const last = hunk.rows[hunk.rows.length - 1]?.sign;
          if (last !== "+") hunk.open.old = true;
          if (last !== "-") hunk.open.new = true;
          continue;
        }
        if (!" -+".includes(sign)) break;
        hunk.rows.push({ sign, text: rows[i].slice(1) });
        if (sign !== "+") old--;
        if (sign !== "-") fresh--;
      }
      current.hunks.push(hunk);
    } else if (normal) {
      current ??= file();
      const [, a, , kind, b] = normal;
      const hunk: Hunk = { from: Number(a) + (kind === "a" ? 1 : 0), to: Number(b), rows: [], open: { old: false, new: false }, exact: true };
      for (i++; i < rows.length && /^([<>]( |$)|---$|\\)/.test(rows[i]); i++) {
        if (rows[i][0] === "<") hunk.rows.push({ sign: "-", text: rows[i].slice(2) });
        else if (rows[i][0] === ">") hunk.rows.push({ sign: "+", text: rows[i].slice(2) });
        else if (rows[i][0] === "\\") hunk.open[hunk.rows[hunk.rows.length - 1]?.sign === "+" ? "new" : "old"] = true;
      }
      current.hunks.push(hunk);
    } else {
      // Text between two files belongs to neither: `diff -r` and mail leave some.
      if (/^(diff|Index:|Only in|From )/.test(rows[i])) current = undefined;
      lead.push(rows[i++]);
    }
  }
  return files.filter((f) => f.hunks.length > 0);
};

const reversed = (h: Hunk): Hunk => ({
  ...h,
  from: h.to,
  to: h.from,
  open: { old: h.open.new, new: h.open.old },
  // Removals go before additions, as in any hunk.
  rows: h.rows.map((r) => ({ ...r, sign: r.sign === "-" ? "+" : r.sign === "+" ? "-" : " " })),
});

const MOST_FUZZ = 2;
interface Place {
  at: number;
  fuzz: number;
}
/** Where a hunk fits, the nearest place to `wanted` first, giving up some context if it has to. */
const locate = (rows: string[], hunk: Hunk, wanted: number): Place | null => {
  const old = hunk.rows.filter((r) => r.sign !== "+");
  const before = hunk.rows.findIndex((r) => r.sign !== " ");
  const after = [...hunk.rows].reverse().findIndex((r) => r.sign !== " ");
  if (old.length === 0) return wanted <= rows.length ? { at: wanted, fuzz: 0 } : null;
  for (let fuzz = 0; fuzz <= Math.min(MOST_FUZZ, Math.max(before, after)); fuzz++) {
    // Fuzz comes off the longer side first: a hunk at the edge of a file has less there.
    const most = Math.max(before, after);
    const top = Math.max(0, fuzz - (most - before));
    const bottom = Math.max(0, fuzz - (most - after));
    const kept = old.slice(top, old.length - bottom);
    const fits = (at: number) => at >= 0 && at + top + kept.length <= rows.length && kept.every((r, i) => rows[at + top + i] === r.text);
    for (let shift = 0; shift <= rows.length + wanted; shift++) {
      if (fits(wanted + shift)) return { at: wanted + shift, fuzz };
      if (shift > 0 && fits(wanted - shift)) return { at: wanted - shift, fuzz };
    }
  }
  return null;
};

const showHunk = (h: Hunk) => {
  const count = (skip: string) => h.rows.filter((r) => r.sign !== skip).length;
  return [`@@ -${h.from},${count("+")} +${h.to},${count("-")} @@`, ...h.rows.map((r) => r.sign + r.text)];
};

/** The new rows, and how each hunk went. */
const apply = (content: string, hunks: Hunk[]) => {
  const rows = linesOf(content);
  let open = content !== "" && !content.endsWith("\n");
  let shift = 0;
  let moved = 0;
  const results = hunks.map((hunk) => {
    const created = hunk.from === 0;
    const wanted = Math.max(0, hunk.from - 1) + shift + moved;
    const place = locate(rows, hunk, wanted);
    if (!place) return { hunk, place };
    let at = place.at;
    for (const [i, r] of hunk.rows.entries()) {
      if (r.sign === " ") at++;
      else if (r.sign === "-") rows.splice(at, 1);
      else rows.splice(at++, 0, r.text);
      if (i === hunk.rows.length - 1 && at === rows.length) open = hunk.open.new;
    }
    shift += hunk.rows.reduce((n, r) => n + (r.sign === "+" ? 1 : r.sign === "-" ? -1 : 0), 0);
    moved += place.at - wanted;
    return { hunk, place, offset: created ? 0 : moved };
  });
  return { content: rows.length === 0 ? "" : rows.join("\n") + (open ? "" : "\n"), results };
};

export const patch: Command = {
  name: "patch",
  description: "Apply the changes that diff found",
  execute: () => [],
  *run(args: string[], fs: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { bool: "RNbsufElnct", value: "pidorBz", long: ["reverse", "forward", "backup", "dry-run", "quiet", "silent", "force", "batch", "verbose", "unified"], longValue: ["strip", "input", "directory", "output", "reject-file"] });
    const say = (text: string) => !f.has("s", "quiet", "silent") && io.write(lines([text]));
    const trouble = (message: string) => {
      io.write([err(message)]);
      return 2;
    };
    if (f.unknown) {
      io.write([badFlag("patch", f.unknown)]);
      return 2;
    }
    const strip = f.get("p", "strip");
    if (strip !== undefined && !/^\d+$/.test(strip)) return trouble(`patch: **** strip count ${strip} is not a number`);
    const dir = f.get("d", "directory");
    if (dir !== undefined && !fs.isDirectory(dir)) return trouble(`patch: **** Can't change to directory ${dir} : ${fs.pathExists(dir) ? "Not a directory" : fs.whyMissing(dir)}`);
    const inside = (name: string) => (dir === undefined || name.startsWith("/") ? name : joinPath(dir, name));

    const [target, given = f.get("i", "input")] = f.operands;
    let content: string;
    if (given !== undefined && given !== "-") {
      const file = fs.readForRedirect(inside(given));
      if ("error" in file) return trouble(`patch: **** Can't open patch file ${given} : ${file.error}`);
      content = file.content;
    } else content = io.in ? io.in.rest() : yield* io.interpreter.typed();

    const files = read(content);
    if (files.length === 0) return content.trim() === "" ? undefined : trouble("patch: **** Only garbage was found in the patch input.");
    const dry = f.has("dry-run");
    let status = 0;
    /** The name in the patch without its first directories: git writes a/ and b/ before them. */
    const stripped = (name: string) => (strip === undefined ? baseName(name) : name.split("/").slice(Number(strip)).join("/"));
    const ask = function* (prompt: string): Running<boolean> {
      if (f.has("f", "t", "force", "batch") || !fs.interactive) return false;
      return /^\s*y/i.test((yield { ask: { prompt } }) ?? "");
    };

    for (const file of files) {
      const back = f.has("R", "reverse");
      const hunks = back ? file.hunks.map(reversed) : file.hunks;
      const [before, after] = back ? [file.new, file.old] : [file.old, file.new];
      const names = [before, after].filter((n): n is string => n !== undefined && n !== "/dev/null").map(stripped).filter(Boolean);
      const creates = before === "/dev/null" || (hunks.length === 1 && hunks[0].from === 0 && hunks[0].rows.every((r) => r.sign === "+"));
      let name = target ?? names.find((n) => fs.pathExists(inside(n))) ?? (creates ? names[0] : undefined);
      if (name === undefined) {
        say(`can't find file to patch at input line ${file.at}\nPerhaps you ${strip === undefined ? "should have used the" : "used the wrong"} -p or --strip option?\nThe text leading up to this was:\n--------------------------\n${file.lead.map((l) => `|${l}`).join("\n")}\n--------------------------`);
        const mute = f.has("f", "t", "force", "batch");
        if (fs.interactive && !mute) name = (yield { ask: { prompt: "File to patch: " } })?.trim() || undefined;
        else say(mute ? "No file to patch.  Skipping patch." : "File to patch: \nSkip this patch? [y] ");
        if (name !== undefined && !fs.pathExists(inside(name))) {
          say(`${name}: ${fs.whyMissing(inside(name))}`);
          name = undefined;
        }
      }
      if (name === undefined) {
        say(`${f.has("f", "t", "force", "batch") ? "" : "Skipping patch.\n"}${hunks.length} out of ${hunks.length} hunk${hunks.length === 1 ? "" : "s"} ignored`);
        status = 1;
        continue;
      }
      const path = inside(name);
      const header = !back && file.header ? file.header : [`--- ${before ?? name}`, `+++ ${after ?? name}`];
      const existing = fs.readForRedirect(path);
      if ("error" in existing && !(creates && !fs.pathExists(path))) return trouble(`patch: **** Can't open file ${name} : ${existing.error}`);
      const old = "error" in existing ? "" : existing.content;
      const output = f.get("o", "output");
      say(`${dry ? "checking" : "patching"} file ${output ?? name}${output ? ` (read from ${name})` : ""}`);

      let work = hunks;
      let result = apply(old, work);
      const ignore = () => {
        const rejects = `${name}.rej`;
        say(`${hunks.length} out of ${hunks.length} hunk${hunks.length === 1 ? "" : "s"} ignored${dry ? "" : ` -- saving rejects to file ${rejects}`}`);
        if (!dry) save(fs, inside(rejects), [...header, ...hunks.flatMap(showHunk)].join("\n") + "\n");
        status = 1;
      };
      if (!result.results[0].place && !back && apply(old, [reversed(hunks[0])]).results[0].place) {
        // The file already has what the patch adds.
        if (f.has("N", "forward")) {
          say("Reversed (or previously applied) patch detected!  Skipping patch.");
          ignore();
          continue;
        }
        const flip = yield* ask("Reversed (or previously applied) patch detected!  Assume -R? [n] ");
        if (flip) {
          work = hunks.map(reversed);
          result = apply(old, work);
        } else if (!(yield* ask("Apply anyway? [n] "))) {
          say("Skipping patch.");
          ignore();
          continue;
        }
      }

      const failed: Hunk[] = [];
      result.results.forEach(({ hunk, place, offset }, i) => {
        if (!place) {
          failed.push(hunk);
          say(`Hunk #${i + 1} FAILED at ${hunk.from}.`);
        } else if (offset || place.fuzz) {
          say(`Hunk #${i + 1} succeeded at ${place.at + 1}${place.fuzz ? ` with fuzz ${place.fuzz}` : ""}${offset ? ` (offset ${offset} line${Math.abs(offset) === 1 ? "" : "s"})` : ""}.`);
        }
      });
      if (failed.length > 0) {
        status = 1;
        say(`${failed.length} out of ${work.length} hunk${work.length === 1 ? "" : "s"} FAILED${dry ? "" : ` -- saving rejects to file ${name}.rej`}`);
        if (!dry) save(fs, inside(`${name}.rej`), [...header, ...failed.flatMap(showHunk)].join("\n") + "\n");
      }
      if (dry) continue;
      const offsets = result.results.some((r) => r.place && (r.offset || r.place.fuzz));
      if (f.has("b", "backup") || failed.length > 0 || offsets) save(fs, inside(`${name}.orig`), old);
      if (after === "/dev/null" && result.content === "" && !output) {
        fs.removeItem(path);
        continue;
      }
      if (name.includes("/") && creates) fs.createDirectory(path.replace(/\/[^/]*$/, ""), true);
      const problem = save(fs, output ? inside(output) : path, result.content);
      if (problem) return trouble(`patch: **** Can't create file ${output ?? name} : ${problem}`);
    }
    return status;
  },
};
