/** gzip, gunzip, zip and unzip, on the formats of lib/archive. */
import { Command, TerminalLine } from "@/types/types";
import { archiveKind, contentSize, gunzip as inflate, gzip as deflate, packZip, unpackZip } from "@/lib/archive";
import { CommandFs, err, out, parseFlags, text } from "./util";
import { collectEntries, extractEntries } from "./tar";

const runGzip = (cmd: "gzip" | "gunzip", args: string[], fs: CommandFs, stdin?: string): TerminalLine[] => {
  const o = parseFlags(args, { long: ["decompress", "keep", "stdout", "force", "list"] });
  const unpack = cmd === "gunzip" || o.has("d", "decompress");
  const keep = o.has("k", "keep");
  const toStdout = o.has("c", "stdout");

  if (o.operands.length === 0) {
    if (stdin === undefined) return [err(`${cmd}: compressed data not written to a terminal. Use -f to force compression.\nFor help, type: ${cmd} -h`)];
    if (!unpack) return text(deflate(stdin));
    const plain = inflate(stdin);
    return plain === null ? [err(`${cmd}: stdin: not in gzip format`)] : text(plain);
  }

  const lines: TerminalLine[] = [];
  for (const name of o.operands) {
    const item = fs.getFile(name);
    if (!item) {
      lines.push(err(`${cmd}: ${name}: ${fs.whyMissing(name)}`));
      continue;
    }
    if (item.type === "directory") {
      lines.push(err(`${cmd}: ${name} is a directory -- ignored`));
      continue;
    }
    if (!fs.can(name, "r")) {
      lines.push(err(`${cmd}: ${name}: Permission denied`));
      continue;
    }
    const content = item.content ?? "";
    if (!unpack && name.endsWith(".gz")) {
      lines.push(err(`${cmd}: ${name} already has .gz suffix -- unchanged`));
      continue;
    }
    if (unpack && archiveKind(content) !== "gzip") {
      lines.push(err(`${cmd}: ${name}: not in gzip format`));
      continue;
    }
    const result = unpack ? inflate(content)! : deflate(content);
    if (toStdout) {
      lines.push(...text(result));
      continue;
    }
    const target = unpack ? name.replace(/\.tgz$/, ".tar").replace(/\.gz$/, "") : `${name}.gz`;
    if (target === name) {
      lines.push(err(`${cmd}: ${name}: unknown suffix -- ignored`));
      continue;
    }
    if (fs.pathExists(target) && !o.has("f", "force")) {
      lines.push(err(`${cmd}: ${target} already exists;\tnot overwritten`));
      continue;
    }
    if (!fs.createFile(target, result)) {
      lines.push(err(`${cmd}: ${target}: ${fs.problem}`));
      continue;
    }
    fs.setPermissions(target, item.permissions);
    if (!keep) fs.removeItem(name);
  }
  return lines;
};

export const gzip: Command = {
  name: "gzip",
  description: "Compress files (replaces file with file.gz)",
  execute: (args, fs, _history, stdin) => runGzip("gzip", args, fs, stdin),
};

export const gunzip: Command = {
  name: "gunzip",
  description: "Decompress .gz files",
  execute: (args, fs, _history, stdin) => runGzip("gunzip", args, fs, stdin),
};

export const zip: Command = {
  name: "zip",
  description: "Package and compress files",
  execute: (args, session) => {
    const fs = session as CommandFs;
    const o = parseFlags(args);
    const [name, ...paths] = o.operands;
    if (!name || paths.length === 0) return [err("zip error: Nothing to do! (try: zip -r archive.zip folder)")];
    const target = name.endsWith(".zip") ? name : `${name}.zip`;
    const lines: TerminalLine[] = [];
    const entries = paths.flatMap((p) => {
      const found = collectEntries(fs, p, (path) => lines.push(err(`\tzip warning: could not open for reading: ${path}`)));
      if (!found) lines.push(err(`\tzip warning: name not matched: ${p}`));
      // Without -r a folder goes in empty, which surprises everyone once.
      return o.has("r") ? found ?? [] : (found ?? []).slice(0, 1);
    });
    if (entries.length === 0) return [...lines, err(`\nzip error: Nothing to do! (${target})`)];
    if (!fs.createFile(target, packZip(entries))) return [err(`zip I/O error: ${fs.problem}\nzip error: Could not create output file (${target})`)];
    for (const e of entries) {
      const size = e.content === undefined ? 0 : contentSize(e.content);
      lines.push(out(`  adding: ${e.path} (${size < 100 ? "stored 0%" : `deflated ${Math.max(1, 58 - Math.round(6000 / size))}%`})`));
    }
    return lines;
  },
};

export const unzip: Command = {
  name: "unzip",
  description: "Extract files from a zip archive",
  execute: (args, session) => {
    const fs = session as CommandFs;
    const o = parseFlags(args, { value: "d" });
    const name = o.operands[0];
    if (!name) return [err("Usage: unzip [-l] [-o] file[.zip] [-d exdir]")];
    const path = fs.pathExists(name) ? name : `${name}.zip`;
    const item = fs.getFile(path);
    if (!item) return [err(`unzip:  cannot find or open ${name}, ${name}.zip or ${name}.ZIP.`)];
    const entries = unpackZip(item.content ?? "");
    if (!entries) return [err(`Archive:  ${path}\n  End-of-central-directory signature not found. Either this file is not\n  a zipfile, or it constitutes one disk of a multi-part archive.`)];

    const lines = [out(`Archive:  ${path}`)];
    if (o.has("l")) {
      lines.push(out("  Length      Name\n---------     ----"));
      let total = 0;
      for (const e of entries) {
        const size = e.content === undefined ? 0 : contentSize(e.content);
        total += size;
        lines.push(out(`${String(size).padStart(9)}     ${e.path}`));
      }
      lines.push(out(`---------     -------\n${String(total).padStart(9)}     ${entries.length} file${entries.length === 1 ? "" : "s"}`));
      return lines;
    }
    const dir = o.get("d") ?? ".";
    if (!fs.createDirectory(dir, true)) return [...lines, err(`checkdir:  cannot create extraction directory: ${dir}\n           ${fs.problem}`)];
    const at = (p: string) => (dir === "." ? p : `${dir}/${p}`);
    const taken = o.has("o") ? [] : entries.filter((e) => !e.path.endsWith("/") && fs.pathExists(at(e.path)));
    for (const e of entries) {
      if (taken.includes(e)) lines.push(err(`${at(e.path)} already exists: skipped (use -o to overwrite)`));
      else lines.push(out(e.path.endsWith("/") ? `   creating: ${at(e.path)}` : `  inflating: ${at(e.path)}`));
    }
    extractEntries(fs, entries.filter((e) => !taken.includes(e)), dir);
    return lines;
  },
};
