/** adduser and its family as BusyBox has them: Alpine uses short options, and says nothing. */
import { findUser, listGroups, listUsers } from "@/lib/access";
import { addGroup, addMember, addUser, dropGroup, dropUser, editMembers, freeId, isMember, makeHome, setShadow, today } from "@/lib/accounts";
import { seal } from "@/lib/passwords";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { ask, err, FlagSpec, lines, ParsedFlags, parseFlags } from "@/commands/linux/util";

const applet = (name: string, description: string, spec: FlagSpec, usage: string, body: (f: ParsedFlags, session: ShellSession, io: ProcessIO) => Running<string | void>): Command => ({
  name,
  description,
  ownHelp: true,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const f = parseFlags(args, { long: [], ...spec });
    const problem = f.unknown || f.operands.length === 0 || f.operands.length > 2
      ? `${f.unknown ? `${name}: unrecognized option: ${f.unknown.replace(/^--/, "")}\n` : ""}BusyBox v1.36.1 (2023-11-07 18:53:09 UTC) multi-call binary.\n\nUsage: ${usage}`
      : session.user.uid !== 0
        ? `${name}: permission denied (are you root?)`
        : yield* body(f, session, io);
    if (!problem) return;
    io.write([err(problem)]);
    return 1;
  },
});

const groupNamed = (session: ShellSession, name: string) => listGroups(session.vfs).find((g) => g.name === name);
/** The first number of a program's user or group that is free. Those of users and of groups go apart. */
const firstFree = (used: number[], from: number) => {
  while (used.includes(from)) from++;
  return from;
};

/** adduser USER GROUP: both have to exist. */
const join = (name: string, session: ShellSession, user: string, group: string): string | void => {
  if (!findUser(session.vfs, user)) return `${name}: unknown user ${user}`;
  if (!groupNamed(session, group)) return `${name}: unknown group ${group}`;
  addMember(session.vfs, user, group);
};

const adduser = applet("adduser", "Create a user", { bool: "SDHk", value: "hgsGu" }, "adduser [OPTIONS] USER [GROUP]\n\nCreate new user, or add USER to GROUP\n\n\t-h DIR\t\tHome directory\n\t-g GECOS\tGECOS field\n\t-s SHELL\tLogin shell\n\t-G GRP\t\tGroup\n\t-S\t\tCreate a system user\n\t-D\t\tDon't assign a password\n\t-H\t\tDon't create home directory\n\t-u UID\t\tUser id", function* (f, session, io) {
  const { vfs } = session;
  const [name, group] = f.operands;
  if (group !== undefined) return join("adduser", session, name, group);
  if (findUser(vfs, name)) return `adduser: user '${name}' in use`;
  const own = f.get("G");
  if (own !== undefined && !groupNamed(session, own)) return `adduser: unknown group ${own}`;
  const system = f.has("S");
  const uid = f.get("u") !== undefined ? Number(f.get("u")) : system ? firstFree(listUsers(vfs).map((u) => u.uid), 100) : freeId(vfs);
  if (own === undefined && !system) {
    if (groupNamed(session, name)) return `adduser: group '${name}' in use`;
    addGroup(vfs, name, uid);
  }
  const main = groupNamed(session, own ?? (system ? "nogroup" : name));
  const home = f.get("h") ?? `/home/${name}`;
  addUser(vfs, { name, uid, gid: main?.gid ?? 65_534, comment: f.get("g") ?? "Linux User,,,", home, shell: f.get("s") ?? (system ? "/bin/false" : "/bin/ash") });
  if (!f.has("H") && !vfs.exists(home)) makeHome(vfs, home, name, main?.name ?? "nogroup", "drwxr-sr-x");
  if (system || f.has("D")) return;
  io.write(lines([`Changing password for ${name}`]));
  const first = yield* ask(io, "New password: ", true);
  const again = yield* ask(io, "Retype password: ", true);
  if (!first || first !== again) return `${first === again ? "" : "Passwords don't match\n"}passwd: password for ${name} is unchanged`;
  setShadow(vfs, name, { 1: seal(first), 2: String(today()) });
  io.write(lines([`passwd: password for ${name} changed by root`]));
});

const addgroup = applet("addgroup", "Create a group", { bool: "S", value: "g" }, "addgroup [-g GID] [-S] [USER] GROUP\n\nAdd a group or add a user to a group\n\n\t-g GID\tGroup id\n\t-S\tCreate a system group", function* (f, session) {
  const { vfs } = session;
  const [name, group] = f.operands;
  if (group !== undefined) return join("addgroup", session, name, group);
  if (groupNamed(session, name)) return `addgroup: group '${name}' in use`;
  // 100 is the group `users`.
  addGroup(vfs, name, f.get("g") !== undefined ? Number(f.get("g")) : f.has("S") ? firstFree(listGroups(vfs).map((g) => g.gid), 101) : freeId(vfs));
});

const removing = (name: string, usage: string, body: (session: ShellSession, first: string, group: string | undefined, f: ParsedFlags) => string | void) =>
  applet(name, name === "deluser" ? "Remove a user" : "Remove a group", { bool: "", long: ["remove-home"] }, usage, function* (f, session) {
    return body(session, f.operands[0], f.operands[1], f);
  });

const leave = (name: string, session: ShellSession, user: string, group: string): string | void => {
  if (!findUser(session.vfs, user)) return `${name}: unknown user ${user}`;
  if (!groupNamed(session, group)) return `${name}: unknown group ${group}`;
  if (!isMember(session.vfs, user, group)) return `${name}: can't find ${user} in /etc/group`;
  editMembers(session.vfs, group, (m) => m.filter((x) => x !== user));
};

const deluser = removing("deluser", "deluser [--remove-home] USER\n\nDelete USER from the system", (session, user, group, f) => {
  if (group !== undefined) return leave("deluser", session, user, group);
  const known = findUser(session.vfs, user);
  if (!known) return `deluser: unknown user ${user}`;
  if (f.has("remove-home")) session.removeItem(known.home, true);
  dropUser(session.vfs, user);
});

const delgroup = removing("delgroup", "delgroup [USER] GROUP\n\nDelete group GROUP from the system or user USER from group GROUP", (session, first, group) => {
  if (group !== undefined) return leave("delgroup", session, first, group);
  const known = groupNamed(session, first);
  if (!known) return `delgroup: unknown group ${first}`;
  const owner = listUsers(session.vfs).find((u) => u.gid === known.gid);
  if (owner) return `delgroup: '${owner.name}' still has '${first}' as their primary group!`;
  dropGroup(session.vfs, first);
});

export const busyboxAccounts: Record<string, Command> = { adduser, addgroup, deluser, delgroup };
