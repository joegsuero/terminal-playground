/**
 * Programs an image may not have, and `apt-get` and `apk` to install them.
 * Images are small on purpose: finding out that `curl` or `ps` is missing, and
 * adding it, is part of learning Docker.
 */
import type { ContainerSession } from "@/lib/ContainerSession";
import { BINARY, newFile } from "@/lib/vfs";
import type { Command } from "@/types/types";
import { err, info, lines, parseFlags } from "@/commands/linux/util";
import type { Os } from "./catalog";

/** Package -> the programs it brings. The first name is Debian's, the second Alpine's when it differs. */
const PACKAGES: { deb: string; apk?: string; programs: string[] }[] = [
  { deb: "curl", programs: ["curl"] },
  { deb: "wget", programs: ["wget"] },
  { deb: "iputils-ping", apk: "iputils", programs: ["ping"] },
  { deb: "traceroute", programs: ["traceroute"] },
  { deb: "openssh-client", programs: ["ssh", "scp"] },
  { deb: "dnsutils", apk: "bind-tools", programs: ["nslookup"] },
  { deb: "iproute2", programs: ["ss"] },
  { deb: "net-tools", programs: ["netstat"] },
  { deb: "vim", programs: ["vim", "vi"] },
  { deb: "nano", programs: ["nano"] },
  { deb: "less", programs: ["less"] },
  { deb: "man-db", apk: "mandoc", programs: ["man"] },
  { deb: "procps", programs: ["ps", "top", "free", "uptime", "pgrep", "pkill"] },
  { deb: "sudo", programs: ["sudo"] },
  { deb: "tree", programs: ["tree"] },
  { deb: "file", programs: ["file"] },
  { deb: "zip", programs: ["zip"] },
  { deb: "unzip", programs: ["unzip"] },
  { deb: "bash", programs: ["bash"] },
  // These install, but there is nothing here to run them.
  { deb: "git", programs: ["git"] },
  { deb: "jq", programs: ["jq"] },
  { deb: "make", programs: ["make"] },
  { deb: "gcc", programs: ["gcc"] },
  { deb: "g++", programs: ["g++"] },
  { deb: "build-essential", apk: "build-base", programs: ["gcc", "g++", "make"] },
  { deb: "python3", programs: ["python3"] },
  { deb: "nodejs", programs: ["node"] },
  { deb: "npm", programs: ["npm"] },
  { deb: "python3-pip", apk: "py3-pip", programs: ["pip", "pip3"] },
  { deb: "ca-certificates", programs: [] },
  { deb: "gnupg", programs: ["gpg"] },
  { deb: "tzdata", programs: [] },
  { deb: "openssl", programs: ["openssl"] },
];

/** Programs of the shell that an image only has when something put them there. */
export const OPTIONAL = new Set(PACKAGES.flatMap((p) => p.programs));
/** The ones BusyBox brings, so Alpine has them from the start. */
export const BUSYBOX = ["wget", "ping", "traceroute", "vi", "less", "ps", "top", "free", "uptime", "pgrep", "pkill", "unzip", "nslookup", "netstat"];

const packageOf = (program: string, os: Os): string | undefined => {
  const p = PACKAGES.find((x) => x.programs.includes(program));
  return p && (os === "alpine" ? p.apk ?? p.deb : p.deb);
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

const install = (session: ContainerSession, programs: string[]) => {
  for (const p of programs) if (!session.findBinary(p)) session.vfs.put(`/usr/bin/${p}`, executable());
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
      case "update":
        session.vfs.put(LISTS, newFile("", PACKAGES.map((p) => `Package: ${p.deb}\n`).join(""), "root"));
        return quiet ? [] : lines(["Get:1 http://deb.debian.org/debian stable InRelease [151 kB]", "Get:2 http://deb.debian.org/debian stable/main amd64 Packages [8786 kB]", "Fetched 8937 kB in 1s (8937 kB/s)", "Reading package lists... Done"]);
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
        const fresh = found.filter((p) => !has(session, INSTALLED, p!.deb));
        fresh.forEach((p) => install(session, p!.programs));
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
        names.flatMap((n) => PACKAGES.find((p) => p.deb === n)?.programs ?? []).forEach((p) => session.vfs.remove(`/usr/bin/${p}`));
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
    const fetched = lines(["fetch https://dl-cdn.alpinelinux.org/alpine/v3.19/main/x86_64/APKINDEX.tar.gz", "fetch https://dl-cdn.alpinelinux.org/alpine/v3.19/community/x86_64/APKINDEX.tar.gz"]);
    const count = () => 15 + (session.getFile(WORLD)?.content ?? "").split("\n").filter(Boolean).length;
    if (action === "update") return [...fetched, ...lines(["OK: 22983 distinct packages available"])];
    if (action === "info") return lines((session.getFile(WORLD)?.content ?? "").split("\n").filter(Boolean));
    if (action === "add") {
      const found = names.map((n) => PACKAGES.find((p) => (p.apk ?? p.deb) === n.split("=")[0]));
      const missing = names.filter((_, i) => !found[i]);
      if (missing.length > 0) return [...fetched, err(`ERROR: unable to select packages:\n${missing.map((n) => `  ${n} (no such package):\n    required by: world[${n}]`).join("\n")}`)];
      const fresh = found.filter((p) => !has(session, WORLD, p!.apk ?? p!.deb));
      fresh.forEach((p) => install(session, p!.programs));
      addTo(session, WORLD, fresh.map((p) => p!.apk ?? p!.deb));
      return [...fetched, ...lines([...fresh.map((p, i) => `(${i + 1}/${fresh.length}) Installing ${p!.apk ?? p!.deb}`), ...(fresh.length > 0 ? ["Executing busybox-1.36.1-r15.trigger"] : []), `OK: ${8 + fresh.length * 3} MiB in ${count()} packages`])];
    }
    if (action === "del") {
      names.flatMap((n) => PACKAGES.find((p) => (p.apk ?? p.deb) === n)?.programs ?? []).forEach((p) => session.vfs.remove(`/usr/bin/${p}`));
      return lines(names.map((n, i) => `(${i + 1}/${names.length}) Purging ${n}`));
    }
    return [info("apk-tools 2.14.0, compiled for x86_64.\n\nusage: apk [<OPTIONS>...] COMMAND [<ARGUMENTS>...]\n\n  add  del  info  update")];
  },
};

export const packageManagers: Record<string, Command> = { "apt-get": aptGet, apt: aptGet, apk };
