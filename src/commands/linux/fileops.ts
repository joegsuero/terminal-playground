/** Making files of a given size, name or mode: truncate, mktemp, dd, install. */
import { byteLength, byteText, fromBytes, isZeros, toBytes, zeros } from "@/lib/bytes";
import { findUser, listGroups } from "@/lib/access";
import { applyMode } from "@/lib/mode";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command, TerminalLine } from "@/types/types";
import { parseSize } from "./pieces";
import { badFlag, baseName, err, filter, flagProblem, info, joinPath, lines, parseFlags, save, text } from "./util";

const hint = (cmd: string) => `Try '${cmd} --help' for more information.`;

/** A text cut or filled with zeros to a size in bytes. */
const resized = (content: string, size: number): string => {
  const now = byteLength(content);
  if (size === now) return content;
  if (size < now) return isZeros(content) ? zeros(size) : fromBytes(toBytes(content).slice(0, size));
  return now === 0 || isZeros(content) ? zeros(size) : content + "\0".repeat(size - now);
};

const truncate = filter("truncate", "Make a file shorter or longer", { bool: "co", value: "sr", long: ["no-create"], longValue: ["size", "reference"] }, (f, fs) => {
  const [size, other] = [f.get("s", "size"), f.get("r", "reference")];
  if (size === undefined && other === undefined) return [err(`truncate: you must specify either ‘--size’ or ‘--reference’\n${hint("truncate")}`)];
  if (f.operands.length === 0) return [err(`truncate: missing file operand\n${hint("truncate")}`)];
  const m = (size ?? "+0").match(/^([-+<>/%]?)(.+)$/);
  const n = m && parseSize(m[2]);
  if (!m || n === null) return [err(`truncate: Invalid number: ‘${size}’`)];
  const model = other === undefined ? undefined : fs.getFile(other);
  if (model === null) return [err(`truncate: cannot stat '${other}': ${fs.whyMissing(other!)}`)];
  return f.operands.flatMap((name) => {
    const item = fs.getFile(name);
    if (!item && f.has("c", "no-create")) return [];
    const now = model?.size ?? item?.size ?? 0;
    const wanted = { "": n!, "+": now + n!, "-": Math.max(0, now - n!), "<": Math.min(now, n!), ">": Math.max(now, n!), "/": Math.floor(now / n!) * n!, "%": Math.ceil(now / n!) * n! }[m[1]]!;
    const content = item?.content ?? "";
    const problem = fs.openForWrite(name, true) ?? (fs.createFile(name, resized(content, wanted)) ? null : fs.problem);
    return problem ? [err(`truncate: cannot open '${name}' for writing: ${problem}`)] : [];
  });
}, { before: false });

// ---- mktemp ------------------------------------------------------------------------------

const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const mktemp = filter("mktemp", "Create a file or a directory with a name nobody uses", { bool: "dqut", value: "p", long: ["directory", "quiet", "dry-run"], longValue: ["suffix", "tmpdir"] }, (f, fs) => {
  if (f.operands.length > 1) return [err(`mktemp: too many templates\n${hint("mktemp")}`)];
  const temporary = fs.envVars.TMPDIR || "/tmp";
  const base = f.get("p", "tmpdir") ?? (f.has("t") || f.operands.length === 0 ? temporary : undefined);
  const template = f.operands[0] ?? "tmp.XXXXXXXXXX";
  const suffix = f.get("suffix") ?? template.match(/X([^X/]*)$/)?.[1] ?? "";
  const stem = f.get("suffix") === undefined ? template.slice(0, template.length - suffix.length) : template;
  const marks = stem.match(/X+$/)?.[0].length ?? 0;
  if (marks < 3) return [err(`mktemp: too few X's in template ‘${template}’`)];
  const kind = f.has("d", "directory") ? "directory" : "file";
  const fresh = () => stem.slice(0, -marks) + Array.from({ length: marks }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join("") + suffix;
  const place = (name: string) => (base === undefined ? name : joinPath(base, name));
  let path = place(fresh());
  while (fs.pathExists(path)) path = place(fresh());
  if (!f.has("u", "dry-run")) {
    const problem = kind === "directory" ? (fs.createDirectory(path) ? null : fs.problem) : save(fs, path, "");
    if (problem) return f.has("q", "quiet") ? ((fs.status = 1), []) : [err(`mktemp: failed to create ${kind} via template ‘${place(template)}’: ${problem}`)];
    fs.setPermissions(path, kind === "directory" ? "drwx------" : "-rw-------");
  }
  return lines([path]);
}, { before: false });

// ---- dd ----------------------------------------------------------------------------------

/** What reading `size` bytes of a device gives, or null when the path is not one. */
const device = (path: string, size: number): string | null => {
  if (path === "/dev/zero" || path === "/dev/full") return zeros(size);
  if (path === "/dev/null") return "";
  if (path === "/dev/urandom" || path === "/dev/random") return fromBytes(Array.from({ length: size }, () => Math.floor(Math.random() * 256)));
  return null;
};
/** The most random bytes worth making: each one takes memory of the page. */
const MOST_RANDOM = 4 * 1024 ** 2;

const scaled = (bytes: number, step: 1000 | 1024): string => {
  const units = step === 1000 ? ["B", "kB", "MB", "GB", "TB"] : ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  let n = bytes;
  while (n >= step && i < units.length - 1) {
    n /= step;
    i++;
  }
  return `${i > 0 && n < 9.95 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
};

const dd: Command = {
  name: "dd",
  description: "Copy a file in blocks, or part of it",
  execute: () => [],
  *run(args: string[], fs: ShellSession, io: ProcessIO): Running<number | void> {
    const fail = (message: string) => {
      io.write([err(`dd: ${message}`)]);
      return 1;
    };
    const o: Record<string, string> = {};
    for (const a of args) {
      const [key, value] = a.split(/=(.*)/s);
      if (value === undefined || !["if", "of", "bs", "ibs", "obs", "count", "skip", "seek", "conv", "status", "iflag", "oflag"].includes(key)) return fail(`unrecognized operand '${a}'\n${hint("dd")}`);
      o[key] = value;
    }
    const sizes = { bs: 512, count: Infinity, skip: 0, seek: 0 };
    for (const key of ["ibs", "obs", "bs", "count", "skip", "seek"] as const) {
      if (o[key] === undefined) continue;
      // 2x512 is a product, w a word.
      const n = o[key].split("x").map((part) => parseSize(part.replace(/w$/, "")) ?? NaN).reduce((a, b) => a * b, 1) * (o[key].endsWith("w") ? 2 : 1);
      if (Number.isNaN(n) || (/bs$/.test(key) && n === 0)) return fail(`invalid number: '${o[key]}'`);
      sizes[key === "ibs" || key === "obs" ? "bs" : key] = n;
    }
    const conv = (o.conv ?? "").split(",").filter(Boolean);
    const unknown = conv.find((c) => !["notrunc", "ucase", "lcase", "sync", "fsync", "fdatasync", "noerror", "excl", "nocreat"].includes(c));
    if (unknown) return fail(`invalid conversion: ‘${unknown}’\n${hint("dd")}`);

    const { bs, count, skip, seek } = sizes;
    const source = o.if === undefined ? undefined : fs.resolvePath(o.if);
    let content = "";
    if (source === undefined) content = io.in ? io.in.rest() : yield* io.interpreter.typed();
    else {
      const made = device(source, 0);
      if (made !== null && source !== "/dev/null") {
        const size = count * bs;
        // Without a count it would go on until the disk is full.
        if (size === Infinity) for (;;) yield { wait: 1000 };
        if (/random$/.test(source) && size > MOST_RANDOM) return fail(`the playground makes ${MOST_RANDOM / 1024 ** 2} MiB of random bytes at most`);
        content = device(source, size)!;
      } else if (made === null) {
        const file = fs.readForRedirect(o.if);
        if ("error" in file) return fail(file.error === "Is a directory" ? `error reading '${o.if}': ${file.error}` : `failed to open '${o.if}': ${file.error}`);
        content = file.content;
      }
    }
    const total = byteLength(content);
    const from = Math.min(total, skip * bs);
    const size = Math.min(count * bs, total - from);
    if (from > 0 || size < total) content = isZeros(content) ? zeros(size) : fromBytes(toBytes(content).slice(from, from + size));
    if (conv.includes("ucase")) content = content.toUpperCase();
    if (conv.includes("lcase")) content = content.toLowerCase();
    const [full, part] = [Math.floor(size / bs), Number(size % bs > 0)];
    if (conv.includes("sync")) content = resized(content, (full + part) * bs);
    const written = byteLength(content);

    if (o.of === undefined) io.write(text(content));
    else if (o.of !== "/dev/null") {
      const before = fs.getFile(o.of)?.content ?? "";
      let result = content;
      if (seek > 0 || conv.includes("notrunc")) {
        const start = resized(before, seek * bs);
        const rest = conv.includes("notrunc") ? toBytes(before).slice(seek * bs + written) : new Uint8Array();
        result = isZeros(start) && isZeros(content) && rest.length === 0 ? zeros(seek * bs + written) : fromBytes([...toBytes(start), ...toBytes(content), ...rest]);
      }
      const problem = save(fs, o.of, result);
      if (problem) return fail(`failed to open '${o.of}': ${problem}`);
    }
    if (o.status === "none") return;
    // Like a disk that writes 1.1 GB a second.
    const seconds = Math.max(written / 1.1e9, 0.0001) * (0.9 + Math.random() / 5);
    const human = written < 1000 ? "" : ` (${scaled(written, 1000)}${written < 1024 ? "" : `, ${scaled(written, 1024)}`})`;
    const out = conv.includes("sync") ? `${full + part}+0` : `${full}+${part}`;
    io.write([info(`${full}+${part} records in\n${out} records out${o.status === "noxfer" ? "" : `\n${written} byte${written === 1 ? "" : "s"}${human} copied, ${Number(seconds.toPrecision(6))} s, ${scaled(written / seconds, 1000)}/s`}`)]);
  },
};

// ---- install -----------------------------------------------------------------------------

const install: Command = {
  name: "install",
  description: "Copy files and set their permissions in one go",
  execute: (args, fs: ShellSession) => {
    const f = parseFlags(args, { bool: "dDvcCpbT", value: "mogt", long: ["directory", "verbose"], longValue: ["mode", "owner", "group", "target-directory"] });
    const problem = flagProblem("install", f);
    if (problem) return [problem];
    const [mode, owner, group] = [f.get("m", "mode") ?? "755", f.get("o", "owner"), f.get("g", "group")];
    if (applyMode(mode, "----------") === null) return [err(`install: invalid mode ‘${mode}’`)];
    if (owner !== undefined && !findUser(fs.vfs, owner)) return [err(`install: invalid user: ‘${owner}’`)];
    if (group !== undefined && !listGroups(fs.vfs).some((g) => g.name === group)) return [err(`install: invalid group: ‘${group}’`)];
    const said: TerminalLine[] = [];
    const say = (message: string) => f.has("v", "verbose") && said.push(...lines([message]));
    const finish = (path: string, blank: string) => {
      fs.setPermissions(path, applyMode(mode, blank)!);
      if ((owner !== undefined || group !== undefined) && !fs.setOwner(path, owner, group)) said.push(err(`install: cannot change ownership of '${path}': ${fs.problem}`));
    };
    /** Create a directory and its parents, one by one. */
    const make = (dir: string): boolean => {
      const parts = dir.split("/");
      return parts.every((part, i) => {
        const level = parts.slice(0, i + 1).join("/") || "/";
        if (part === "" || fs.isDirectory(level)) return true;
        if (!fs.createDirectory(level)) return said.push(err(`install: cannot create directory '${level}': ${fs.problem}`)) < 0;
        say(`install: creating directory '${level}'`);
        return true;
      });
    };
    if (f.operands.length === 0) return [err(`install: missing file operand\n${hint("install")}`)];
    if (f.has("d", "directory")) {
      for (const dir of f.operands) if (make(dir)) finish(dir, "d---------");
      return said;
    }
    const sources = [...f.operands];
    const target = f.get("t", "target-directory") ?? (sources.length > 1 ? sources.pop()! : undefined);
    if (target === undefined) return [err(`install: missing destination file operand after '${sources[0]}'\n${hint("install")}`)];
    const into = f.get("t", "target-directory") !== undefined || fs.isDirectory(target);
    if (sources.length > 1 && !into) return [err(`install: target '${target}': ${fs.pathExists(target) ? "Not a directory" : fs.whyMissing(target)}`)];
    if (f.has("D") && !make(into ? target : target.includes("/") ? target.replace(/\/[^/]*$/, "") : ".")) return said;
    for (const source of sources) {
      const file = fs.readForRedirect(source);
      if ("error" in file) {
        said.push(err(file.error === "Is a directory" ? `install: omitting directory '${source}'` : `install: cannot stat '${source}': ${file.error}`));
        continue;
      }
      const dest = into ? joinPath(target, baseName(source)) : target;
      const replaced = fs.pathExists(dest);
      const wrong = save(fs, dest, file.content);
      if (wrong) said.push(err(`install: cannot create regular file '${dest}': ${wrong}`));
      else {
        if (replaced) say(`removed '${dest}'`);
        say(`'${source}' -> '${dest}'`);
        finish(dest, "----------");
      }
    }
    return said;
  },
};

// ---- shred -------------------------------------------------------------------------------

const shred: Command = {
  name: "shred",
  description: "Overwrite a file so that it cannot be recovered",
  execute: (args, fs: ShellSession) => {
    const f = parseFlags(args, { bool: "uvzf", value: "n", long: ["remove", "verbose", "zero", "force"], longValue: ["iterations"] });
    if (f.unknown) return [badFlag("shred", f.unknown)];
    if (f.operands.length === 0) return [err(`shred: missing file operand\n${hint("shred")}`)];
    const passes = Number(f.get("n", "iterations") ?? 3);
    const zero = f.has("z", "zero");
    return f.operands.flatMap((name) => {
      const item = fs.getFile(name);
      if (!item) return [err(`shred: ${name}: failed to open for writing: ${fs.whyMissing(name)}`)];
      // It covers whole blocks of the disk.
      const size = Math.ceil(item.size / 4096) * 4096;
      const problem = save(fs, name, zero ? zeros(size) : Array.from({ length: size }, () => byteText(Math.floor(Math.random() * 256))).join(""));
      if (problem) return [err(`shred: ${name}: failed to open for writing: ${problem}`)];
      const total = passes + Number(zero);
      const said = f.has("v", "verbose") ? Array.from({ length: total }, (_, i) => info(`shred: ${name}: pass ${i + 1}/${total} (${zero && i === passes ? "000000" : "random"})...`)) : [];
      if (!f.has("u", "remove")) return said;
      fs.removeItem(name);
      return f.has("v", "verbose") ? [...said, info(`shred: ${name}: removing\nshred: ${name}: removed`)] : said;
    });
  },
};

export const fileops: Record<string, Command> = { truncate, mktemp, dd, install, shred };
