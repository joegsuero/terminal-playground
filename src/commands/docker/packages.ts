/**
 * Programs an image may not have, and `apt-get` and `apk` to install them.
 * Images are small on purpose: finding out that `curl` or `ps` is missing, and
 * adding it, is part of learning Docker.
 */
import type { ContainerSession } from "@/lib/ContainerSession";
import { directoryOf, findPackage, PACKAGES as ALL } from "@/lib/packages";
import { BUILTIN_PROGRAMS } from "@/lib/ShellSession";
import { BINARY, newFile } from "@/lib/vfs";
import type { Command } from "@/types/types";
import { commands } from "@/commands/linux";
import { configure } from "@/commands/linux/packages";
import { err, info, lines, parseFlags } from "@/commands/linux/util";
import type { Os } from "./catalog";

interface ImagePackage {
  deb: string;
  apk: string;
  /** What it brings, with what it needs. */
  programs: string[];
  /** Every Debian has it. */
  base: boolean;
}

/** Packages of a Debian image that it could work without. */
const USUAL = ["adduser", "apt", "mount", "sysvinit-utils"];
const PACKAGES: ImagePackage[] = ALL.filter((p) => !p.special).map((p) => ({
  deb: p.name,
  apk: p.apk ?? p.name,
  programs: [p, ...(p.depends ?? []).flatMap((d) => findPackage(d) ?? [])].filter((x) => !x.essential || x === p).flatMap((x) => x.programs),
  base: Boolean(p.essential) || USUAL.includes(p.name),
}));

/** The commands BusyBox has inside, by the directory where Alpine has a link for each. */
const APPLETS: Record<string, string> = {
  "/bin": "arch ash base64 cat chgrp chmod chown cp date dd df dmesg echo egrep false fgrep grep gunzip gzip hostname kill ln ls mkdir mktemp more mount mv netstat nice pidof ping printenv ps pwd rev rm rmdir run-parts sed sh sleep stat su sync tar touch true umount uname watch zcat",
  "/sbin": "ifconfig ip",
  "/usr/sbin": "addgroup adduser delgroup deluser",
  "/usr/bin": "[ awk basename bc bunzip2 bzcat bzip2 cal cksum clear cmp comm crontab cut diff dirname dos2unix du env expand expr factor find fold free fuser groups hd head hexdump id install killall last less logger lsof md5sum nc nl nohup nproc nslookup od passwd paste pgrep pkill pstree readlink realpath renice seq setsid sha1sum sha256sum sha512sum shred shuf sort split strings tac tail tee test timeout top tr traceroute tree truncate tty unexpand uniq unix2dos unlink unxz unzip uptime vi wc wget which who whoami whois xargs xxd xzcat yes",
};
export const BUSYBOX = "/bin/busybox";

const SHELLS = new Set(["sh", "ash", "bash"]);
const runs = (name: string) => Object.hasOwn(commands, name) || BUILTIN_PROGRAMS.includes(name) || SHELLS.has(name);

/** The programs of an image without anything of its own: path -> the program it is a link to, or null. */
export const systemPrograms = (os: Os): [path: string, target: string | null][] => {
  if (os === "alpine")
    return [[BUSYBOX, null], ["/sbin/apk", null], ["/usr/bin/getent", null], ...Object.entries(APPLETS).flatMap(([dir, names]) => names.split(" ").filter(runs).map((n): [string, string] => [`${dir}/${n}`, BUSYBOX]))];
  return PACKAGES.filter((p) => p.base).flatMap((p) => p.programs).filter((n) => runs(n) || Object.hasOwn(packageManagers, n)).map((n) => [`${directoryOf(n)}/${n}`, null]);
};
/** The applets the playground can run. */
export const applets = () => Object.values(APPLETS).flatMap((names) => names.split(" ")).filter(runs).sort();

const packageOf = (program: string, os: Os): string | undefined => {
  const p = PACKAGES.find((x) => findPackage(x.deb)!.programs.includes(program));
  return p && (os === "alpine" ? p.apk : p.base ? undefined : p.deb);
};

/** How to get a program that is missing. */
export const installHint = (program: string, os: Os): string | undefined => {
  const name = packageOf(program, os);
  if (!name) return undefined;
  return `(this image does not bring ${program}. To add it: ${os === "alpine" ? `apk add ${name}` : `apt-get update && apt-get install -y ${name}`})`;
};

export const executable = (content = BINARY) => newFile("", content, "root", "-rwxr-xr-x");

const LISTS = "/var/lib/apt/lists/deb.debian.org_dists_stable_main_Packages";
const INSTALLED = "/var/lib/dpkg/status";
const WORLD = "/etc/apk/world";

const addTo = (session: ContainerSession, path: string, names: string[]) => {
  const now = session.getFile(path)?.content ?? "";
  session.vfs.put(path, newFile("", now + names.map((n) => `${n}\n`).join(""), "root"));
};
const has = (session: ContainerSession, path: string, name: string) => (session.getFile(path)?.content ?? "").split("\n").includes(name);

const release = (session: ContainerSession) => session.getFile("/etc/os-release")?.content ?? "";

const install = (session: ContainerSession, { deb, programs }: ImagePackage) => {
  for (const p of programs) {
    const found = session.findBinary(p);
    // It takes the place of what BusyBox has with that name.
    if (!found || session.isApplet(found)) session.vfs.put(`${found?.startsWith("/usr/") ? found : `/usr/bin/${p}`}`, executable());
  }
  configure(session, findPackage(deb)!);
};

const aptGet: Command = {
  name: "apt-get",
  description: "Install packages",
  ownHelp: true,
  execute: (args, session: ContainerSession) => {
    const f = parseFlags(args, { bool: "yqV", value: "o", long: ["yes", "quiet", "no-install-recommends", "assume-yes", "purge"] });
    const [action, ...names] = f.operands;
    if (action === undefined || args.includes("--help")) return lines(["apt 2.6.1 (amd64)", "Usage: apt-get [options] command", "", "Most used commands:", "  update - Retrieve new lists of packages", "  install - Install new packages", "  remove - Remove packages", "  clean - Erase downloaded archive files"]);
    if (session.user.uid !== 0) return [err("E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)\nE: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend), are you root?")];
    const quiet = f.has("q", "quiet") && args.some((a) => /qq/.test(a));
    switch (action) {
      case "update": {
        const mirror = `${/^ID=ubuntu$/m.test(release(session)) ? "http://archive.ubuntu.com/ubuntu" : "http://deb.debian.org/debian"} ${release(session).match(/^VERSION_CODENAME=(.*)$/m)?.[1] ?? "stable"}`;
        session.vfs.put(LISTS, newFile("", PACKAGES.map((p) => `Package: ${p.deb}\n`).join(""), "root"));
        return quiet ? [] : lines([`Get:1 ${mirror} InRelease [151 kB]`, `Get:2 ${mirror}/main amd64 Packages [8786 kB]`, "Fetched 8937 kB in 1s (8937 kB/s)", "Reading package lists... Done"]);
      }
      case "install": {
        const known = session.vfs.exists(LISTS);
        const found = names.map((n) => PACKAGES.find((p) => p.deb === n.split("=")[0]));
        const missing = names.filter((_, i) => !known || !found[i]);
        const head = quiet ? [] : lines(["Reading package lists... Done", "Building dependency tree... Done"]);
        if (missing.length > 0) {
          // The lists are not in the image: this is the error everyone meets first.
          session.status = 100;
          return [...head, err(missing.map((n) => `E: Unable to locate package ${n}`).join("\n"))];
        }
        const fresh = found.filter((p) => !p!.base && !has(session, INSTALLED, p!.deb));
        fresh.forEach((p) => install(session, p!));
        addTo(session, INSTALLED, fresh.map((p) => p!.deb));
        if (quiet) return [];
        return [
          ...head,
          ...lines([
            ...found.filter((p) => !fresh.includes(p)).map((p) => `${p!.deb} is already the newest version.`),
            ...(fresh.length > 0 ? ["The following NEW packages will be installed:", `  ${fresh.map((p) => p!.deb).join(" ")}`] : []),
            `0 upgraded, ${fresh.length} newly installed, 0 to remove and 0 not upgraded.`,
            ...fresh.map((p) => `Setting up ${p!.deb} ...`),
          ]),
        ];
      }
      case "remove":
      case "purge":
        names.flatMap((n) => PACKAGES.find((p) => p.deb === n && !p.base)?.programs ?? []).forEach((p) => session.vfs.remove(`/usr/bin/${p}`));
        return lines([`0 upgraded, 0 newly installed, ${names.length} to remove and 0 not upgraded.`]);
      case "clean":
      case "autoclean":
        return [];
      case "upgrade":
      case "autoremove":
        return lines(["0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded."]);
      default:
        return [err(`E: Invalid operation ${action}`)];
    }
  },
};

const apk: Command = {
  name: "apk",
  description: "Install packages",
  ownHelp: true,
  execute: (args, session: ContainerSession) => {
    const f = parseFlags(args, { bool: "Uuq", value: "t", long: ["no-cache", "update", "quiet"], longValue: ["virtual"] });
    const [action, ...names] = f.operands;
    const fetched = f.has("q", "quiet") ? [] : lines(["main", "community"].map((part) => `fetch https://dl-cdn.alpinelinux.org/alpine/${release(session).match(/v\d+\.\d+/)?.[0] ?? "v3.19"}/${part}/x86_64/APKINDEX.tar.gz`));
    const count = () => 15 + (session.getFile(WORLD)?.content ?? "").split("\n").filter(Boolean).length;
    if (action === "update") return [...fetched, ...lines(["OK: 22983 distinct packages available"])];
    if (action === "info") return lines((session.getFile(WORLD)?.content ?? "").split("\n").filter(Boolean));
    if (action === "add") {
      const found = names.map((n) => PACKAGES.find((p) => p.apk === n.split("=")[0]));
      const missing = names.filter((_, i) => !found[i]);
      if (missing.length > 0) return [...fetched, err(`ERROR: unable to select packages:\n${missing.map((n) => `  ${n} (no such package):\n    required by: world[${n}]`).join("\n")}`)];
      const fresh = found.filter((p) => !has(session, WORLD, p!.apk));
      fresh.forEach((p) => install(session, p!));
      addTo(session, WORLD, fresh.map((p) => p!.apk));
      if (f.has("q", "quiet")) return [];
      return [...fetched, ...lines([...fresh.map((p, i) => `(${i + 1}/${fresh.length}) Installing ${p!.apk}`), ...(fresh.length > 0 ? ["Executing busybox-1.36.1-r15.trigger"] : []), `OK: ${8 + fresh.length * 3} MiB in ${count()} packages`])];
    }
    if (action === "del") {
      names.flatMap((n) => PACKAGES.find((p) => p.apk === n)?.programs ?? []).forEach((p) => session.vfs.remove(`/usr/bin/${p}`));
      return lines(names.map((n, i) => `(${i + 1}/${names.length}) Purging ${n}`));
    }
    return [info("apk-tools 2.14.0, compiled for x86_64.\n\nusage: apk [<OPTIONS>...] COMMAND [<ARGUMENTS>...]\n\n  add  del  info  update")];
  },
};

export const packageManagers: Record<string, Command> = { "apt-get": aptGet, apt: aptGet, apk };
