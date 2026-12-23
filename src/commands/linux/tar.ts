import { Command, TerminalLine } from "@/types/types";
import { ArchiveEntry, archiveKind, compress, Compression, contentSize, decompress, packTar, unpackTar } from "@/lib/archive";
import { strftime } from "@/lib/strftime";
import { globRegex } from "@/lib/glob";
import { CommandFs, err, flagProblem, info, joinPath, out, parseFlags, text } from "./util";

/** Every file under `path`, directories first, as archive entries. Links go in as links, unless they are to be followed. */
export const collectEntries = (fs: CommandFs, path: string, unreadable: (path: string) => void = () => {}, follow = false): ArchiveEntry[] | null => {
  const item = follow ? fs.getFile(path) : fs.getEntry(path);
  if (!item) return null;
  const clean = path.replace(/\/+$/, "").replace(/^\/+/, "") || ".";
  const meta = { permissions: item.permissions, owner: item.owner, group: item.group, modified: item.modified.toISOString() };
  if (item.type === "link") return [{ path: clean, target: item.target, ...meta }];
  if (!fs.can(path, "r")) {
    unreadable(path);
    return [];
  }
  if (item.type === "file") return [{ path: clean, content: item.content ?? "", ...meta }];
  return [
    { path: `${clean}/`, ...meta },
    ...fs.getDirectory(path).flatMap((child) => collectEntries(fs, joinPath(path, child.name), unreadable, follow) ?? []),
  ];
};

/** Write archive entries under `dir`, keeping their permissions. Returns the paths that failed. */
export const extractEntries = (fs: CommandFs, entries: ArchiveEntry[], dir: string): string[] => {
  const failed: string[] = [];
  for (const e of entries) {
    const target = joinPath(dir, e.path);
    if (e.path.endsWith("/")) {
      fs.createDirectory(target, true);
      continue;
    }
    const parent = target.slice(0, target.lastIndexOf("/"));
    if (parent) fs.createDirectory(parent, true);
    if (e.target !== undefined || fs.getEntry(target)?.type === "link") fs.removeItem(target);
    if (e.target !== undefined) {
      if (!fs.createLink(e.target, target)) failed.push(e.path);
    } else if (fs.createFile(target, e.content ?? "")) fs.setPermissions(target, e.permissions);
    else failed.push(e.path);
  }
  return failed;
};

/** Every run of directories in a path: what a pattern of --exclude may match. */
const partsOf = (path: string): string[] => {
  const names = path.replace(/\/+$/, "").split("/");
  return names.flatMap((_, from) => names.slice(from).map((_, n) => names.slice(from, from + n + 1).join("/")));
};

/** The entries without their first `count` directories. Those with no more than that are left out. */
const stripped = (entries: ArchiveEntry[], count: number): ArchiveEntry[] =>
  count === 0 ? entries : entries.map((e) => ({ ...e, path: e.path.split("/").slice(count).join("/") })).filter((e) => e.path !== "");

/** What -a makes of the name of the archive. */
const BY_NAME: Record<string, Compression> = { ".gz": "gzip", ".tgz": "gzip", ".bz2": "bzip2", ".tbz2": "bzip2", ".xz": "xz", ".txz": "xz" };

const USAGE = "Try 'tar --help' or 'tar --usage' for more information.";
const FAILED = "tar: Exiting with failure status due to previous errors";

export const tar: Command = {
  name: "tar",
  description: "Create, list and extract archives",
  execute: (args, session, _history, stdin) => {
    const fs = session as CommandFs;
    // The old style without a dash is still what most tutorials use: tar czf x.tgz dir
    const argv = args[0] && !args[0].startsWith("-") && /^[cxtzvfjJhaprk]+$/.test(args[0]) ? [`-${args[0]}`, ...args.slice(1)] : args;
    const o = parseFlags(argv, {
      bool: "cxtvzjJahpk",
      value: "fC",
      long: ["create", "extract", "get", "list", "verbose", "gzip", "gunzip", "bzip2", "xz", "auto-compress", "dereference", "preserve-permissions", "same-permissions"],
      longValue: ["file", "directory", "exclude", "strip-components"],
    });
    if (o.unknown || o.lacks) {
      session.status = 64;
      return [err(`${(flagProblem("tar", o)!).content.split("\n")[0]}\n${USAGE}`)];
    }
    const skipped = o.all("exclude").map((p) => globRegex(p.replace(/\/+$/, "")));
    const kept = (e: ArchiveEntry) => !skipped.some((pattern) => partsOf(e.path).some((part) => pattern.test(part)));
    const modes = [o.has("c", "create") && "c", o.has("x", "extract", "get") && "x", o.has("t", "list") && "t"].filter(Boolean);
    if (modes.length === 0) return [err(`tar: You must specify one of the '-Acdtrux', '--delete' or '--test-label' options\n${USAGE}`)];
    if (modes.length > 1) return [err(`tar: You may not specify more than one '-Acdtrux', '--delete' or '--test-label' option\n${USAGE}`)];

    const file = o.get("f", "file");
    const dir = o.get("C", "directory") ?? ".";
    const verbose = o.has("v", "verbose");
    const lines: TerminalLine[] = [];

    if (modes[0] === "c") {
      if (o.operands.length === 0) return [err(`tar: Cowardly refusing to create an empty archive\n${USAGE}`)];
      const entries: ArchiveEntry[] = [];
      let failed = false;
      for (const path of o.operands) {
        const found = collectEntries(fs, dir === "." ? path : joinPath(dir, path), (denied) => {
          lines.push(err(`tar: ${denied}: Cannot open: Permission denied`));
          failed = true;
        }, o.has("h", "dereference"));
        if (!found) {
          lines.push(err(`tar: ${path}: Cannot stat: ${fs.whyMissing(path)}`));
          failed = true;
          continue;
        }
        if (path.startsWith("/")) lines.push(info("tar: Removing leading `/' from member names"));
        // With -C the archive holds paths relative to that directory.
        const prefix = dir === "." ? "" : dir.replace(/^\/+|\/+$/g, "") + "/";
        entries.push(...found.map((e) => ({ ...e, path: prefix && e.path.startsWith(prefix) ? e.path.slice(prefix.length) : e.path })));
      }
      // The archive itself is never part of the archive.
      const own = file && entries.findIndex((e) => e.path === file);
      if (typeof own === "number" && own >= 0) entries.splice(own, 1);
      entries.splice(0, Infinity, ...entries.filter(kept));
      if (verbose) entries.forEach((e) => lines.push(out(e.path)));

      const packed = packTar(entries);
      const byName = o.has("a", "auto-compress") ? Object.entries(BY_NAME).find(([ending]) => file?.endsWith(ending))?.[1] : undefined;
      const squeeze = o.has("z", "gzip") ? "gzip" : o.has("j", "bzip2") ? "bzip2" : o.has("J", "xz") ? "xz" : byName;
      const content = squeeze ? compress(squeeze, packed) : packed;
      if (!file || file === "-") lines.push(...text(content));
      else if (!fs.createFile(file, content)) {
        return [...lines, err(`tar: ${file}: Cannot open: ${fs.problem}\ntar: Error is not recoverable: exiting now`)];
      }
      if (failed) lines.push(err(FAILED));
      return lines;
    }

    let content: string;
    if (!file || file === "-") content = stdin ?? "";
    else {
      const archive = fs.readForRedirect(file);
      if ("error" in archive) return [err(`tar: ${file}: Cannot ${archive.error === "Is a directory" ? "read" : "open"}: ${archive.error}\ntar: Error is not recoverable: exiting now`)];
      content = archive.content;
    }
    // Real tar works out the compression by itself when reading, with or without -z.
    const kind = archiveKind(content);
    const plain = kind === "gzip" || kind === "bzip2" || kind === "xz" ? decompress(kind, content) : content;
    const entries = plain === null ? null : unpackTar(plain);
    if (!entries) return [err(`tar: This does not look like a tar archive\n${FAILED}`)];

    const wanted = o.operands.map((p) => p.replace(/\/+$/, ""));
    const missing = wanted.filter((w) => !entries.some((e) => e.path.replace(/\/$/, "") === w || e.path.startsWith(`${w}/`)));
    const chosen = entries.filter((e) => kept(e) && (wanted.length === 0 || wanted.some((w) => e.path.replace(/\/$/, "") === w || e.path.startsWith(`${w}/`))));

    if (modes[0] === "t") {
      for (const e of chosen) {
        const size = e.content === undefined ? 0 : contentSize(e.content);
        const to = e.target === undefined ? "" : ` -> ${e.target}`;
        lines.push(out(verbose ? `${e.permissions} ${e.owner}/${e.group} ${String(size).padStart(9)} ${strftime("%F %H:%M", new Date(e.modified))} ${e.path}${to}` : e.path));
      }
    } else {
      if (!fs.isDirectory(dir)) return [err(`tar: ${dir}: Cannot open: No such file or directory\ntar: Error is not recoverable: exiting now`)];
      if (verbose) chosen.forEach((e) => lines.push(out(e.path)));
      extractEntries(fs, stripped(chosen, Number(o.get("strip-components") ?? 0)), dir).forEach((p) => lines.push(err(`tar: ${p}: Cannot open: ${fs.problem}`)));
    }
    missing.forEach((m) => lines.push(err(`tar: ${m}: Not found in archive`)));
    if (missing.length) lines.push(err(FAILED));
    return lines;
  },
};
