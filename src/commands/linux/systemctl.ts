/** Services: systemctl, and service, which came before it. */
import { Command, TerminalLine, TerminalSegment } from "@/types/types";
import { lineToAnsi } from "@/lib/ansi";
import { JournalEntry, named, shortTime } from "@/lib/journal";
import type { Process } from "@/lib/machine";
import { ProcessIO, Running, SIGNALS } from "@/lib/process";
import { page } from "@/lib/screen/pager";
import { endingText, LOCAL_UNITS, Service, Services } from "@/lib/services";
import type { ShellSession } from "@/lib/ShellSession";
import { span, stamp } from "@/lib/time";
import { openEditor } from "./editors";
import { err, info, lines, note, out, ParsedFlags, parseFlags } from "./util";

type Color = TerminalSegment["color"];
const row = (...parts: (string | [string, Color])[]): TerminalLine => {
  const segments = parts.map((p) => (typeof p === "string" ? { text: p } : { text: p[0], color: p[1] }));
  return out(segments.map((s) => s.text).join(""), segments);
};
const GOOD: Color = "exec";
const BAD: Color = "broken";

const NO_SYSTEMD = "System has not been booted with systemd as init system (PID 1). Can't operate.\nFailed to connect to bus: Host is down";

/** The colour of a line of the journal: errors in red, warnings in yellow. */
export const journalLine = (e: JournalEntry, hostname: string, time = shortTime(new Date(e.at))): TerminalLine[] =>
  e.text.split("\n").map((text) => {
    const head = `${time} ${hostname} ${named(e)}: `;
    const color: Color | undefined = (e.priority ?? 6) <= 3 ? BAD : (e.priority ?? 6) === 4 ? "device" : undefined;
    return color ? row(head, [text, color]) : row(head + text);
  });

const memory = (list: Process[]) => {
  const kib = list.reduce((n, p) => n + p.memory, 0);
  return kib < 1024 ? `${kib}.0K` : `${(kib / 1024).toFixed(1)}M`;
};
/** Processor time: some to start, and very little after. */
const cpu = (s: Service) => span(18 + (s.main?.pid ?? 0) % 23 + (s.since ? (Date.now() - s.since) / 60_000 : 0), true);

/** The tree of processes under a service. */
const tree = (list: Process[], indent: string): string[] =>
  list.map((p, i) => `${indent}${i === list.length - 1 ? "└─" : "├─"}${p.pid} ${/: /.test(p.command) ? `"${p.command}"` : p.command}`);

const DOT: Record<Service["active"], [string, Color]> = { active: ["●", GOOD], inactive: ["○", "default"], failed: ["×", BAD], activating: ["●", GOOD], deactivating: ["●", GOOD] };

const status = (session: ShellSession, services: Services, name: string, o: ParsedFlags): TerminalLine[] => {
  const unit = services.unit(name);
  const s = services.state(name);
  if (!unit && !s.since) {
    session.status = 4;
    return [err(`Unit ${name} could not be found.`)];
  }
  if (s.active !== "active" && s.active !== "activating") session.status = 3;
  const label = (text: string) => `${text.padStart(11)}: `;
  const state = services.enabled(name) ?? "disabled";
  const loaded: (string | [string, Color])[] = !unit
    ? [["not-found", BAD], ` (Reason: Unit ${name} not found.)`]
    : unit.masked
      ? [["masked", BAD], ` (Reason: Unit ${name} is masked.)`]
      : ["loaded (", unit.path, "; ", state === "enabled" ? [state, GOOD] : [state, "device"], state === "static" ? ")" : `; preset: `, ...(state === "static" ? [] : [["enabled", GOOD] as [string, Color], ")"])];
  const reason = s.result !== "success" && s.active !== "active" ? ` (Result: ${s.result})` : "";
  const mood = `${s.active} (${s.sub})${reason}`;
  const active: [string, Color] = [s.active === "failed" ? `failed${reason}` : mood, s.active === "active" ? GOOD : s.active === "failed" ? BAD : s.active === "activating" ? "device" : "default"];
  const since = s.since ? ` since ${stamp(s.since)}; ${span(Date.now() - s.since)} ago` : "";
  const processes = services.processes(name);
  const alive = s.main && !s.main.ending;
  const list = [
    row(DOT[s.active], ` ${name} - ${services.description(name)}`),
    row(label("Loaded"), ...loaded),
    row(label("Active"), active, since),
    ...(s.duration !== undefined ? [row(`${label("Duration")}${span(s.duration, true)}`)] : []),
    ...(unit?.fields.get("Unit.Documentation")?.flatMap((d) => d.split(/\s+/)).map((d, i) => row(`${i === 0 ? label("Docs") : " ".repeat(13)}${d}`)) ?? []),
    ...s.steps.filter((x) => !x.label.startsWith("ExecStop") && x.ending.code + (x.ending.signal ? 1 : 0) >= 0).map((x) => row(`${label("Process")}${x.pid} ${x.label}=${x.command.replace(/^[-@+!:]+/, "")} (`, endingParts(endingText(x.ending)), ")")),
    ...(s.main ? [row(`${label("Main PID")}${s.main.pid} (`, alive ? s.main.name : endingParts(endingText(s.main.ending!)), ")")] : []),
    ...(processes.length > 0 ? [row(`${label("Tasks")}${processes.length} (limit: 9445)`), row(`${label("Memory")}${memory(processes)} (peak: ${memory(processes)})`)] : []),
    ...(s.main ? [row(`${label("CPU")}${cpu(s)}`)] : []),
    ...(processes.length > 0 ? [row(`${label("CGroup")}/system.slice/${name}`), ...tree(processes, " ".repeat(13)).map((l) => row(l))] : []),
  ];
  const count = Number(o.get("n", "lines") ?? 10);
  const entries = count > 0 && mayRead(session) ? session.machine.journal.entries.filter((e) => e.unit === name && e.at >= session.machine.booted).slice(-count) : [];
  if (entries.length > 0) list.push(out(""), ...entries.flatMap((e) => journalLine(e, session.machine.journal.hostname)));
  else if (!mayRead(session)) list.push(out(""), info("Warning: some journal files were not opened due to insufficient permissions."));
  if (services.isStale(name)) list.unshift(info(STALE(name)));
  return list;
};
const endingParts = (text: string): [string, Color] => [text, /status=0|signal=TERM/.test(text) ? "default" : BAD];

const STALE = (name: string) => `Warning: The unit file, source configuration file or drop-ins of ${name} changed on disk. Run 'systemctl daemon-reload' to reload units.`;

/** Who may see what everyone logs. */
export const mayRead = (session: ShellSession) => session.user.uid === 0 || session.user.groups.some((g) => g === "adm" || g === "systemd-journal");

/** The state of the whole computer. */
const overview = (session: ShellSession, services: Services): TerminalLine[] => {
  const names = services.names();
  const failed = names.filter((n) => services.state(n).active === "failed");
  const active = names.filter((n) => services.processes(n).length > 0);
  return [
    row([failed.length > 0 ? "●" : "●", failed.length > 0 ? BAD : GOOD], ` ${session.machine.journal.hostname}`),
    row("    State: ", failed.length > 0 ? ["degraded", BAD] : ["running", GOOD]),
    ...lines([
      `    Units: ${names.length} loaded (incl. loaded aliases)`,
      "     Jobs: 0 queued",
      `   Failed: ${failed.length} units`,
      `    Since: ${stamp(session.machine.booted)}; ${span(Date.now() - session.machine.booted)} ago`,
      "  systemd: 255.4-1ubuntu8",
      "   CGroup: /",
      "           ├─init.scope",
      "           │ └─1 /sbin/init",
      "           └─system.slice",
      ...active.flatMap((n, i) => [`             ${i === active.length - 1 ? "└─" : "├─"}${n}`, ...tree(services.processes(n), `             ${i === active.length - 1 ? "  " : "│ "}`)]),
    ]),
  ];
};

const wanted = (o: ParsedFlags, patterns: string[]) => {
  const tests = patterns.map((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}(\\.service)?$`));
  return (name: string) => tests.length === 0 || tests.some((t) => t.test(name));
};
const otherKind = (o: ParsedFlags) => o.get("t", "type") !== undefined && !o.get("t", "type")!.split(",").includes("service");

const listUnits = (services: Services, o: ParsedFlags, patterns: string[]): TerminalLine[] => {
  const states = o.has("failed") ? ["failed"] : o.get("state")?.split(",");
  const all = o.has("a", "all");
  const shown = (otherKind(o) ? [] : services.names())
    .map((name) => ({ name, s: services.state(name), masked: services.unit(name)?.masked }))
    .filter(({ name, s }) => wanted(o, patterns)(name) && (states ? states.includes(s.active) || states.includes(s.sub) : all || s.active !== "inactive"));
  const cells = shown.map(({ name, s, masked }) => [name, masked ? "masked" : "loaded", s.active, s.sub, services.description(name)]);
  const plain = o.has("no-legend") || o.get("legend") === "false";
  const head = ["UNIT", "LOAD", "ACTIVE", "SUB", "DESCRIPTION"];
  if (cells.length === 0) return plain ? [] : lines([`  ${head.join(" ")}`, "", "0 loaded units listed.", ...(states ? [] : ["Pass --all to see loaded but inactive units, too.", "To show all installed unit files use 'systemctl list-unit-files'."])].slice(1));
  const widths = head.map((h, i) => Math.max(plain ? 0 : h.length, ...cells.map((c) => c[i].length)));
  const line = (c: string[]) => c.map((x, i) => (i === 4 ? x : x.padEnd(widths[i]))).join(" ");
  return [
    ...(plain ? [] : lines([`  ${line(head)}`])),
    ...cells.map((c) => (c[2] === "failed" ? row(["● ", BAD], `${c[0].padEnd(widths[0])} ${c[1].padEnd(widths[1])} `, [c[2].padEnd(widths[2]), BAD], " ", [c[3].padEnd(widths[3]), BAD], ` ${c[4]}`) : row(`  ${line(c)}`))),
    ...(plain ? [] : lines(["", "Legend: LOAD   → Reflects whether the unit definition was properly loaded.", "        ACTIVE → The high-level unit activation state, i.e. generalization of SUB.", "        SUB    → The low-level unit activation state, values depend on unit type.", "", `${cells.length} loaded units listed.${states ? "" : all ? "" : " Pass --all to see loaded but inactive units, too."}`, ...(states ? [] : ["To show all installed unit files use 'systemctl list-unit-files'."])])),
  ];
};

const listFiles = (services: Services, o: ParsedFlags, patterns: string[]): TerminalLine[] => {
  const states = o.get("state")?.split(",");
  const rows = (otherKind(o) ? [] : services.names()).filter(wanted(o, patterns)).map((n) => ({ name: n, state: services.enabled(n)! })).filter((r) => !states || states.includes(r.state));
  const width = Math.max(9, ...rows.map((r) => r.name.length));
  const second = Math.max(5, ...rows.map((r) => r.state.length));
  const plain = o.has("no-legend") || o.get("legend") === "false";
  return [
    ...(plain || rows.length === 0 ? [] : lines([`${"UNIT FILE".padEnd(width)} ${"STATE".padEnd(second)} PRESET`])),
    ...rows.map((r) => row(`${r.name.padEnd(width)} `, [r.state.padEnd(second), r.state === "enabled" ? GOOD : r.state === "masked" ? BAD : "device"], ` ${r.state === "static" ? "-" : "enabled"}`)),
    ...(plain ? [] : lines([...(rows.length === 0 ? [] : [""]), `${rows.length} unit files listed.`])),
  ];
};

const NOT_MEANT = `The unit files have no installation config (WantedBy=, RequiredBy=, UpheldBy=,
Also=, or Alias= settings in the [Install] section, and DefaultInstance= for
template units). This means they are not meant to be enabled or disabled using systemctl.
 
Possible reasons for having these kinds of units are:
• A unit may be statically enabled by being symlinked from another unit's
  .wants/, .requires/, or .upholds/ directory.
• A unit's purpose may be to act as a helper for some other unit which has
  a requirement dependency on it.
• A unit may be started when needed via activation (socket, path, timer,
  D-Bus, udev, scripted systemctl call, ...).
• In case of template units, the unit is meant to be enabled with some
  instance name specified.`;

/** Make or remove the links that start a unit with the computer. */
const install = (session: ShellSession, services: Services, verb: "enable" | "disable", name: string): TerminalLine[] => {
  const state = services.enabled(name);
  const unit = services.unit(name);
  if (!state) return [err(`Failed to ${verb} unit: Unit file ${name} does not exist.`)];
  if (verb === "enable" && state === "masked") return [err(`Failed to enable unit: Unit file ${LOCAL_UNITS}/${name} is masked.`)];
  const links = services.wants(name);
  if (links.length === 0 && state !== "masked") return [info(NOT_MEANT)];
  return links.flatMap((link) => {
    const there = session.vfs.getItem(link) !== null;
    if (verb === "disable") return there && session.removeItem(link) ? [info(`Removed "${link}".`)] : [];
    if (there) return [];
    session.createDirectory(link.slice(0, link.lastIndexOf("/")), true);
    session.createLink(unit!.path, link);
    return [info(`Created symlink ${link} → ${unit!.path}.`)];
  });
};

const mask = (session: ShellSession, services: Services, verb: "mask" | "unmask", name: string): TerminalLine[] => {
  const path = `${LOCAL_UNITS}/${name}`;
  const there = session.vfs.getItem(path);
  if (verb === "unmask") return there?.target === "/dev/null" && session.removeItem(path) ? [info(`Removed "${path}".`)] : [];
  if (there?.target === "/dev/null") return [];
  if (there) return [err(`Failed to mask unit: File '${path}' already exists.`)];
  const missing = !services.unit(name);
  session.createLink("/dev/null", path);
  return [...(missing ? [info(`Unit ${name} does not exist, proceeding anyway.`)] : []), info(`Created symlink ${path} → /dev/null.`)];
};

const properties = (services: Services, name: string): Record<string, string> => {
  const s = services.state(name);
  const unit = services.unit(name);
  const list = services.processes(name);
  return {
    Type: unit?.fields.get("Service.Type")?.at(-1) ?? "simple",
    Restart: unit?.fields.get("Service.Restart")?.at(-1) ?? "no",
    NRestarts: String(s.restarts),
    MainPID: String(s.main && !s.main.ending ? s.main.pid : 0),
    Result: s.result,
    ExecMainStatus: String(s.main?.ending?.code ?? 0),
    MemoryCurrent: list.length > 0 ? String(list.reduce((n, p) => n + p.memory, 0) * 1024) : "[not set]",
    TasksCurrent: list.length > 0 ? String(list.length) : "[not set]",
    User: unit?.fields.get("Service.User")?.at(-1) ?? "",
    Id: name,
    Names: name,
    Description: services.description(name),
    LoadState: !unit ? "not-found" : unit.masked ? "masked" : "loaded",
    ActiveState: s.active,
    SubState: s.sub,
    FragmentPath: unit?.path ?? "",
    UnitFileState: services.enabled(name) ?? "",
    ActiveEnterTimestamp: s.active === "active" && s.since ? stamp(s.since) : "",
  };
};

const JOBS = ["start", "stop", "restart", "reload", "try-restart", "reload-or-restart", "condrestart", "force-reload"];
const VERBS = ["status", "start", "stop", "restart", "reload", "enable", "disable", "reenable", "is-active", "is-enabled", "is-failed", "list-units", "list-unit-files", "list-timers", "list-sockets", "list-dependencies", "daemon-reload", "daemon-reexec", "cat", "show", "mask", "unmask", "edit", "kill", "reset-failed", "get-default", "is-system-running", "try-restart", "reload-or-restart", "help", "reboot", "poweroff", "halt", "suspend"];

const failedJob = (s: Service, name: string) => {
  const more = `See "systemctl status ${name}" and "journalctl -xeu ${name}" for details.`;
  if (s.result === "start-limit-hit") return `Job for ${name} failed because start of the service was attempted too often.\n${more}\nTo force a start use "systemctl reset-failed ${name}"\nfollowed by "systemctl start ${name}" again.`;
  return `Job for ${name} failed because ${s.result === "signal" ? "a fatal signal was delivered to the control process" : "the control process exited with error code"}.\n${more}`;
};

/** start, stop, restart and reload: ask, and wait until it is done. */
function* job(session: ShellSession, services: Services, verb: string, name: string, io: ProcessIO): Running<number> {
  const say = (...list: TerminalLine[]) => io.write(list);
  const s = services.state(name);
  const settled = function* (): Running<void> {
    while ((s.active === "activating" && s.sub !== "auto-restart") || s.active === "deactivating") yield { wait: 50 };
  };
  const plain = verb.replace("condrestart", "try-restart").replace("force-reload", "reload-or-restart");
  if (plain === "stop" && !services.unit(name)) {
    say(err(`Failed to stop ${name}: Unit ${name} not loaded.`));
    return 5;
  }
  if (services.isStale(name) && s.active !== "inactive") say(info(STALE(name)));
  if (plain === "stop") {
    services.stop(name);
    yield* settled();
    return 0;
  }
  if (!services.unit(name) && plain !== "try-restart") {
    say(err(`Failed to ${plain.replace(/^reload-or-/, "")} ${name}: Unit ${name} not found.`));
    return 5;
  }
  const canReload = services.unit(name)?.fields.has("Service.ExecReload");
  if (plain === "reload" || (plain === "reload-or-restart" && canReload && s.active === "active")) {
    if (!canReload) say(err(`Failed to reload ${name}: Job type reload is not applicable for unit ${name}.\nSee system logs and 'systemctl status ${name}' for details.`));
    else if (s.active !== "active") say(err(`${name} is not active, cannot reload.`));
    else {
      let failure: unknown;
      let ended = false;
      services.refresh(name, (f) => ([failure, ended] = [f, true]));
      while (!ended) yield { wait: 50 };
      if (!failure) return 0;
      say(err(`Job for ${name} failed.\nSee "systemctl status ${name}" and "journalctl -xeu ${name}" for details.`));
    }
    return 1;
  }
  if (plain === "try-restart" && s.active !== "active") return 0;
  if (plain !== "start") {
    services.stop(name);
    yield* settled();
  }
  const problem = services.start(name);
  if (problem) {
    say(err(`Failed to ${plain === "start" ? "start" : "restart"} ${name}: ${problem}`));
    if (/\.(timer|socket|path)$/.test(name)) say(note(`(only services run here, and not ${name.split(".").pop()} units${name.endsWith(".timer") ? ": for something by the clock, use crontab -e" : ""})`));
    return 1;
  }
  yield* settled();
  if (services.state(name).active !== "failed") return 0;
  // A service that started and ended badly a moment later did start.
  const type = services.unit(name)?.fields.get("Service.Type")?.at(-1) ?? "simple";
  if ((type === "simple" || type === "exec") && s.result !== "start-limit-hit" && s.main) return 0;
  say(err(failedJob(s, name)));
  return 1;
}

export const systemctl: Command = {
  name: "systemctl",
  description: "Look at the services of the system, and start or stop them",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { services } = session.machine;
    const say = (...list: TerminalLine[]) => io.write(list);
    if (!services || !session.ownsPrograms) {
      say(err(NO_SYSTEMD));
      return 1;
    }
    const o = parseFlags(args, {
      bool: "alqfr", value: "tnpso",
      long: ["all", "no-pager", "failed", "now", "full", "no-legend", "quiet", "plain", "force", "value", "system", "version", "no-block", "no-ask-password"],
      longValue: ["type", "state", "lines", "property", "signal", "legend", "output"],
    });
    if (o.has("version")) {
      say(...lines(["systemd 255 (255.4-1ubuntu8)", "+PAM +AUDIT +SELINUX +APPARMOR +IMA +SMACK +SECCOMP +GCRYPT -GNUTLS +OPENSSL +ACL +BLKID +CURL +ELFUTILS"]));
      return;
    }
    if (o.unknown) {
      say(err(`systemctl: ${o.unknown.startsWith("--") ? `unrecognized option '${o.unknown}'` : `invalid option -- '${o.unknown}'`}`));
      return 1;
    }
    const [verb = "list-units", ...given] = o.operands;
    const names = given.map((n) => services.fullName(n));
    const root = session.user.uid === 0;
    /** Only root changes things. This is what the others are told, with no one to ask for a password. */
    const denied = (what: string, more = "") => {
      say(err(`Failed to ${what}: Interactive authentication required.${more}`), note("(services belong to the system: use sudo)"));
      return 1;
    };
    const needs = () => {
      if (names.length > 0) return false;
      say(err("Too few arguments."));
      return true;
    };
    /** Long lists go through the pager. */
    const long = function* (list: TerminalLine[]): Running<void> {
      const text = list.map(lineToAnsi).join("\n");
      if (o.has("no-pager") || list.some((l) => l.type === "error") || !(yield* page(text, session, io, { chop: true }))) io.write(list);
    };

    if (JOBS.includes(verb)) {
      if (needs()) return 1;
      if (!root) {
        for (const n of names) if (!services.unit(n)) say(err(`Failed to ${verb} ${n}: Unit ${n} not ${verb === "stop" ? "loaded" : "found"}.`));
        const known = names.filter((n) => services.unit(n));
        return known.map((n) => denied(`${verb} ${n}`, `\nSee system logs and 'systemctl status ${n}' for details.`)).pop() ?? 5;
      }
      let code = 0;
      for (const n of names) code = (yield* job(session, services, verb, n, io)) || code;
      return code;
    }

    switch (verb) {
      case "status":
        if (names.length === 0) return yield* long(overview(session, services)), 0;
        for (const [i, n] of names.entries()) {
          if (i > 0) say(out(""));
          say(...status(session, services, n, o));
        }
        return;
      case "is-active":
      case "is-failed": {
        if (needs()) return 1;
        const states = names.map((n) => services.state(n).active);
        if (!o.has("q", "quiet")) say(...lines(states));
        if (states.includes(verb === "is-active" ? "active" : "failed")) return 0;
        return verb === "is-failed" ? 1 : names.every((n) => !services.unit(n)) ? 4 : 3;
      }
      case "is-enabled": {
        if (needs()) return 1;
        const states = names.map((n) => services.enabled(n) ?? "not-found");
        if (!o.has("q", "quiet")) say(...lines(states));
        return states.some((s) => s === "enabled" || s === "static") ? 0 : states.every((s) => s === "not-found") ? 4 : 1;
      }
      case "is-system-running": {
        const bad = services.names().some((n) => services.state(n).active === "failed");
        say(...lines([bad ? "degraded" : "running"]));
        return Number(bad);
      }
      case "enable":
      case "disable":
      case "reenable":
      case "mask":
      case "unmask": {
        if (needs()) return 1;
        if (!root) return denied(verb === "reenable" ? "reenable unit" : `${verb} unit`);
        let code = 0;
        for (const n of names) {
          const list = verb === "mask" || verb === "unmask" ? mask(session, services, verb, n) : [...(verb === "reenable" ? install(session, services, "disable", n) : []), ...install(session, services, verb === "disable" ? "disable" : "enable", n)];
          say(...list);
          if (list.some((l) => l.type === "error" && !l.info)) code = 1;
          else if (o.has("now")) code = (yield* job(session, services, verb === "enable" ? "start" : "stop", n, io)) || code;
        }
        return code;
      }
      case "daemon-reload":
      case "daemon-reexec":
        if (!root) return denied("reload daemon");
        services.reload();
        return;
      case "list-units":
        yield* long(listUnits(services, o, given));
        return;
      case "list-unit-files":
        yield* long(listFiles(services, o, given));
        return;
      case "list-timers":
      case "list-sockets":
        say(...lines([`0 ${verb.slice(5)} listed.`, ...(verb === "list-timers" ? ["Pass --all to see loaded but inactive timers, too."] : [])]));
        return;
      case "cat": {
        if (needs()) return 1;
        let code = 0;
        for (const [i, n] of names.entries()) {
          const unit = services.unit(n);
          if (i > 0) say(out(""));
          if (unit && !unit.masked) say(row([`# ${unit.path}`, "number"]), out(unit.text.replace(/\n$/, "")));
          else {
            say(err(unit ? `Unit ${n} is masked.` : `No files found for ${n}.`));
            code = 1;
          }
        }
        return code;
      }
      case "show": {
        const only = o.all("p", "property").flatMap((p) => p.split(","));
        for (const [i, n] of names.entries()) {
          if (i > 0) say(out(""));
          const all = properties(services, n);
          for (const k of only.length > 0 ? only : Object.keys(all)) if (all[k] !== undefined) say(out(o.has("value") ? all[k] : `${k}=${all[k]}`));
        }
        return;
      }
      case "list-dependencies": {
        const name = names[0] ?? "multi-user.target";
        const deps = name.endsWith(".target") ? services.names().filter((n) => services.enabled(n) === "enabled") : (services.unit(name)?.fields.get("Unit.Requires") ?? []).flatMap((v) => v.split(/\s+/));
        say(out(name), ...deps.map((d, i) => row([services.isActive(d) ? "●" : "○", services.isActive(d) ? GOOD : "default"], ` ${i === deps.length - 1 ? "└─" : "├─"}${d}`)));
        return;
      }
      case "kill":
        if (needs()) return 1;
        if (!root) return denied(`kill unit ${names[0]}`);
        for (const n of names) services.signal(n, (o.get("s", "signal") ?? "TERM").replace(/^SIG/, "").replace(/^\d+$/, (d) => Object.keys(SIGNALS).find((k) => SIGNALS[k] === Number(d)) ?? d));
        return;
      case "reset-failed":
        if (!root) return denied("reset failed state of unit");
        for (const n of names.length > 0 ? names : services.names()) services.forgive(n);
        return;
      case "edit": {
        if (needs()) return 1;
        const unit = services.unit(names[0]);
        if (!unit) {
          say(err(`No files found for ${names[0]}.\nRun 'systemctl edit --force --full ${names[0]}' to create a new unit.`));
          return 1;
        }
        if (!root) {
          say(err(`Failed to create temporary file "${LOCAL_UNITS}/.#${names[0]}": Permission denied`));
          return 1;
        }
        if (!o.has("full")) {
          say(err("systemctl edit writes a drop-in file, which this playground does not read. Use `systemctl edit --full`, which edits the whole unit."));
          return 1;
        }
        const path = `${LOCAL_UNITS}/${names[0]}`;
        if (unit.path !== path) session.createFile(path, unit.text);
        yield* openEditor(session, "nano", path);
        services.reload();
        return;
      }
      case "get-default":
        say(out("multi-user.target"));
        return;
      case "reboot":
      case "poweroff":
      case "halt":
      case "suspend":
        if (!root) return denied(`${verb === "poweroff" ? "power off" : verb} system`);
        say(note(`(this computer cannot ${verb}: reload the page to start it again)`));
        return;
      case "help":
        say(note(`(try: man systemctl)`));
        return;
    }
    const near = VERBS.find((v) => v.startsWith(verb.slice(0, 3)));
    say(err(`Unknown command verb '${verb}'${near ? `, did you mean '${near}'?` : "."}`));
    return 1;
  },
};

export const service: Command = {
  name: "service",
  description: "Start or stop a service, the way it was done before systemd",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { services } = session.machine;
    if (!services || !session.ownsPrograms) {
      io.write([err(`${args[0] ?? "service"}: unrecognized service`)]);
      return 1;
    }
    if (args[0] === "--status-all") {
      // Only those with a script in /etc/init.d, as in the real one.
      io.write(lines(["cron", "dbus", "docker", "nginx", "rsyslog", "ssh"].filter((n) => services.unit(`${n}.service`)).map((n) => ` [ ${services.isActive(`${n}.service`) ? "+" : "-"} ]  ${n}`)));
      return;
    }
    const [name, action, ...rest] = args;
    if (!name || !action) {
      io.write([err("Usage: service < option > | --status-all | [ service_name [ command | --full-restart ] ]")]);
      return 1;
    }
    if (!services.unit(services.fullName(name))) {
      io.write([err(`${name}: unrecognized service`)]);
      return 1;
    }
    if (action === "--full-restart") return yield* systemctl.run!(["restart", name], session, io);
    return yield* systemctl.run!([action, `${name}.service`, ...rest], session, io);
  },
};
