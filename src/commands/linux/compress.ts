/** gzip, bzip2, xz, zip and their opposites, on the formats of lib/archive. */
import { Command, TerminalLine } from "@/types/types";
import { compress, Compression, contentSize, decompress, packZip, unpackZip } from "@/lib/archive";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { grep } from "./grep";
import { less } from "./pagers";
import { badFlag, CommandFs, err, info, joinPath, lines, out, parseFlags, text } from "./util";
import { collectEntries, extractEntries } from "./tar";

interface Format {
  suffix: string;
  /** Other endings it knows, and what they become: .tgz is a .tar. */
  short: [suffix: string, plain: string][];
  /** What it says when something is wrong: `cmd` is the name it was called by. */
  missing: (cmd: string, name: string, reason: string) => string;
  notPacked: (cmd: string, name: string) => string;
  directory: (cmd: string, name: string) => string;
  /** Said of a symbolic link: it packs only what is really there. */
  link: (cmd: string, name: string) => string;
  already: (cmd: string, name: string) => string;
  noSuffix: (cmd: string, name: string) => string;
  exists: (cmd: string, name: string) => string;
  /** Exit statuses of a file that is not packed, and of one it leaves alone. */
  bad: number;
  skipped: number;
  linked: number;
  /** What -v says of a file. */
  report: (name: string, before: number, after: number, target: string, unpack: boolean, keep: boolean) => string;
}

const percent = (before: number, after: number) => `${(before === 0 ? 0 : (1 - after / before) * 100).toFixed(1)}%`.padStart(6);

const FORMATS: Record<Compression, Format> = {
  gzip: {
    suffix: ".gz",
    short: [[".tgz", ".tar"], [".taz", ".tar"]],
    missing: (_, name, why) => `gzip: ${name}: ${why}`,
    notPacked: (_, name) => `\ngzip: ${name}: not in gzip format`,
    directory: (_, name) => `gzip: ${name} is a directory -- ignored`,
    link: (_, name) => `gzip: ${name}: Too many levels of symbolic links`,
    already: (_, name) => `gzip: ${name} already has .gz suffix -- unchanged`,
    noSuffix: (_, name) => `gzip: ${name}: unknown suffix -- ignored`,
    exists: (_, name) => `gzip: ${name} already exists;\tnot overwritten`,
    bad: 1,
    skipped: 2,
    linked: 1,
    report: (name, before, after, target, _, keep) => `${name}:\t${percent(Math.max(before, after), Math.min(before, after))} -- ${keep ? "created" : "replaced with"} ${target}`,
  },
  bzip2: {
    suffix: ".bz2",
    short: [[".bz", ""], [".tbz2", ".tar"], [".tbz", ".tar"]],
    missing: (cmd, name, why) => `${cmd}: Can't open input file ${name}: ${why}.`,
    notPacked: (cmd, name) => `${cmd}: ${name} is not a bzip2 file.`,
    directory: (cmd, name) => `${cmd}: Input file ${name} is a directory.`,
    link: (cmd, name) => `${cmd}: Input file ${name} is not a normal file.`,
    already: (cmd, name) => `${cmd}: Input file ${name} already has .bz2 suffix.`,
    noSuffix: (cmd, name) => `${cmd}: Can't guess original name for ${name} -- using ${name}.out`,
    exists: (cmd, name) => `${cmd}: Output file ${name} already exists.`,
    bad: 2,
    skipped: 1,
    linked: 1,
    report: (name, before, after, _, unpack) => (unpack ? `  ${name}:   done` : `  ${name}:      ${(before / after).toFixed(3)}:1, ${((after * 8) / before).toFixed(3).padStart(6)} bits/byte, ${((1 - after / before) * 100).toFixed(2)}% saved, ${before} in, ${after} out.`),
  },
  xz: {
    suffix: ".xz",
    short: [[".txz", ".tar"]],
    missing: (cmd, name, why) => `${cmd}: ${name}: ${why}`,
    notPacked: (cmd, name) => `${cmd}: ${name}: File format not recognized`,
    directory: (cmd, name) => `${cmd}: ${name}: Is a directory, skipping`,
    link: (cmd, name) => `${cmd}: ${name}: Is a symbolic link, skipping`,
    already: (cmd, name) => `${cmd}: ${name}: File already has \`.xz' suffix, skipping`,
    noSuffix: (cmd, name) => `${cmd}: ${name}: Filename has an unknown suffix, skipping`,
    exists: (cmd, name) => `${cmd}: ${name}: File exists`,
    bad: 1,
    skipped: 2,
    linked: 2,
    report: (name, before, after, _, unpack) => `${name}: ${unpack ? `${before} B / ${after} B` : `${after} B / ${before} B`} = ${(Math.min(before, after) / Math.max(before, after)).toFixed(3)}`,
  },
};

/** What `gzip -l` and `xz -l` print: how big each file was and is. */
const listing = (kind: Compression, rows: { name: string; packed: number; plain: number }[]): TerminalLine[] =>
  kind === "gzip"
    ? lines(["         compressed        uncompressed  ratio uncompressed_name", ...rows.map((r) => `${String(r.packed).padStart(19)} ${String(r.plain).padStart(19)} ${percent(r.plain, r.packed)} ${r.name.replace(/\.gz$/, "")}`)])
    : lines(["Strms  Blocks   Compressed Uncompressed  Ratio  Check   Filename", ...rows.map((r) => `    1       1 ${`${r.packed} B`.padStart(12)} ${`${r.plain} B`.padStart(12)}  ${(r.packed / r.plain).toFixed(3)}  CRC64   ${r.name}`)]);

/** One of the programs that squeeze files: `unpack` and `toOutput` are what its name already says. */
const squeezer = (cmd: string, kind: Compression, { unpack: opens = false, toOutput = false } = {}): Command => ({
  name: cmd,
  description: toOutput ? `Print what is inside ${FORMATS[kind].suffix} files` : opens ? `Decompress ${FORMATS[kind].suffix} files` : `Compress files: each becomes FILE${FORMATS[kind].suffix}`,
  execute: () => [],
  *run(args: string[], fs: ShellSession, io: ProcessIO): Running<number | void> {
    const format = FORMATS[kind];
    const o = parseFlags(args, { bool: "0123456789cdfhklnNqrtvze", long: ["decompress", "uncompress", "keep", "stdout", "to-stdout", "force", "list", "recursive", "test", "verbose", "quiet", "fast", "best", "compress", "no-name", "extreme"] });
    if (o.unknown) {
      io.write([badFlag(cmd, o.unknown)]);
      return 1;
    }
    const unpack = opens || o.has("d", "decompress", "uncompress");
    const print = toOutput || o.has("c", "stdout", "to-stdout");
    const list = o.has("l", "list");
    const test = o.has("t", "test");
    const keep = o.has("k", "keep");
    let status = 0;
    const fail = (message: string, code = 1) => {
      status = status || code;
      io.write([err(message)]);
    };

    if (o.operands.length === 0 || (o.operands.length === 1 && o.operands[0] === "-")) {
      if (!io.in || (!unpack && !test && io.interpreter.isLive(io))) {
        const what = unpack ? "read from" : "written to";
        fail(kind === "gzip" ? `gzip: compressed data not ${what} a terminal. Use -f to force ${unpack ? "de" : ""}compression.\nFor help, type: gzip -h` : `${cmd}: Compressed data cannot be ${what} a terminal\n${cmd}: Try \`${cmd} --help' for more information.`);
        return status;
      }
      const input = io.in.rest();
      const plain = unpack || test ? decompress(kind, input) : compress(kind, input);
      if (plain === null) fail(format.notPacked(cmd, kind === "gzip" ? "stdin" : "(stdin)"), format.bad);
      else if (!test) io.write(text(plain));
      return status;
    }

    const rows: { name: string; packed: number; plain: number }[] = [];
    const visit = function* (name: string): Running<void> {
      // gzip looks for name.gz too when it is asked to open "name".
      if (unpack && !fs.pathExists(name) && !name.endsWith(format.suffix) && kind === "gzip") name += format.suffix;
      // They leave links alone, except xz when it is to keep them.
      if (!print && !list && !test && !o.has("f", "force") && !(keep && kind === "xz") && fs.getEntry(name)?.type === "link") return fail(format.link(cmd, name), format.linked);
      const item = fs.getFile(name);
      if (!item) return fail(format.missing(cmd, name, fs.whyMissing(name)));
      if (item.type === "directory") {
        if (!o.has("r", "recursive")) return fail(format.directory(cmd, name), format.skipped);
        for (const child of fs.getDirectory(name)) yield* visit(joinPath(name, child.name));
        return;
      }
      if (!fs.can(name, "r")) return fail(format.missing(cmd, name, "Permission denied"));
      const content = item.content ?? "";
      if (list || test || unpack) {
        const plain = decompress(kind, content);
        if (plain !== null && list) return void rows.push({ name, packed: item.size, plain: contentSize(plain) });
        if (plain === null && !(unpack && !print && !test && !list && kind === "gzip" && !name.endsWith(format.suffix) && !format.short.some(([s]) => name.endsWith(s)))) return fail(format.notPacked(cmd, name), format.bad);
        if (test) return o.has("v", "verbose") ? io.write([info(`${name}:\t OK`)]) : undefined;
      } else if (name.endsWith(format.suffix) && !print) return fail(format.already(cmd, name), kind === "gzip" ? 0 : format.skipped);
      if (print) return io.write(text(unpack ? decompress(kind, content)! : compress(kind, content)));

      const ending = [[format.suffix, ""] as const, ...format.short].find(([s]) => name.endsWith(s));
      if (unpack && !ending) {
        fail(format.noSuffix(cmd, name), format.skipped);
        if (kind !== "bzip2") return;
        status = 0;
      }
      const target = !unpack ? name + format.suffix : ending ? name.slice(0, -ending[0].length) + ending[1] : `${name}.out`;
      if (fs.pathExists(target) && !o.has("f", "force")) {
        const reply = kind === "gzip" && fs.interactive && !io.in ? yield { ask: { prompt: `gzip: ${target} already exists; do you wish to overwrite (y or n)? ` } } : undefined;
        if (!/^\s*y/i.test(reply ?? "")) return fail(reply === undefined ? format.exists(cmd, target) : "\tnot overwritten", kind === "gzip" ? 2 : 1);
      }
      const result = unpack ? decompress(kind, content)! : compress(kind, content);
      if (!fs.createFile(target, result)) return fail(`${cmd}: ${target}: ${fs.problem}`);
      fs.setPermissions(target, item.permissions);
      if (o.has("v", "verbose")) io.write([info(format.report(name, item.size, contentSize(result), target, unpack, keep))]);
      if (!keep) fs.removeItem(name);
    };
    for (const name of o.operands) yield* visit(name);
    if (list && rows.length > 0) io.write(listing(kind, rows));
    return status;
  },
});

/** The files of the session, with what is compressed already open. */
const opened = (fs: ShellSession): ShellSession =>
  Object.create(fs, {
    readForRedirect: {
      value: (path: string) => {
        const file = fs.readForRedirect(path);
        return "error" in file ? file : { content: decompress("gzip", file.content) ?? file.content };
      },
    },
    status: { get: () => fs.status, set: (n?: number) => (fs.status = n) },
  });
/** A program that reads plain files, taught to read .gz files as what they hold. */
const throughGzip = ({ execute, run, ...command }: Command, name: string, description: string): Command => ({
  ...command,
  name,
  description,
  execute: (args, fs: ShellSession, history, stdin) => execute(args, opened(fs), history, stdin === undefined ? undefined : decompress("gzip", stdin) ?? stdin),
  ...(run && { run: (args: string[], fs: ShellSession, io: ProcessIO) => run(args, opened(fs), io) }),
});

export const compressors: Record<string, Command> = {
  gzip: squeezer("gzip", "gzip"),
  gunzip: squeezer("gunzip", "gzip", { unpack: true }),
  zcat: squeezer("zcat", "gzip", { unpack: true, toOutput: true }),
  bzip2: squeezer("bzip2", "bzip2"),
  bunzip2: squeezer("bunzip2", "bzip2", { unpack: true }),
  bzcat: squeezer("bzcat", "bzip2", { unpack: true, toOutput: true }),
  xz: squeezer("xz", "xz"),
  unxz: squeezer("unxz", "xz", { unpack: true }),
  xzcat: squeezer("xzcat", "xz", { unpack: true, toOutput: true }),
  zgrep: throughGzip(grep, "zgrep", "Find lines in compressed files"),
  zless: throughGzip(less, "zless", "Read a compressed text a screen at a time"),
};

export const zip: Command = {
  name: "zip",
  description: "Package and compress files",
  execute: (args, session) => {
    const fs = session as CommandFs;
    const o = parseFlags(args, { bool: "0123456789ryq" });
    if (o.unknown) return [err(`\nzip error: Invalid command arguments (short option '${o.unknown.replace(/^-+/, "")}' not supported)`)];
    const [name, ...paths] = o.operands;
    if (!name || paths.length === 0) return [err("zip error: Nothing to do! (try: zip -r archive.zip folder)")];
    const target = name.endsWith(".zip") ? name : `${name}.zip`;
    const lines: TerminalLine[] = [];
    const entries = paths.flatMap((p) => {
      const found = collectEntries(fs, p, (path) => lines.push(err(`\tzip warning: could not open for reading: ${path}`)), !o.has("y"));
      if (!found) lines.push(err(`\tzip warning: name not matched: ${p}`));
      // Without -r a folder goes in empty, which surprises everyone once.
      return o.has("r") ? found ?? [] : (found ?? []).slice(0, 1);
    });
    if (entries.length === 0) return [...lines, err(`\nzip error: Nothing to do! (${target})`)];
    if (!fs.createFile(target, packZip(entries))) return [err(`zip I/O error: ${fs.problem}\nzip error: Could not create output file (${target})`)];
    for (const e of o.has("q") ? [] : entries) {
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
    const o = parseFlags(args, { bool: "loq", value: "d" });
    if (o.unknown) return [err(`error:  invalid option: -${o.unknown.replace(/^-+/, "")}`)];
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
    return o.has("q") ? lines.filter((l) => l.type === "error") : lines;
  },
};
