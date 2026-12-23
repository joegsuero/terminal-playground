/** Creating, changing and removing users and groups. Like the real ones, these need root. */
import { Command, TerminalLine } from "@/types/types";
import { findUser, listGroups, listUsers } from "@/lib/access";
import { addGroup, addMember, addUser, dropGroup, dropUser, editMembers, editRows, freeId, freeSystemId, isMember, makeHome, setShadow, shadowOf, today } from "@/lib/accounts";
import { CRONTABS } from "@/lib/cron";
import { fits, isUsable, seal } from "@/lib/passwords";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { strftime } from "@/lib/strftime";
import { noPassword } from "./sudo";
import { ask, err, info, lines, note, parseFlags, ParsedFlags } from "./util";

const DAY = 86_400_000;

/** A command that only fails or works, with the exit status of the real one. */
const simple = (name: string, description: string, execute: (args: string[], session: ShellSession, fail: (text: string, status?: number) => TerminalLine[]) => TerminalLine[]): Command => ({
  name,
  description,
  execute: (args, session: ShellSession) =>
    execute(args, session, (text, status = 1) => {
      session.status = status;
      return [err(text)];
    }),
});

/** What the programs of Linux-PAM and shadow say when they are used wrong, without the list of options. */
const usage = (name: string, how: string, f?: ParsedFlags) =>
  `${f?.unknown ? `${name}: ${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\n` : ""}Usage: ${name} ${how}\nTry '${name} --help' to see the options.`;

const locked = (name: string, file: string) => `${name}: Permission denied.\n${name}: cannot lock ${file}; try again later.`;
const isRoot = (session: ShellSession) => session.user.uid === 0;
const hasGroup = (session: ShellSession, name: string) => listGroups(session.vfs).some((g) => g.name === name);
/** Debian lets almost anything be a name, but not what would break the files. */
const goodName = (name: string) => /^[^-~+:,/\s][^:,/\s]{0,31}$/.test(name);
const log = (session: ShellSession, who: string, text: string) => session.machine.journal.write({ who, pid: session.machine.asking?.pid, text, auth: true });
const canRun = (session: ShellSession, shell: string) => shell === "/bin/sh" || shell === "/bin/bash" || session.vfs.exists(shell);
const oddShell = (session: ShellSession, name: string, shell: string) => (canRun(session, shell) ? [] : [info(`${name}: Warning: missing or non-executable shell '${shell}'`)]);

// ---- Groups ------------------------------------------------------------------------------

export const groupadd = simple("groupadd", "Create a group", (args, session, fail) => {
  const f = parseFlags(args, { bool: "fr", value: "g", long: ["force", "system"], longValue: ["gid"] });
  const [name] = f.operands;
  if (f.unknown || f.operands.length !== 1) return fail(usage("groupadd", "[options] GROUP", f), 2);
  if (!goodName(name)) return fail(`groupadd: '${name}' is not a valid group name`, 3);
  if (hasGroup(session, name)) return f.has("f", "force") ? [] : fail(`groupadd: group '${name}' already exists`, 9);
  const wanted = f.get("g", "gid");
  if (wanted !== undefined && !/^\d+$/.test(wanted)) return fail(`groupadd: invalid group ID '${wanted}'`, 3);
  if (wanted !== undefined && listGroups(session.vfs).some((g) => g.gid === Number(wanted))) return fail(`groupadd: GID '${wanted}' already exists`, 4);
  if (!isRoot(session)) return fail(locked("groupadd", "/etc/group"), 10);
  const gid = wanted === undefined ? (f.has("r", "system") ? freeSystemId(session.vfs) : freeId(session.vfs)) : Number(wanted);
  addGroup(session.vfs, name, gid);
  log(session, "groupadd", `new group: name=${name}, GID=${gid}`);
  return [];
});

export const groupdel = simple("groupdel", "Remove a group", (args, session, fail) => {
  const f = parseFlags(args, { bool: "f", long: ["force"] });
  const [name] = f.operands;
  if (f.unknown || f.operands.length !== 1) return fail(usage("groupdel", "[options] GROUP", f), 2);
  const group = listGroups(session.vfs).find((g) => g.name === name);
  if (!group) return fail(`groupdel: group '${name}' does not exist`, 6);
  const owner = listUsers(session.vfs).find((u) => u.gid === group.gid);
  if (owner && !f.has("f", "force")) return fail(`groupdel: cannot remove the primary group of user '${owner.name}'`, 8);
  if (!isRoot(session)) return fail(locked("groupdel", "/etc/group"), 10);
  dropGroup(session.vfs, name);
  log(session, "groupdel", `group '${name}' removed`);
  return [];
});

export const gpasswd = simple("gpasswd", "Add and remove the members of a group", (args, session, fail) => {
  const f = parseFlags(args, { bool: "", value: "adM", long: [], longValue: ["add", "delete", "members"] });
  const [group] = f.operands;
  if (f.unknown || !group || args.length < 2 || f.operands.length !== 1) {
    if (group && !f.unknown && args.length === 1) return [...fail(`gpasswd: ${isRoot(session) ? "nothing to do" : "Permission denied."}`), note("Passwords of groups are not simulated: use -a USER and -d USER.")];
    return fail(usage("gpasswd", "[option] GROUP", f), 2);
  }
  if (!hasGroup(session, group)) return fail(`gpasswd: group '${group}' does not exist in /etc/group`, 3);
  const [added, removed] = [f.get("a", "add"), f.get("d", "delete")];
  const all = f.get("M", "members")?.split(",").filter(Boolean);
  const unknown = [added, ...(all ?? [])].find((name) => name !== undefined && !findUser(session.vfs, name));
  if (unknown !== undefined) return fail(`gpasswd: user '${unknown}' does not exist`, 3);
  if (!isRoot(session)) return fail("gpasswd: Permission denied.");
  if (all) {
    editMembers(session.vfs, group, () => all);
    return [];
  }
  if (added !== undefined) {
    addMember(session.vfs, added, group);
    log(session, "gpasswd", `user ${added} added by ${session.process.user} to group ${group}`);
    return lines([`Adding user ${added} to group ${group}`]);
  }
  const said = lines([`Removing user ${removed} from group ${group}`]);
  if (!listGroups(session.vfs).find((g) => g.name === group)!.members.includes(removed!)) return [...said, ...fail(`gpasswd: user '${removed}' is not a member of '${group}'`, 3)];
  editMembers(session.vfs, group, (m) => m.filter((x) => x !== removed));
  log(session, "gpasswd", `user ${removed} removed by ${session.process.user} from group ${group}`);
  return said;
});

// ---- useradd, usermod, userdel --------------------------------------------------------------

/** A group by its name or its number. */
const groupNamed = (session: ShellSession, text: string) => listGroups(session.vfs).find((g) => g.name === text || String(g.gid) === text);

export const useradd = simple("useradd", "Create a user", (args, session, fail) => {
  const { vfs } = session;
  const f = parseFlags(args, { bool: "mMrUN", value: "sdGgcu", long: ["create-home", "no-create-home", "system", "user-group", "no-user-group"], longValue: ["shell", "home-dir", "groups", "gid", "comment", "uid"] });
  const [name] = f.operands;
  if (f.unknown || f.operands.length !== 1) return fail(usage("useradd", "[options] LOGIN", f), 2);
  if (!goodName(name)) return fail(`useradd: invalid user name '${name}': use --badname to ignore`, 3);
  if (!isRoot(session)) return fail(locked("useradd", "/etc/passwd"));
  if (findUser(vfs, name)) return fail(`useradd: user '${name}' already exists`, 9);
  const extra = (f.get("G", "groups") ?? "").split(",").filter(Boolean);
  const main = f.get("g", "gid");
  const unknown = [...(main === undefined ? [] : [main]), ...extra].find((g) => !groupNamed(session, g));
  if (unknown) return fail(`useradd: group '${unknown}' does not exist`, 6);
  const wanted = f.get("u", "uid");
  if (wanted !== undefined && !/^\d+$/.test(wanted)) return fail(`useradd: invalid user ID '${wanted}'`, 3);
  if (wanted !== undefined && listUsers(vfs).some((u) => u.uid === Number(wanted))) return fail(`useradd: UID ${wanted} is not unique`, 4);
  const own = main === undefined && !f.has("N", "no-user-group");
  if (own && hasGroup(session, name)) return fail(`useradd: group ${name} exists - if you want to add this user to that group, use -g.`, 9);

  const uid = wanted === undefined ? (f.has("r", "system") ? freeSystemId(vfs) : freeId(vfs)) : Number(wanted);
  const taken = own && listGroups(vfs).some((g) => g.gid === uid);
  const gid = own ? (taken ? freeId(vfs) : uid) : main === undefined ? 100 : groupNamed(session, main)!.gid;
  const home = f.get("d", "home-dir") ?? `/home/${name}`;
  const shell = f.get("s", "shell") ?? "/bin/sh";
  if (own) {
    addGroup(vfs, name, gid);
    log(session, "useradd", `new group: name=${name}, GID=${gid}`);
  }
  addUser(vfs, { name, uid, gid, comment: f.get("c", "comment"), home, shell });
  log(session, "useradd", `new user: name=${name}, UID=${uid}, GID=${gid}, home=${home}, shell=${shell}, from=/dev/${session.process.tty}`);
  for (const g of extra) addMember(vfs, name, groupNamed(session, g)!.name);
  const warnings = oddShell(session, "useradd", shell);
  if (!f.has("m", "create-home") || f.has("M", "no-create-home")) return warnings;
  if (vfs.exists(home)) return [...warnings, info(`useradd: warning: the home directory ${home} already exists.\nuseradd: Not copying any file from skel directory into it.`)];
  makeHome(vfs, home, name, findUser(vfs, name)!.groups[0]);
  return warnings;
});

export const usermod = simple("usermod", "Change a user, for example their groups", (args, session, fail) => {
  const { vfs } = session;
  const f = parseFlags(args, { bool: "amLUr", value: "Ggsdcl", long: ["append", "move-home", "lock", "unlock", "remove"], longValue: ["groups", "gid", "shell", "home", "comment", "login"] });
  const [name] = f.operands;
  if (f.unknown || f.operands.length !== 1 || args.length < 2) return f.operands.length === 1 && !f.unknown && !findUser(vfs, name) ? fail(`usermod: user '${name}' does not exist`, 6) : fail(usage("usermod", "[options] LOGIN", f), 2);
  const groups = f.get("G", "groups")?.split(",").filter(Boolean);
  if ((f.has("a", "append") || f.has("r", "remove")) && !groups) return fail(`usermod: -${f.has("a", "append") ? "a" : "r"} flag is only allowed with the -G flag\n${usage("usermod", "[options] LOGIN")}`, 2);
  if (f.has("m", "move-home") && f.get("d", "home") === undefined) return fail(`usermod: -m flag is only allowed with the -d flag\n${usage("usermod", "[options] LOGIN")}`, 2);
  const user = findUser(vfs, name);
  if (!user) return fail(`usermod: user '${name}' does not exist`, 6);
  const main = f.get("g", "gid");
  const unknown = [...(main === undefined ? [] : [main]), ...(groups ?? [])].find((g) => !groupNamed(session, g));
  if (unknown) return fail(`usermod: group '${unknown}' does not exist`, 6);
  if (!isRoot(session)) return fail(locked("usermod", "/etc/passwd"));
  const login = f.get("l", "login");
  if (login !== undefined && !goodName(login)) return fail(`usermod: invalid user name '${login}': use --badname to ignore`, 3);
  if (login !== undefined && login !== name && findUser(vfs, login)) return fail(`usermod: user '${login}' already exists`, 9);
  const busy = login !== undefined && session.machine.list().find((p) => p.user === name);
  if (busy) return fail(`usermod: user ${name} is currently used by process ${busy.pid}`, 8);

  const said: TerminalLine[] = [];
  if (groups) {
    const wanted = groups.map((g) => groupNamed(session, g)!.name);
    editRows(vfs, "/etc/group", (r) => {
      const members = (r[3] ?? "").split(",").filter(Boolean);
      const listed = wanted.includes(r[0]);
      const rest = members.filter((m) => m !== name);
      const inside = f.has("r", "remove") ? members.includes(name) && !listed : listed || (f.has("a", "append") && members.includes(name));
      return [...r.slice(0, 3), (inside ? (members.includes(name) ? members : [...members, name]) : rest).join(",")];
    });
    if (!f.has("r", "remove")) for (const g of wanted) log(session, "usermod", `add '${name}' to group '${g}'`);
  }
  if (f.has("L", "lock")) setShadow(vfs, name, { 1: `!${(shadowOf(vfs, name)?.[1] ?? "").replace(/^!/, "")}` });
  if (f.has("U", "unlock")) {
    const kept = (shadowOf(vfs, name)?.[1] ?? "!").replace(/^!/, "");
    if (kept === "") said.push(info("usermod: unlocking the user's password would result in a passwordless account.\nYou should set a password with usermod -p to unlock this user's password."));
    else setShadow(vfs, name, { 1: kept });
  }
  const [shell, comment, home] = [f.get("s", "shell"), f.get("c", "comment"), f.get("d", "home")];
  if (shell !== undefined) said.push(...oddShell(session, "usermod", shell));
  editRows(vfs, "/etc/passwd", (r) => (r[0] === name ? [login ?? name, r[1], r[2], String(main === undefined ? r[3] : groupNamed(session, main)!.gid), comment ?? r[4], home ?? r[5], shell ?? r[6]] : r));
  if (home !== undefined && home !== user.home && f.has("m", "move-home")) {
    if (!vfs.isDir(user.home)) said.push(info(`usermod: The previous home directory (${user.home}) does not exist or is inaccessible. Move cannot be completed.`));
    else if (vfs.exists(home)) return [...said, ...fail(`usermod: directory ${home} exists`, 12)];
    else vfs.move(user.home, home);
  }
  if (login !== undefined && login !== name) {
    editRows(vfs, "/etc/shadow", (r) => (r[0] === name ? [login, ...r.slice(1)] : r));
    editRows(vfs, "/etc/group", (r) => [...r.slice(0, 3), (r[3] ?? "").split(",").map((m) => (m === name ? login : m)).join(",")]);
    // Files know their owner by number, which stays.
    rename(session, home ?? user.home, name, login);
  }
  return said;
});

/** Files here keep the name of their owner, so they have to hear of a new one. */
const rename = (session: ShellSession, path: string, from: string, to: string): void => {
  const item = session.vfs.getItem(path);
  if (!item) return;
  if (item.owner === from) session.vfs.chown(path, to, item.group);
  if (item.type === "directory") for (const child of session.vfs.list(path)) rename(session, `${path}/${child.name}`, from, to);
};

export const userdel = simple("userdel", "Remove a user", (args, session, fail) => {
  const f = parseFlags(args, { bool: "rf", long: ["remove", "force"] });
  const [name] = f.operands;
  if (f.unknown || f.operands.length !== 1) return fail(usage("userdel", "[options] LOGIN", f), 2);
  const user = findUser(session.vfs, name);
  if (!user) return fail(`userdel: user '${name}' does not exist`, 6);
  const busy = session.machine.list().find((p) => p.user === name);
  if (busy && !f.has("f", "force")) return fail(`userdel: user ${name} is currently used by process ${busy.pid}`, 8);
  if (!isRoot(session)) return fail(locked("userdel", "/etc/passwd"));
  dropUser(session.vfs, name);
  log(session, "userdel", `delete user '${name}'`);
  if (!f.has("r", "remove")) return [];
  const said = session.vfs.remove(`/var/mail/${name}`) ? [] : [info(`userdel: ${name} mail spool (/var/mail/${name}) not found`)];
  if (!session.removeItem(user.home, true)) said.push(info(`userdel: ${name} home directory (${user.home}) not found`));
  return said;
});

// ---- passwd and chage ------------------------------------------------------------------------

const NOT_SAVED = "Passwords are simulated: what you type is not saved. Once the page is loaded again, any password works for this user.";
const UNCHANGED = "passwd: Authentication token manipulation error\npasswd: password unchanged";

/** Ask for a new password twice, and keep it. False when it stays as it was. */
function* newPassword(session: ShellSession, io: ProcessIO, name: string): Running<boolean> {
  const current = shadowOf(session.vfs, name)?.[1];
  for (let tries = 0; tries < 3; tries++) {
    const first = yield* ask(io, "New password: ", true);
    const again = first === null ? null : yield* ask(io, "Retype new password: ", true);
    if (first === null || again === null) break;
    if (first !== again) {
      io.write([err("Sorry, passwords do not match.")]);
      break;
    }
    const weak = first === "" ? "No password has been supplied." : isRoot(session) ? null : isUsable(current) && fits(first, current) ? "The password has not been changed." : first.length < 6 ? "You must choose a longer password." : null;
    if (weak) {
      io.write([info(weak)]);
      continue;
    }
    setShadow(session.vfs, name, { 1: seal(first), 2: String(today()) });
    log(session, "passwd", `pam_unix(passwd:chauthtok): password changed for ${name}`);
    io.write([...lines(["passwd: password updated successfully"]), note(NOT_SAVED)]);
    return true;
  }
  io.write([err(UNCHANGED)]);
  return false;
}

const day = (n: string | number, format: string) => strftime(format, new Date(new Date(Number(n) * DAY).getTime() + new Date(Number(n) * DAY).getTimezoneOffset() * 60_000));

/** ana P 2026-12-23 0 99999 7 -1 */
const statusOf = (session: ShellSession, name: string) => {
  const [, sealed = "!", changed, min, max, warn, inactive] = shadowOf(session.vfs, name) ?? [];
  return [name, sealed === "" ? "NP" : /^[!*]/.test(sealed) ? "L" : "P", day(changed || 0, "%F"), min || -1, max || -1, warn || -1, inactive || -1].join(" ");
};

export const passwd: Command = {
  name: "passwd",
  description: "Change a password",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { vfs, user: me } = session;
    const f = parseFlags(args, { bool: "ludSa", long: ["lock", "unlock", "delete", "status", "all"] });
    const fail = (text: string, status = 1) => {
      io.write([err(text)]);
      return status;
    };
    if (f.unknown || f.operands.length > 1) return fail(usage("passwd", "[options] [LOGIN]", f), 6);
    const name = f.operands[0] ?? me.name;
    const special = f.has("l", "u", "d", "lock", "unlock", "delete");
    if (f.has("a", "all")) {
      if (!f.has("S", "status")) return fail(usage("passwd", "[options] [LOGIN]"), 6);
      if (!isRoot(session)) return fail("passwd: Permission denied.");
      return void io.write(lines(listUsers(vfs).map((u) => statusOf(session, u.name))));
    }
    if (!findUser(vfs, name)) return fail(`passwd: user '${name}' does not exist`);
    if (special && !isRoot(session)) return fail("passwd: Permission denied.");
    if (name !== me.name && !isRoot(session)) return fail(`passwd: You may not view or modify password information for ${name}.`);
    if (f.has("S", "status")) return void io.write(lines([statusOf(session, name)]));
    const sealed = shadowOf(vfs, name)?.[1] ?? "!";
    if (special) {
      const kept = sealed.replace(/^!/, "");
      if (f.has("u", "unlock") && kept === "") return fail("passwd: unlocking the password would result in a passwordless account.\nYou should set a password with usermod -p to unlock the password of this account.", 3);
      setShadow(vfs, name, { 1: f.has("d", "delete") ? "" : f.has("l", "lock") ? `!${kept}` : kept });
      return void io.write(lines(["passwd: password changed."]));
    }
    if (!isRoot(session)) {
      io.write(lines([`Changing password for ${name}.`]));
      if (sealed !== "") {
        const current = yield* ask(io, "Current password: ", true);
        if (!isUsable(sealed) || !fits(current ?? "", sealed)) {
          io.write([err(UNCHANGED), ...(isUsable(sealed) ? [] : [noPassword(name)])]);
          return 10;
        }
      }
    }
    if (!(yield* newPassword(session, io, name))) return 10;
  },
};

/** 2027-01-31, or days since 1970 -> days, or null. */
const dayNumber = (text: string): string | null => (/^-?\d+$/.test(text) ? (Number(text) < 0 ? "" : text) : /^\d{4}-\d\d?-\d\d?$/.test(text) && !Number.isNaN(Date.parse(text)) ? String(Math.floor(Date.parse(text) / DAY)) : null);

export const chage = simple("chage", "Show and change when a password expires", (args, session, fail) => {
  const { vfs } = session;
  const f = parseFlags(args, { bool: "li", value: "dEImMW", long: ["list", "iso8601"], longValue: ["lastday", "expiredate", "inactive", "mindays", "maxdays", "warndays"] });
  const [name] = f.operands;
  if (f.unknown || f.operands.length !== 1) return fail(usage("chage", "[options] LOGIN", f), 2);
  const listing = f.has("l", "list");
  if (!isRoot(session) && (!listing || name !== session.user.name)) return fail("chage: Permission denied.");
  if (!findUser(vfs, name)) return fail(`chage: user '${name}' does not exist in /etc/passwd`);
  if (listing) {
    const [, , changed, min, max, warn, inactive, expires] = shadowOf(vfs, name) ?? [];
    const show = (n: number) => day(n, f.has("i", "iso8601") ? "%F" : "%b %d, %Y");
    const must = changed === "0" ? "password must be changed" : null;
    const ends = changed && max && Number(max) < 10_000 ? Number(changed) + Number(max) : null;
    return lines([
      ["Last password change\t\t\t\t\t", must ?? (changed ? show(Number(changed)) : "never")],
      ["Password expires\t\t\t\t\t", must ?? (ends === null ? "never" : show(ends))],
      ["Password inactive\t\t\t\t\t", must ?? (ends === null || !inactive ? "never" : show(ends + Number(inactive)))],
      ["Account expires\t\t\t\t\t\t", expires ? show(Number(expires)) : "never"],
      ["Minimum number of days between password change\t\t", min || "-1"],
      ["Maximum number of days between password change\t\t", max || "-1"],
      ["Number of days of warning before password expires\t", warn || "-1"],
    ].map(([what, value]) => `${what}: ${value}`));
  }
  const fields: Record<number, string> = {};
  for (const [at, names, isDate] of [[2, ["d", "lastday"], true], [3, ["m", "mindays"]], [4, ["M", "maxdays"]], [5, ["W", "warndays"]], [6, ["I", "inactive"]], [7, ["E", "expiredate"], true]] as [number, string[], boolean?][]) {
    const given = f.get(...names);
    if (given === undefined) continue;
    const value = isDate ? dayNumber(given) : /^-?\d+$/.test(given) ? (given === "-1" ? "" : given) : null;
    if (value === null) return fail(isDate ? `chage: invalid date '${given}'` : `chage: invalid numeric argument '${given}'\n${usage("chage", "[options] LOGIN")}`, isDate ? 1 : 2);
    fields[at] = value;
  }
  if (Object.keys(fields).length === 0) return [...fail("chage: nothing to change"), note("Its questions, one for each date, are not simulated: use the options, as in chage -M 90 ana.")];
  setShadow(vfs, name, fields);
  return [note("The dates are written down, but nobody is locked out when they come.")];
});

// ---- adduser and deluser: the friendly ones ------------------------------------------------------

const BAD_NAME = `err: To avoid problems, the username should consist only of
            letters, digits, underscores, periods, at signs and dashes, and
            not start with a dash (as defined by IEEE Std 1003.1-2001). For
            compatibility with Samba machine accounts, $ is also supported
            at the end of the username.  (Use the \`--allow-all-names' option
            to bypass this restriction.)`;

const DETAILS = ["Full Name", "Room Number", "Work Phone", "Home Phone", "Other"];

/** The questions `chfn` asks, until they are right. Returns what /etc/passwd says of a person. */
function* details(io: ProcessIO, name: string): Running<string> {
  let kept = DETAILS.map(() => "");
  for (;;) {
    io.write(lines([`Changing the user information for ${name}`, "Enter the new value, or press ENTER for the default"]));
    const given: string[] = [];
    for (const [i, what] of DETAILS.entries()) given.push((yield* ask(io, `\t${what} [${kept[i]}]: `)) || kept[i]);
    kept = given.map((t) => t.replace(/[:,=]/g, ""));
    if (!/^\s*n/i.test((yield* ask(io, "Is the information correct? [Y/n] ")) ?? "")) return kept.slice(0, 4).join(",") + (kept[4] ? `,${kept[4]}` : "");
  }
}

function* createUser(name: string, f: ParsedFlags, session: ShellSession, io: ProcessIO): Running<number | void> {
  const { vfs } = session;
  const say = (...list: string[]) => io.write(lines(list.map((t) => `info: ${t}`)));
  const system = f.has("system");
  const inside = f.get("ingroup");
  const uid = f.get("uid") !== undefined ? Number(f.get("uid")) : system ? freeSystemId(vfs) : freeId(vfs);
  const home = f.get("home") ?? (system ? "/nonexistent" : `/home/${name}`);
  const shell = f.get("shell") ?? (system ? "/usr/sbin/nologin" : "/bin/bash");
  const withHome = !f.has("no-create-home") && home !== "/nonexistent";
  const own = !inside && (!system || f.has("group"));
  const group = inside ?? (own ? name : "nogroup");
  if (system) {
    say("Selecting UID from range 100 to 999 ...");
    say(`Adding system user \`${name}' (UID ${uid}) ...`);
  } else say(`Adding user \`${name}' ...`, "Selecting UID/GID from range 1000 to 59999 ...");
  if (own) {
    say(`Adding new group \`${name}' (${system ? "GID " : ""}${uid}) ...`);
    addGroup(vfs, name, uid);
  }
  const gid = groupNamed(session, group)?.gid ?? 65_534;
  say(system ? `Adding new user \`${name}' (UID ${uid}) with group \`${group}' ...` : `Adding new user \`${name}' (${uid}) with group \`${group} (${gid})' ...`);
  addUser(vfs, { name, uid, gid, home, shell });
  log(session, "useradd", `new user: name=${name}, UID=${uid}, GID=${gid}, home=${home}, shell=${shell}, from=/dev/${session.process.tty}`);
  if (!withHome) say(`Not creating ${home === "/nonexistent" ? `\`${home}'` : `home directory \`${home}'`}.`);
  else if (vfs.exists(home)) say(`The home directory \`${home}' already exists.  Not touching this directory.`);
  else {
    say(`Creating home directory \`${home}' ...`);
    if (!system) say("Copying files from `/etc/skel' ...");
    makeHome(vfs, home, name, group);
  }
  if (system) return;
  if (!f.has("disabled-password", "disabled-login")) {
    while (!(yield* newPassword(session, io, name))) if (!/^\s*y/i.test((yield* ask(io, "Try again? [y/N] ")) ?? "")) break;
  }
  const comment = f.get("comment", "gecos") ?? (yield* details(io, name));
  editRows(vfs, "/etc/passwd", (r) => (r[0] === name ? [...r.slice(0, 4), comment, ...r.slice(5)] : r));
  if (!hasGroup(session, "users")) return;
  say(`Adding new user \`${name}' to supplemental / extra groups \`users' ...`, `Adding user \`${name}' to group \`users' ...`);
  addMember(vfs, name, "users");
}

/** `adduser USER GROUP` and `deluser USER GROUP` need both to exist. */
const unknownOf = (session: ShellSession, user: string, group: string) => {
  const missing = !findUser(session.vfs, user) ? `user \`${user}'` : !hasGroup(session, group) ? `group \`${group}'` : null;
  return missing && `fatal: The ${missing} does not exist.`;
};

/** @param asGroup it was called addgroup. */
const adding = (name: string, description: string, asGroup: boolean): Command => ({
  name,
  description,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { vfs } = session;
    const f = parseFlags(args, { bool: "", long: ["disabled-password", "disabled-login", "system", "group", "no-create-home"], longValue: ["gecos", "comment", "home", "shell", "ingroup", "uid", "gid"] });
    const fail = (text: string, status: number) => {
      io.write([err(text)]);
      return status;
    };
    const [who, group] = f.operands;
    if (f.unknown) return fail(`Unknown option: ${f.unknown.replace(/^-+/, "")}\nTry '${name} --help' to see the options.`, 51);
    if (!isRoot(session)) return fail("fatal: Only root may add a user or group to the system.", 54);
    if (f.operands.length === 0 || f.operands.length > 2) return fail("fatal: Only one or two names allowed.", 51);
    if (group !== undefined) {
      const missing = unknownOf(session, who, group);
      if (missing) return fail(missing, 12);
      if (isMember(vfs, who, group)) return void io.write(lines([`info: The user \`${who}' is already a member of \`${group}'.`]));
      io.write(lines([`info: Adding user \`${who}' to group \`${group}' ...`]));
      addMember(vfs, who, group);
      return;
    }
    if (!/^[A-Za-z0-9_.][A-Za-z0-9_.@-]*\$?$/.test(who)) return fail(BAD_NAME, 31);
    if (asGroup || (f.has("group") && !f.has("system"))) {
      if (hasGroup(session, who)) return fail(`fatal: The group \`${who}' already exists.`, 11);
      const gid = f.get("gid") !== undefined ? Number(f.get("gid")) : f.has("system") ? freeSystemId(vfs) : freeId(vfs);
      io.write(lines([`info: Selecting GID from range ${f.has("system") ? "100 to 999" : "1000 to 59999"} ...`, `info: Adding group \`${who}' (GID ${gid}) ...`]));
      addGroup(vfs, who, gid);
      return;
    }
    if (findUser(vfs, who)) return fail(`fatal: The user \`${who}' already exists.`, 11);
    if (hasGroup(session, who) && f.get("ingroup") === undefined) return fail(`fatal: The group \`${who}' already exists.`, 11);
    const inside = f.get("ingroup");
    if (inside !== undefined && !hasGroup(session, inside)) return fail(`fatal: The group \`${inside}' does not exist.`, 12);
    return yield* createUser(who, f, session, io);
  },
});

export const adduser = adding("adduser", "Create a user, step by step", false);
export const addgroup = adding("addgroup", "Create a group, saying what it does", true);

const removing = (name: string, description: string, asGroup: boolean): Command => ({
  name,
  description,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const { vfs } = session;
    const f = parseFlags(args, { bool: "", long: ["remove-home", "group"] });
    const say = (...list: string[]) => io.write(lines(list.map((t) => `info: ${t}`)));
    const fail = (text: string, status: number) => {
      io.write([err(text)]);
      return status;
    };
    if (f.unknown) return fail(`Unknown option: ${f.unknown.replace(/^-+/, "")}\nTry '${name} --help' to see the options.`, 51);
    if (!isRoot(session)) return fail("fatal: Only root may remove a user or group from the system.", 54);
    const groupOnly = asGroup || f.has("group");
    const who = f.operands[0] ?? (yield* ask(io, `Enter a ${groupOnly ? "group" : "user"} name to remove: `))?.trim();
    const group = f.operands[1];
    if (!who) return fail("fatal: No name given.", 51);
    if (group !== undefined) {
      const missing = unknownOf(session, who, group);
      if (missing) return fail(missing, 12);
      if (findUser(vfs, who)!.groups[0] === group) return fail(`fatal: You may not remove the user from their primary group.`, 43);
      if (!isMember(vfs, who, group)) return fail(`fatal: The user \`${who}' is not a member of group \`${group}'.`, 42);
      say(`Removing user \`${who}' from group \`${group}' ...`);
      editMembers(vfs, group, (m) => m.filter((x) => x !== who));
      return;
    }
    if (groupOnly) {
      const known = listGroups(vfs).find((g) => g.name === who);
      if (!known) return fail(`warn: The group \`${who}' does not exist.`, 12);
      const owner = listUsers(vfs).find((u) => u.gid === known.gid);
      if (owner) return fail(`fatal: The user \`${owner.name}' still has \`${who}' as their primary group!`, 14);
      say(`Removing group \`${who}' ...`);
      dropGroup(vfs, who);
      return;
    }
    const user = findUser(vfs, who);
    if (!user) return fail(`fatal: The user \`${who}' does not exist.`, 12);
    if (user.uid === 0) return fail("fatal: WARNING: You are just about to delete the root account (uid 0). Usually this is never required as it may render the whole system unusable. If you really want this, call deluser with parameter --no-preserve-root. Stopping now without having performed any action", 55);
    if (f.has("remove-home")) {
      say("Looking for files to backup/remove ...", "Removing files ...");
      session.removeItem(user.home, true);
      vfs.remove(`/var/mail/${who}`);
    }
    if (session.isProgram("crontab")) {
      say("Removing crontab ...");
      vfs.remove(`${CRONTABS}/${who}`);
    }
    say(`Removing user \`${who}' ...`);
    const busy = session.machine.list().find((p) => p.user === who);
    if (busy) return fail(`userdel: user ${who} is currently used by process ${busy.pid}\nfatal: \`/usr/sbin/userdel ${who}' returned error code 8. Exiting.`, 82);
    dropUser(vfs, who);
    log(session, "userdel", `delete user '${who}'`);
  },
});

export const deluser = removing("deluser", "Remove a user, or take them out of a group", false);
export const delgroup = removing("delgroup", "Remove a group, saying what it does", true);
