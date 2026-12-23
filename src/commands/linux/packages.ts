/** Installing programs: apt, apt-get, apt-cache and dpkg. */
import { Command, TerminalLine } from "@/types/types";
import { findPackage, Package, PACKAGES, Packages } from "@/lib/packages";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { strftime } from "@/lib/strftime";
import { UNIT_FILES } from "@/lib/unitFiles";
import { newFile, newLink } from "@/lib/vfs";
import { err, info, lines, note, ParsedFlags, parseFlags, yes } from "./util";

const MIRROR = "http://archive.ubuntu.com/ubuntu";
/** Newer versions the mirror has, for `apt upgrade` to bring. */
const NEWER: Record<string, string> = { curl: "8.5.0-2ubuntu10.7", openssl: "3.0.13-0ubuntu3.5", tzdata: "2025b-0ubuntu0.24.04.1", vim: "2:9.1.0016-1ubuntu7.8" };
const EVERYWHERE = new Set(["adduser", "ca-certificates", "cowsay", "lolcat", "npm", "python3-pip", "tzdata"]);
const UNIVERSE = new Set(["cowsay", "figlet", "fortune-mod", "lolcat", "nodejs", "npm", "python3-pip", "sl", "tree"]);

const archOf = (p: Package) => (EVERYWHERE.has(p.name) ? "all" : "amd64");
const areaOf = (p: Package) => `noble/${UNIVERSE.has(p.name) ? "universe" : "main"}`;
/** Bytes to fetch: packages travel compressed. */
const download = (p: Package) => Math.round(p.size * 1024 * 0.31);

/** 18.6 kB, 1,424 kB, 12.1 MB */
const amount = (bytes: number): string => {
  let n = bytes;
  let i = 0;
  while (n >= 10_000 && i < 3) {
    n /= 1000;
    i++;
  }
  if (i === 0 && n >= 100) [n, i] = [n / 1000, 1];
  return `${n < 100 && i > 0 ? n.toFixed(1) : Math.round(n).toLocaleString("en-US")} ${["B", "kB", "MB", "GB"][i]}`;
};

/** What is installed here. A container has the programs of its image, and what was added. */
class Installed {
  private readonly packages?: Packages;
  constructor(private readonly session: ShellSession) {
    this.packages = session.machine.packages;
  }
  has(p: Package): boolean {
    if (this.packages) return this.packages.isInstalled(p);
    return p.essential || (this.session.getFile("/var/lib/dpkg/status")?.content ?? "").split("\n").includes(p.name) || p.programs.some((n) => this.session.vfs.exists(`/usr/bin/${n}`));
  }
  list(): Package[] {
    return PACKAGES.filter((p) => this.has(p));
  }
  version(p: Package): string {
    return this.session.vfs.state.upgraded?.includes(p.name) ? NEWER[p.name] : p.version;
  }
  /** The version the mirror offers, as far as this computer knows. */
  candidate(p: Package): string {
    return (this.session.vfs.state.updated && NEWER[p.name]) || this.version(p);
  }
  upgradable(): Package[] {
    return this.list().filter((p) => this.candidate(p) !== this.version(p));
  }
  files(p: Package): string[] {
    return this.packages?.filesOf(p) ?? p.programs.map((n) => `/usr/bin/${n}`);
  }
}

/** The packages these need, themselves included, those needed first. */
const withNeeds = (list: Package[]): Package[] => {
  const all: Package[] = [];
  const visit = (p: Package) => {
    if (all.includes(p)) return;
    p.depends?.map(findPackage).forEach((d) => d && visit(d));
    all.push(p);
  };
  list.forEach(visit);
  return all;
};

/** Names in columns two spaces in, as apt lists them. */
const named = (names: string[]): string[] => {
  const rows: string[] = [];
  let line = " ";
  for (const n of [...names].sort()) {
    if (line.length + 1 + n.length > 79) {
      rows.push(line);
      line = " ";
    }
    line += ` ${n}`;
  }
  return [...rows, line];
};

const append = (session: ShellSession, path: string, content: string) => session.machine.journal.append(path, content);
const dpkgLog = (session: ShellSession, content: string) => append(session, "/var/log/dpkg.log", `${strftime("%F %T", new Date())} ${content}\n`);

/** Put the configuration of a package in its place, where there is none. */
export const configure = (session: ShellSession, p: Package) => {
  const { vfs } = session;
  for (const [path, content] of Object.entries(p.config ?? {})) {
    const at = path.replace(/\/$/, "");
    if (vfs.getItem(at)) continue;
    const parent = at.slice(0, at.lastIndexOf("/"));
    if (!vfs.exists(parent)) session.createDirectory(parent, true);
    if (path.endsWith("/")) session.createDirectory(at, true);
    else vfs.put(at, content.startsWith("-> ") ? newLink("", content.slice(3), "root") : newFile("", content, "root"));
  }
};

const LOCKED = "E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)\nE: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend), are you root?";

const HELP = `apt 2.8.3 (amd64)
Usage: apt [options] command

apt is a commandline package manager and provides commands for
searching and managing as well as querying information about packages.
It provides the same functionality as the specialized APT tools,
like apt-get and apt-cache, but enables options more suitable for
interactive use by default.

Most used commands:
  list - list packages based on package names
  search - search in package descriptions
  show - show package details
  install - install packages
  reinstall - reinstall packages
  remove - remove packages
  autoremove - automatically remove all unused packages
  update - update list of available packages
  upgrade - upgrade the system by installing/upgrading packages
  full-upgrade - upgrade the system by removing/installing/upgrading packages
  edit-sources - edit the source information file
  satisfy - satisfy dependency strings

See apt(8) for more information about the available commands.
Configuration options and syntax is detailed in apt.conf(5).
Information about how to configure sources can be found in sources.list(5).
Package and version choices can be expressed via apt_preferences(5).
Security details are available in apt-secure(8).
                                        This APT has Super Cow Powers.`;

const record = (p: Package, here: Installed, full: boolean): string[] => {
  const installed = here.has(p);
  return [
    `Package: ${p.name}`,
    `Version: ${here.candidate(p)}`,
    `Priority: ${p.essential ? "required" : "optional"}`,
    ...(p.essential ? ["Essential: yes"] : []),
    `Section: ${UNIVERSE.has(p.name) ? "universe/" : ""}${p.section}`,
    "Origin: Ubuntu",
    "Maintainer: Ubuntu Developers <ubuntu-devel-discuss@lists.ubuntu.com>",
    `Installed-Size: ${full ? amount(p.size * 1024) : p.size}`,
    ...(p.depends ? [`Depends: ${p.depends.join(", ")}`] : []),
    ...(full ? [`Download-Size: ${amount(download(p))}`, ...(installed ? ["APT-Manual-Installed: yes"] : []), `APT-Sources: ${MIRROR} ${areaOf(p)} amd64 Packages`] : [`Architecture: ${archOf(p)}`]),
    `Description: ${p.description}`,
    "",
  ];
};

const policy = (p: Package, here: Installed): string[] => {
  const installed = here.has(p);
  const from = (v: string) => `        500 ${MIRROR} ${areaOf(p).replace("/", v === NEWER[p.name] ? "-updates/" : "/")} amd64 Packages`;
  const now = here.version(p);
  const best = here.candidate(p);
  return [
    `${p.name}:`,
    `  Installed: ${installed ? now : "(none)"}`,
    `  Candidate: ${best}`,
    "  Version table:",
    ...(best !== now ? [`     ${best} 500`, from(best)] : []),
    `${installed ? " ***" : "    "} ${now} ${best !== now ? 100 : 500}`,
    from(now),
    ...(installed ? ["        100 /var/lib/dpkg/status"] : []),
  ];
};

const search = (words: string[]) => {
  const tests = words.map((w) => new RegExp(w, "i"));
  return PACKAGES.filter((p) => !p.special || p.name === "nginx").filter((p) => tests.every((t) => t.test(p.name) || t.test(p.description)));
};

const LONG = ["yes", "assume-yes", "quiet", "no-install-recommends", "purge", "installed", "upgradable", "upgradeable", "all-versions", "simulate", "dry-run", "auto-remove", "reinstall", "fix-broken", "manual-installed", "help", "version"];

const apt = (name: "apt" | "apt-get"): Command => ({
  name,
  description: "Install, update and remove programs",
  ownHelp: true,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const say = (...list: string[]) => io.write(lines(list));
    const complain = (text: string, code = 100) => {
      io.write([err(text)]);
      return code;
    };
    const f = parseFlags(args, { bool: "yqsVuhvf", value: "oct", long: LONG });
    if (f.unknown) return complain(`E: Command line option ${f.unknown.startsWith("-") ? f.unknown : `'${f.unknown}' [from -${f.unknown}]`} is not ${f.unknown.startsWith("-") ? "understood in combination with the other options" : "known."}`);
    const [action, ...names] = f.operands;
    if (action === undefined || f.has("h", "help")) {
      say(HELP);
      return Number(action === undefined);
    }
    const live = io.interpreter.isLive(io);
    // It is meant for people: in a pipe it says so.
    if (name === "apt" && !live) io.write([info("\nWARNING: apt does not have a stable CLI interface. Use with caution in scripts.\n")]);
    const here = new Installed(session);
    const quiet = f.has("q", "quiet") && args.some((a) => /qq/.test(a));
    const step = function* (text: string, ms = 60): Running<void> {
      if (quiet) return;
      if (live) yield { wait: ms };
      say(live ? `${text}... Done` : `${text}...`);
    };
    const reading = function* (): Running<void> {
      yield* step("Reading package lists", 150);
      yield* step("Building dependency tree", 80);
      yield* step("Reading state information", 40);
    };
    const root = session.user.uid === 0;

    switch (action) {
      case "list": {
        yield* step("Listing");
        const fits = (p: Package) => names.length === 0 || names.some((n) => new RegExp(`^${n.replace(/[.+]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`).test(p.name));
        const shown = (f.has("upgradable", "upgradeable", "u") ? here.upgradable() : f.has("installed", "manual-installed") ? here.list() : PACKAGES.filter((p) => !p.special || here.has(p))).filter(fits);
        say(...shown.map((p) => `${p.name}/noble${here.candidate(p) === NEWER[p.name] ? "-updates" : ""}${here.has(p) && here.candidate(p) === here.version(p) ? ",now" : ""} ${here.candidate(p)} ${archOf(p)}${!here.has(p) ? "" : here.candidate(p) === here.version(p) ? " [installed]" : ` [upgradable from: ${here.version(p)}]`}`));
        return;
      }
      case "search": {
        if (names.length === 0) return complain("E: You must give at least one search pattern");
        yield* step("Sorting");
        yield* step("Full Text Search");
        for (const p of search(names)) say(`${p.name}/noble${here.has(p) ? ",now" : ""} ${here.version(p)} ${archOf(p)}${here.has(p) ? " [installed]" : ""}`, `  ${p.description}`, "");
        return;
      }
      case "show": {
        const found = names.map(findPackage);
        found.forEach((p) => p && say(...record(p, here, true)));
        names.forEach((n, i) => !found[i] && complain(`${found.some(Boolean) ? "N: Unable to locate package " + n + "\n" : ""}E: No packages found`));
        return found.every(Boolean) && names.length > 0 ? 0 : 100;
      }
      case "policy":
        names.map(findPackage).forEach((p) => p && say(...policy(p, here)));
        return;
      case "changelog":
      case "source":
      case "download":
        return complain(`E: ${action} is not available in this playground`);
      case "moo":
        say(`                 (__) \n                 (oo) \n           /------\\/ \n          / |    ||   \n         *  /\\---/\\ \n            ~~   ~~   \n..."Have you mooed today?"...`);
        return;
    }

    if (action === "update") {
      if (!root) return complain("Reading package lists... Done\nE: Could not open lock file /var/lib/apt/lists/lock - open (13: Permission denied)\nE: Unable to lock directory /var/lib/apt/lists/\nW: Problem unlinking the file /var/cache/apt/pkgcache.bin - RemoveCaches (13: Permission denied)");
      const again = session.vfs.state.updated;
      const sources = [["noble", 256], ["noble-updates", 126], ["noble-security", 126]] as const;
      let n = 0;
      let total = 0;
      const get = function* (what: string, kb: number, fresh: boolean): Running<void> {
        if (live) yield { wait: 120 };
        n++;
        if (fresh) total += kb;
        if (!quiet) say(`${fresh ? "Get" : "Hit"}:${n} ${what.includes("security") ? "http://security.ubuntu.com/ubuntu" : MIRROR} ${what}${fresh ? ` [${kb >= 1000 ? `${kb.toLocaleString("en-US")} kB` : `${kb} kB`}]` : ""}`);
      };
      for (const [suite, kb] of sources) yield* get(`${suite} InRelease`, kb, !again);
      if (!again) for (const [what, kb] of [["noble-updates/main amd64 Packages", 1076], ["noble-security/main amd64 Packages", 812], ["noble-updates/universe amd64 Packages", 1063]] as const) yield* get(what, kb, true);
      session.vfs.state.updated = Date.now();
      if (quiet) return;
      if (total > 0) say(`Fetched ${total.toLocaleString("en-US")} kB in 1s (${Math.round(total * 0.93).toLocaleString("en-US")} kB/s)`);
      yield* reading();
      const waiting = here.upgradable().length;
      if (name === "apt") say(waiting === 0 ? "All packages are up to date." : waiting === 1 ? "1 package can be upgraded. Run 'apt list --upgradable' to see it." : `${waiting} packages can be upgraded. Run 'apt list --upgradable' to see them.`);
      return;
    }

    const known = ["install", "reinstall", "remove", "purge", "autoremove", "autopurge", "upgrade", "full-upgrade", "dist-upgrade", "clean", "autoclean", "check"];
    if (!known.includes(action)) return complain(`E: Invalid operation ${action}`);
    const dry = f.has("s", "simulate", "dry-run");
    if (!root && !dry) return complain(LOCKED);
    if (action === "clean" || action === "autoclean" || action === "check") {
      if (action !== "clean") yield* reading();
      return;
    }

    const { state } = session.vfs;
    const packages = session.machine.packages!;
    // A name with a "-" at the end is removed by install, and one with "+" installed by remove.
    const wanted = names.map((n) => n.split(/[=/]/)[0]);
    yield* reading();
    const missing = wanted.filter((n) => !findPackage(n));
    if (missing.length > 0 && !["remove", "purge"].includes(action)) {
      complain(missing.map((n) => `E: Unable to locate package ${n}`).join("\n"));
      io.write([note("(this playground knows a small part of the packages of Ubuntu: `apt list` shows them)")]);
      return 100;
    }
    if (missing.length > 0) return complain(missing.map((n) => `E: Unable to locate package ${n}`).join("\n"));
    const chosen = wanted.map((n) => findPackage(n)!);

    let add: Package[] = [];
    let drop: Package[] = [];
    let raise: Package[] = [];
    /** Installed because others needed them, and no longer needed. */
    const orphans = (gone: Package[]) => {
      const auto = (state.auto ?? []).map((n) => findPackage(n)!).filter((p) => p && here.has(p) && !gone.includes(p));
      const roots = here.list().filter((p) => !auto.includes(p) && !gone.includes(p));
      const needed = withNeeds(roots);
      return auto.filter((p) => !needed.includes(p));
    };
    const purge = action === "purge" || action === "autopurge" || f.has("purge");
    if (action === "install" || action === "reinstall") {
      add = withNeeds(chosen).filter((p) => !here.has(p) || (action === "reinstall" && chosen.includes(p)));
      raise = chosen.filter((p) => here.has(p) && here.candidate(p) !== here.version(p));
      for (const p of chosen) if (!add.includes(p) && !raise.includes(p)) say(`${p.name} is already the newest version (${here.version(p)}).`);
    } else if (/upgrade/.test(action)) raise = here.upgradable();
    else if (/auto/.test(action)) drop = orphans([]);
    else {
      for (const p of chosen) if (!here.has(p) && !(purge && packages.hasLeftovers(p))) say(`Package '${p.name}' is not installed, so not removed`);
      drop = chosen.filter((p) => here.has(p) || (purge && packages.hasLeftovers(p)));
      // What needs them goes too.
      for (let more = true; more; ) {
        const next = here.list().filter((p) => !drop.includes(p) && p.depends?.some((d) => drop.some((x) => x.name === d)));
        more = next.length > 0;
        drop.push(...next);
      }
    }
    if (/upgrade/.test(action)) yield* step("Calculating upgrade");
    const left = /auto/.test(action) ? [] : orphans(drop);
    if (left.length > 0 && !f.has("auto-remove")) say(`The following package${left.length > 1 ? "s were" : " was"} automatically installed and ${left.length > 1 ? "are" : "is"} no longer required:`, ...named(left.map((p) => p.name)), `Use 'sudo apt autoremove' to remove ${left.length > 1 ? "them" : "it"}.`);
    else if (f.has("auto-remove")) drop.push(...left);
    const extra = add.filter((p) => !chosen.includes(p));
    if (extra.length > 0) say("The following additional packages will be installed:", ...named(extra.map((p) => p.name)));
    if (add.length > 0) say("The following NEW packages will be installed:", ...named(add.map((p) => p.name)));
    if (raise.length > 0) say("The following packages will be upgraded:", ...named(raise.map((p) => p.name)));
    if (drop.length > 0) say("The following packages will be REMOVED:", ...named(drop.map((p) => p.name + (purge ? "*" : ""))));
    const vital = drop.filter((p) => p.essential);
    if (vital.length > 0) {
      say("WARNING: The following essential packages will be removed.", "This should NOT be done unless you know exactly what you are doing!", ...named(vital.map((p) => p.name)));
      complain("E: Removing essential system-critical packages is not permitted. This might break the system.");
      return 100;
    }
    say(`${raise.length} upgraded, ${add.length} newly installed, ${drop.length} to remove and ${/upgrade/.test(action) ? 0 : here.upgradable().length - raise.length} not upgraded.`);
    if (add.length + drop.length + raise.length === 0) return;
    if (dry) {
      say(...drop.map((p) => `Remv ${p.name} [${here.version(p)}]`), ...[...add, ...raise].map((p) => `Inst ${p.name} (${here.candidate(p)} Ubuntu:24.04/noble [${archOf(p)}])`), ...[...add, ...raise].map((p) => `Conf ${p.name} (${here.candidate(p)} Ubuntu:24.04/noble [${archOf(p)}])`));
      return;
    }
    const fetched = [...add, ...raise];
    const bytes = fetched.reduce((n, p) => n + download(p), 0);
    if (fetched.length > 0) say(`Need to get ${amount(bytes)} of archives.`);
    const space = (add.reduce((n, p) => n + p.size, 0) - drop.reduce((n, p) => n + p.size, 0)) * 1024;
    say(space >= 0 ? `After this operation, ${amount(space)} of additional disk space will be used.` : `After this operation, ${amount(-space)} disk space will be freed.`);
    // It asks when it is about to do more than it was told.
    if (!f.has("y", "yes", "assume-yes") && (extra.length > 0 || drop.length > 0 || raise.length > 0)) {
      const reply = io.in ? io.in.line() : live ? yield { ask: { prompt: "Do you want to continue? [Y/n] " } } : null;
      if (io.in || !live) say("Do you want to continue? [Y/n] Abort.");
      else if (reply === null || reply === undefined || (reply.trim() !== "" && !yes(reply))) say("Abort.");
      if (reply === null || reply === undefined || io.in || (reply.trim() !== "" && !yes(reply))) return 1;
    }

    const began = new Date();
    for (const [i, p] of fetched.entries()) {
      if (live) yield { wait: Math.min(700, 150 + p.size / 20) };
      if (!quiet) say(`Get:${i + 1} ${MIRROR} ${areaOf(p)} amd64 ${p.name} ${archOf(p)} ${here.candidate(p)} [${amount(download(p))}]`);
    }
    if (fetched.length > 0 && !quiet) say(`Fetched ${amount(bytes)} in ${Math.max(1, Math.round(bytes / 4_000_000))}s (${amount(Math.round(bytes / Math.max(1, bytes / 4_000_000)))}/s)`);
    const files = 71_204 + here.list().reduce((n, p) => n + p.programs.length * 3, 0);
    if (drop.length > 0) say(`(Reading database ... ${files} files and directories currently installed.)`);
    for (const p of drop) {
      if (live) yield { wait: 200 };
      const had = here.has(p);
      if (had) {
        say(`Removing ${p.name} (${here.version(p)}) ...`);
        dpkgLog(session, `remove ${p.name}:${archOf(p)} ${here.version(p)} <none>`);
        for (const unit of Object.keys(UNIT_FILES[p.name] ?? {})) session.machine.services?.stop(unit);
        packages.drop(p);
      }
      if (purge) {
        const config = Object.keys(p.config ?? {}).map((x) => x.replace(/\/$/, "")).filter((x) => session.vfs.getItem(x));
        if (config.length > 0) say(`Purging configuration files for ${p.name} (${here.version(p)}) ...`);
        for (const path of config) session.vfs.remove(path, true);
        if (config.length > 0) for (const dir of [`/etc/${p.name}`, `/var/log/${p.name}`]) session.vfs.remove(dir, true);
      }
    }
    state.auto = [...(state.auto ?? []).filter((n) => !drop.some((p) => p.name === n) && !chosen.some((p) => p.name === n && action === "install")), ...extra.map((p) => p.name)];
    for (const p of [...add, ...raise]) {
      const version = here.candidate(p);
      if (live) yield { wait: 150 };
      const file = `.../${p.name}_${version.replace(/^\d+:/, (e) => `${e[0]}%3a`)}_${archOf(p)}.deb`;
      if (add.includes(p)) {
        say(`Selecting previously unselected package ${p.name}.`);
        if (p === add[0]) say(`(Reading database ... ${files} files and directories currently installed.)`);
        say(`Preparing to unpack ${file} ...`, `Unpacking ${p.name} (${version}) ...`);
        dpkgLog(session, `install ${p.name}:${archOf(p)} <none> ${version}`);
      } else {
        say(`Preparing to unpack ${file} ...`, `Unpacking ${p.name} (${version}) over (${here.version(p)}) ...`);
        dpkgLog(session, `upgrade ${p.name}:${archOf(p)} ${here.version(p)} ${version}`);
      }
    }
    for (const p of raise) state.upgraded = [...new Set([...(state.upgraded ?? []), p.name])];
    for (const p of [...add, ...raise]) {
      if (live) yield { wait: 150 };
      packages.add(p);
      configure(session, p);
      if (NEWER[p.name] && here.candidate(p) === NEWER[p.name]) state.upgraded = [...new Set([...(state.upgraded ?? []), p.name])];
      say(`Setting up ${p.name} (${here.version(p)}) ...`);
      dpkgLog(session, `status installed ${p.name}:${archOf(p)} ${here.version(p)}`);
      const { services } = session.machine;
      for (const unit of Object.keys(UNIT_FILES[p.name] ?? {})) {
        if (!services || !add.includes(p)) continue;
        for (const link of services.wants(unit)) {
          if (session.vfs.getItem(link)) continue;
          session.createLink(services.unit(unit)!.path, link);
          io.write([info(`Created symlink ${link} → ${services.unit(unit)!.path}.`)]);
        }
        services.start(unit);
      }
    }
    if (fetched.concat(drop).some((p) => p.programs.length > 0)) say("Processing triggers for man-db (2.12.0-4build2) ...");
    const dead = add.flatMap((p) => p.programs).filter((n) => !packages.works(n));
    if (dead.length > 0) io.write([note(`(installed, but this playground cannot run ${dead.join(", ")})`)]);
    const history = (title: string, list: Package[]) => (list.length > 0 ? `${title}: ${list.map((p) => `${p.name}:${archOf(p)} (${here.version(p)}${title === "Install" && extra.includes(p) ? ", automatic" : ""})`).join(", ")}\n` : "");
    append(session, "/var/log/apt/history.log", `\nStart-Date: ${strftime("%F  %T", began)}\nCommandline: ${name} ${args.join(" ")}\n${session.envVars.SUDO_USER ? `Requested-By: ${session.envVars.SUDO_USER} (1000)\n` : ""}${history("Install", add)}${history("Upgrade", raise)}${history(purge ? "Purge" : "Remove", drop)}End-Date: ${strftime("%F  %T", new Date())}\n`);
  },
});
export const aptCommand = apt("apt");
export const aptGet = apt("apt-get");

export const aptCache: Command = {
  name: "apt-cache",
  description: "Ask what packages there are, and in which versions",
  execute: (args, session: ShellSession) => {
    const here = new Installed(session);
    const [action, ...names] = args.filter((a) => !a.startsWith("-"));
    const found = names.map(findPackage);
    const missing = (): TerminalLine[] => names.filter((_, i) => !found[i]).map((n) => err(`N: Unable to locate package ${n}`));
    switch (action) {
      case undefined:
        return lines(["apt 2.8.3 (amd64)", "Usage: apt-cache [options] command", "       apt-cache [options] show pkg1 [pkg2 ...]", "", "Most used commands:", "  showsrc - Show source records", "  search - Search the package list for a regex pattern", "  depends - Show raw dependency information for a package", "  rdepends - Show reverse dependency information for a package", "  pkgnames - List the names of all packages in the system", "  policy - Show policy settings"]);
      case "policy":
        return found.flatMap((p) => (p ? lines(policy(p, here)) : []));
      case "show":
        if (found.some((p) => !p)) session.status = 100;
        return [...found.flatMap((p) => (p ? lines(record(p, here, false)) : [])), ...(found.every((p) => !p) ? [err("E: No packages found")] : missing())];
      case "search":
        return lines(search(names).map((p) => `${p.name} - ${p.description}`));
      case "depends":
        return [...found.flatMap((p) => (p ? lines([p.name, ...(p.depends ?? []).map((d) => `  Depends: ${d}`)]) : [])), ...missing()];
      case "rdepends":
        return [...found.flatMap((p) => (p ? lines([p.name, "Reverse Depends:", ...PACKAGES.filter((x) => x.depends?.includes(p.name)).map((x) => `  ${x.name}`)]) : [])), ...missing()];
      case "pkgnames":
        return lines(PACKAGES.map((p) => p.name));
    }
    session.status = 100;
    return [err(`E: Invalid operation ${action}`)];
  },
};

const TROUBLE = `
Type dpkg --help for help about installing and deinstalling packages [*];
Use 'apt' or 'aptitude' for user-friendly package management;
Type dpkg -Dhelp for a list of dpkg debug flag values;
Type dpkg --force-help for a list of forcing options;
Type dpkg-deb --help for help about manipulating *.deb files;

Options marked [*] produce a lot of output - pipe it through 'less' or 'more' !`;

const withParents = (files: string[]): string[] => {
  const all = ["/."];
  for (const f of files) f.split("/").slice(1).forEach((_, i, parts) => {
    const path = `/${parts.slice(0, i + 1).join("/")}`;
    if (!all.includes(path)) all.push(path);
  });
  return all;
};

const letter = (f: ParsedFlags, short: string, long: string) => f.has(short, long);

export const dpkg: Command = {
  name: "dpkg",
  description: "Look at the installed packages and their files",
  ownHelp: true,
  execute: (args, session: ShellSession) => {
    const here = new Installed(session);
    const packages = session.machine.packages;
    const f = parseFlags(args, { bool: "lLsSirPp", long: ["list", "listfiles", "status", "search", "install", "remove", "purge", "get-selections", "print-architecture", "version", "help", "configure", "print-avail"] });
    const fail = (text: string, code = 2) => {
      session.status = code;
      return [err(text)];
    };
    if (f.unknown) return fail(`dpkg: error: unknown option ${f.unknown.startsWith("-") ? f.unknown : `-${f.unknown}`}\n${TROUBLE}`);
    const names = f.operands;
    if (f.has("print-architecture")) return lines(["amd64"]);
    if (f.has("version")) return lines(["Debian 'dpkg' package management program version 1.22.6 (amd64).", "This is free software; see the GNU General Public License version 2 or", "later for copying conditions. There is NO warranty."]);
    if (f.has("get-selections")) return lines(here.list().map((p) => `${p.name.padEnd(47)} install`.replace(/ {8,}/, (s) => "\t".repeat(Math.ceil(s.length / 8)))));
    if (letter(f, "l", "list")) {
      const test = (n: string) => new RegExp(`^${n.replace(/[.+]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
      const all = PACKAGES.filter((p) => here.has(p) || packages?.hasLeftovers(p));
      const shown = names.length === 0 ? all : all.filter((p) => names.some((n) => test(n).test(p.name)));
      const missing = names.filter((n) => !all.some((p) => test(n).test(p.name)));
      if (missing.length > 0) session.status = 1;
      const problems = missing.map((n) => err(`dpkg-query: no packages found matching ${n}`));
      if (shown.length === 0) return problems;
      const width = (min: number, get: (p: Package) => string) => Math.max(min, ...shown.map((p) => get(p).length));
      const [a, b, d] = [width(14, (p) => p.name), width(12, (p) => here.version(p)), width(33, (p) => p.description)];
      return [
        ...problems,
        ...lines([
          "Desired=Unknown/Install/Remove/Purge/Hold",
          "| Status=Not/Inst/Conf-files/Unpacked/halF-conf/Half-inst/trig-aWait/Trig-pend",
          "|/ Err?=(none)/Reinst-required (Status,Err: uppercase=bad)",
          `||/ ${"Name".padEnd(a)} ${"Version".padEnd(b)} Architecture Description`,
          `+++-${"=".repeat(a)}-${"=".repeat(b)}-============-${"=".repeat(d)}`,
          ...shown.map((p) => `${here.has(p) ? "ii" : "rc"}  ${p.name.padEnd(a)} ${here.version(p).padEnd(b)} ${archOf(p).padEnd(12)} ${p.description}`),
        ]),
      ];
    }
    const needs = (option: string) => fail(`dpkg-query: error: --${option} needs at least one package name argument\n\nUse --help for help about querying packages.`);
    if (letter(f, "L", "listfiles")) {
      if (names.length === 0) return needs("listfiles");
      return names.flatMap((n, i) => {
        const p = findPackage(n);
        if (p && here.has(p)) return lines([...(i > 0 ? [""] : []), ...withParents(here.files(p))]);
        return fail(`dpkg-query: package '${n}' is not installed\nUse dpkg --contents (= dpkg-deb --contents) to list archive files contents.`, 1);
      });
    }
    if (letter(f, "s", "status")) {
      if (names.length === 0) return needs("status");
      return names.flatMap((n) => {
        const p = findPackage(n);
        if (p && here.has(p)) return lines([`Package: ${p.name}`, "Status: install ok installed", `Priority: ${p.essential ? "required" : "optional"}`, `Section: ${p.section}`, `Installed-Size: ${p.size}`, "Maintainer: Ubuntu Developers <ubuntu-devel-discuss@lists.ubuntu.com>", `Architecture: ${archOf(p)}`, `Version: ${here.version(p)}`, ...(p.depends ? [`Depends: ${p.depends.join(", ")}`] : []), `Description: ${p.description}`]);
        return fail(`dpkg-query: package '${n}' is not installed and no information is available\nUse dpkg --info (= dpkg-deb --info) to examine archive files.`, 1);
      });
    }
    if (letter(f, "S", "search")) {
      if (names.length === 0) return needs("search");
      return names.flatMap((n) => {
        const fits = n.startsWith("/") ? (path: string) => path === n : (path: string) => path.includes(n);
        const found = here.list().flatMap((p) => withParents(here.files(p)).slice(1).filter(fits).map((path) => [path, p.name] as const));
        if (found.length === 0) return fail(`dpkg-query: no path found matching pattern ${n.startsWith("/") ? n : `*${n}*`}`, 1);
        const by = new Map<string, string[]>();
        for (const [path, owner] of found) by.set(path, [...(by.get(path) ?? []), owner]);
        return lines([...by].map(([path, owners]) => `${owners.join(", ")}: ${path}`));
      });
    }
    if (letter(f, "i", "install")) {
      if (session.user.uid !== 0) return fail("dpkg: error: requested operation requires superuser privilege");
      const [name] = names;
      if (!name) return fail(`dpkg: error: --install needs at least one package archive file argument\n${TROUBLE}`);
      return fail(session.getFile(name) ? `dpkg-deb: error: '${name}' is not a Debian format archive\ndpkg: error processing archive ${name} (--install):\n dpkg-deb --control subprocess returned error exit status 2\nErrors were encountered while processing:\n ${name}` : `dpkg: error: cannot access archive '${name}': No such file or directory`, session.getFile(name) ? 1 : 2);
    }
    if (letter(f, "r", "remove") || letter(f, "P", "purge")) {
      if (session.user.uid !== 0) return fail("dpkg: error: requested operation requires superuser privilege");
      return fail("dpkg: error: this playground removes packages with apt: use `sudo apt remove NAME`");
    }
    if (f.has("help")) return lines(["Usage: dpkg [<option>...] <command>", "", "Commands:", "  -l|--list [<pattern>...]         List packages concisely.", "  -L|--listfiles <package>...      List files 'owned' by package(s).", "  -s|--status [<package>...]       Display package status details.", "  -S|--search <pattern>...         Find package(s) owning file(s).", "  -i|--install <.deb file name>... Install a package."]);
    return fail(`dpkg: error: need an action option\n${TROUBLE}`);
  },
};
