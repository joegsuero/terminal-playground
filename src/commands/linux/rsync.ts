/** rsync between two directories of this computer. */
import { byteLength } from "@/lib/bytes";
import { globRegex } from "@/lib/glob";
import type { ShellSession } from "@/lib/ShellSession";
import type { FileSystemItem } from "@/lib/vfs";
import type { Command, TerminalLine } from "@/types/types";
import { baseName, err, joinPath, lines, note, parseFlags, save, setTime } from "./util";

const LONG = ["archive", "recursive", "verbose", "dry-run", "delete", "compress", "human-readable", "progress", "update", "times", "perms", "quiet", "checksum", "stats", "ignore-existing", "existing", "itemize-changes", "delete-after", "delete-before", "remove-source-files", "partial", "links", "copy-links", "owner", "group", "mkpath"];

/** An --exclude or --include, as a test on the path from the start of the copy. */
const rule = (pattern: string): ((path: string, dir: boolean) => boolean) => {
  const onlyDirs = pattern.endsWith("/");
  const bare = pattern.replace(/\/$/, "");
  // With a slash inside it is about the path; without one, about any name.
  const anchored = bare.startsWith("/");
  const regex = globRegex(bare.replace(/^\//, ""));
  return (path, dir) => (!onlyDirs || dir) && (anchored ? regex.test(path) : bare.includes("/") ? regex.test(path) || regex.test(path.split("/").slice(-bare.split("/").length).join("/")) : regex.test(baseName(path)));
};

const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ",");
const readable = (n: number) => {
  const i = n < 1000 ? 0 : n < 1e6 ? 1 : n < 1e9 ? 2 : 3;
  return i === 0 ? grouped(n) : `${(n / 1000 ** i).toFixed(2)}${"KMG"[i - 1]}`;
};

export const rsync: Command = {
  name: "rsync",
  description: "Copy what changed from one directory to another",
  execute: (args, fs: ShellSession) => {
    const f = parseFlags(args, { bool: "avrntpzhPuqcogDlLWiHAXS", value: "ef", long: LONG, longValue: ["exclude", "include", "exclude-from", "rsh", "filter", "bwlimit", "max-size", "chmod"] });
    const fail = (message: string, code: number, where = "main.c(1330)") => {
      fs.status = code;
      return [err(`${message}\nrsync error: ${code === 1 ? "syntax or usage error" : code === 23 ? "some files/attrs were not transferred (see previous errors)" : "unexplained error"} (code ${code}) at ${where} [client=3.2.7]`)];
    };
    if (f.unknown) return fail(`rsync: ${f.unknown.startsWith("--") ? f.unknown : `-${f.unknown}`}: unknown option`, 1, "main.c(1795)");
    if (f.operands.length === 0) return fail("rsync  version 3.2.7  protocol version 31\nUsage: rsync [OPTION]... SRC [SRC]... DEST", 1);
    const remote = f.operands.find((o) => /^[\w.@-]+:/.test(o));
    if (remote) {
      fs.status = 255;
      return [err(`ssh: connect to host ${remote.replace(/^.*@/, "").split(":")[0]} port 22: Connection refused\nrsync: connection unexpectedly closed (0 bytes received so far) [Receiver]\nrsync error: unexplained error (code 255) at io.c(231) [Receiver=3.2.7]`), note("The playground has no other computers: rsync works between directories here.")];
    }
    const has = (short: string, long: string) => f.has(short, long);
    const archive = has("a", "archive");
    const recursive = archive || has("r", "recursive");
    const times = archive || has("t", "times");
    const dry = has("n", "dry-run");
    const verbose = has("v", "verbose") || has("i", "itemize-changes");
    const quiet = has("q", "quiet");
    const progress = f.has("P", "progress");
    const listing = f.operands.length === 1;
    const sources = listing ? f.operands : f.operands.slice(0, -1);
    const dest = listing ? "" : f.operands[f.operands.length - 1];

    const excluded: string[] = [];
    const rules: { include: boolean; test: ReturnType<typeof rule> }[] = [];
    for (const [name, value] of f.given) {
      if (name === "exclude" || name === "include") rules.push({ include: name === "include", test: rule(value as string) });
      if (name !== "exclude-from") continue;
      const file = fs.readForRedirect(value as string);
      if ("error" in file) return fail(`rsync: [client] failed to open exclude file ${value}: ${file.error} (2)`, 11, "exclude.c(1467)");
      for (const line of file.content.split("\n")) if (line.trim() && !/^[#;]/.test(line)) rules.push({ include: false, test: rule(line.trim()) });
    }
    /** The first rule that matches decides. */
    const wanted = (path: string, dir: boolean) => {
      const found = rules.find((r) => r.test(path, dir));
      if (found && !found.include) excluded.push(path);
      return found?.include ?? true;
    };

    const said: string[] = [];
    const skipped: string[] = [];
    const problems: TerminalLine[] = [];
    let total = 0;
    let moved = 0;
    let count = 0;
    /** What is copied, by its path in the destination. */
    const kept = new Set<string>();
    const cleaned: string[] = [];

    let created = "";

    const copyFile = (from: string, to: string, shown: string, item: FileSystemItem) => {
      total += item.size;
      const old = fs.getFile(to);
      const same = old && old.type === "file" && old.size === item.size && (has("c", "checksum") ? old.content === item.content : Math.floor(old.modified.getTime() / 1000) === Math.floor(item.modified.getTime() / 1000));
      if (same || (old && f.has("ignore-existing")) || (!old && f.has("existing")) || (old && has("u", "update") && old.modified > item.modified)) return;
      if (!fs.can(from, "r")) {
        problems.push(err(`rsync: [sender] send_files failed to open "${fs.resolvePath(from)}": Permission denied (13)`));
        return;
      }
      if (verbose || progress) said.push(f.has("i", "itemize-changes") ? `>f${old ? `.${old.size === item.size ? "." : "s"}t......` : "+++++++++"} ${shown}` : shown);
      if (progress && !dry) said.push(`${grouped(item.size).padStart(15)} 100%    0.00kB/s    0:00:00 (xfr#${count + 1}, to-chk=0/${count + 1})`);
      moved += item.size;
      count++;
      if (dry) return;
      const problem = save(fs, to, item.content ?? "");
      if (problem) {
        problems.push(err(`rsync: [receiver] mkstemp "${fs.resolvePath(to)}" failed: ${problem} (13)`));
        return;
      }
      if (archive || has("p", "perms") || !old) fs.setPermissions(to, item.permissions);
      if (times) setTime(fs, to, item.modified);
      if (f.has("remove-source-files")) fs.removeItem(from);
    };

    /** A link goes as a link with -l, which -a includes, and is left out without it. */
    const copyLink = (to: string, shown: string, item: FileSystemItem) => {
      if (!archive && !has("l", "links")) return void skipped.push(`skipping non-regular file "${shown}"`);
      const old = fs.getEntry(to);
      if (old?.type === "link" && old.target === item.target) return;
      if (verbose) said.push(`${f.has("i", "itemize-changes") ? `cL${old ? "c.t......" : "+++++++++"} ` : ""}${shown} -> ${item.target}`);
      if (dry) return;
      if (old) fs.removeItem(to, true);
      if (!fs.createLink(item.target!, to)) problems.push(err(`rsync: [generator] symlink "${fs.resolvePath(to)}" -> "${item.target}" failed: ${fs.problem} (13)`));
      else if (times) setTime(fs, to, item.modified);
    };
    /** What is at a path: with -L, what its links lead to. */
    const at = (path: string) => (has("L", "copy-links") ? fs.getFile(path) : null) ?? fs.getEntry(path);

    const copyDirectory = (from: string, to: string, path: string) => {
      const item = fs.getFile(from)!;
      const fresh = !fs.pathExists(to) || (path === "" && created !== "");
      if (!fs.pathExists(to) && !dry && !fs.createDirectory(to)) {
        problems.push(err(`rsync: [receiver] mkdir "${fs.resolvePath(to)}" failed: ${fs.problem} (13)`));
        return;
      }
      const changed = fresh || (times && Math.floor((fs.getFile(to)?.modified.getTime() ?? 0) / 1000) !== Math.floor(item.modified.getTime() / 1000));
      if (changed && verbose) said.push(f.has("i", "itemize-changes") ? `${fresh ? "cd+++++++++" : ".d..t......"} ${path === "" ? "./" : `${path}/`}` : path === "" ? "./" : `${path}/`);
      cleaned.push(to);
      const inside = fs.getDirectory(from).map((i) => ({ ...at(joinPath(from, i.name))!, name: i.name })).sort((a, b) => Number(a.type === "directory") - Number(b.type === "directory") || (a.name < b.name ? -1 : 1));
      for (const child of inside) {
        const shown = path ? `${path}/${child.name}` : child.name;
        const dir = child.type === "directory";
        if (!wanted(shown, dir)) {
          kept.add(fs.resolvePath(joinPath(to, child.name)));
          continue;
        }
        kept.add(fs.resolvePath(joinPath(to, child.name)));
        if (dir) copyDirectory(joinPath(from, child.name), joinPath(to, child.name), shown);
        else if (child.type === "link") copyLink(joinPath(to, child.name), shown, child);
        else copyFile(joinPath(from, child.name), joinPath(to, child.name), shown, child);
      }
      if (times && !dry) setTime(fs, to, item.modified);
    };

    const missing: TerminalLine[] = [];
    const known = sources.filter((s) => {
      if (fs.getEntry(s)) return true;
      missing.push(err(`rsync: [sender] link_stat "${fs.resolvePath(s)}" failed: ${fs.whyMissing(s)} (2)`));
      return false;
    });
    if (listing) return known.length === 0 ? [...missing, ...fail("", 23)] : fail("rsync: give a destination too: the playground does not list with one path", 1);

    const several = known.length > 1 || known.some((s) => fs.isDirectory(s)) || dest.endsWith("/");
    if (known.length > 0 && several && !fs.pathExists(dest) && recursive) {
      if (!fs.isDirectory(joinPath(dest.replace(/\/+$/, "") || "/", "..")) && !f.has("mkpath")) return fail(`rsync: [Receiver] mkdir "${fs.resolvePath(dest)}" failed: No such file or directory (2)`, 11, "main.c(787)");
      created = `created directory ${dest.replace(/(.)\/+$/, "$1")}`;
      if (!dry) fs.createDirectory(dest, f.has("mkpath"));
    }
    for (const source of known) {
      const item = (source.endsWith("/") ? fs.getFile(source) : at(source))!;
      if (item.type !== "directory") {
        const to = several || fs.isDirectory(dest) ? joinPath(dest, baseName(source)) : dest;
        if (item.type === "link") copyLink(to, baseName(source), item);
        else copyFile(source, to, baseName(source), item);
        continue;
      }
      if (!recursive) {
        skipped.push(`skipping directory ${source.replace(/(.)\/+$/, "$1")}`);
        continue;
      }
      // "dir/" is what it holds; "dir" is the directory itself.
      if (/(^|\/)\.{0,2}$|\/$/.test(source)) copyDirectory(source, dest, "");
      else if (wanted(baseName(source), true)) copyDirectory(source, joinPath(dest, baseName(source)), baseName(source));
    }

    const removed: string[] = [];
    if ((f.has("delete") || f.has("delete-after") || f.has("delete-before")) && problems.length === 0 && missing.length === 0) {
      const root = fs.resolvePath(dest);
      for (const dir of cleaned) for (const child of [...fs.getDirectory(dir)].sort((a, b) => (a.name > b.name ? -1 : 1))) {
        const path = fs.resolvePath(joinPath(dir, child.name));
        if (kept.has(path)) continue;
        const shown = (p: string, isDir: boolean) => removed.push(`deleting ${p.slice(root.length + 1)}${isDir ? "/" : ""}`);
        const inside = (p: string): void => [...fs.getDirectory(p)].reverse().forEach((c) => {
          if (c.type === "directory") inside(joinPath(p, c.name));
          shown(joinPath(p, c.name), c.type === "directory");
        });
        if (child.type === "directory") inside(path);
        shown(path, child.type === "directory");
        if (!dry) fs.removeItem(path, true);
      }
    }

    fs.status = missing.length + problems.length > 0 ? 23 : 0;
    const end = missing.length + problems.length > 0 ? [err("rsync error: some files/attrs were not transferred (see previous errors) (code 23) at main.c(1338) [sender=3.2.7]")] : [];
    const sent = 90 + moved + 60 * (count + cleaned.length) + byteLength(said.join(""));
    const received = 19 * (count + 1);
    const amount = f.has("h", "human-readable", "P") ? readable : grouped;
    const summary = [
      ...(verbose || progress ? [...(quiet ? [] : ["sending incremental file list"]), ...(created ? [created] : []), ...removed, ...said] : []),
      ...(f.has("stats") ? ["", `Number of regular files transferred: ${grouped(count)}`, `Total file size: ${grouped(total)} bytes`, `Total transferred file size: ${grouped(moved)} bytes`] : []),
      ...(has("v", "verbose") || progress || f.has("stats") ? ["", `sent ${amount(sent)} bytes  received ${amount(received)} bytes  ${amount((sent + received) * 2)}.00 bytes/sec`, `total size is ${amount(total)}  speedup is ${(total / (sent + received)).toFixed(2)}${dry ? " (DRY RUN)" : ""}`] : []),
    ];
    return [...lines(skipped), ...missing, ...(quiet ? [] : lines(summary)), ...problems, ...end];
  },
};
