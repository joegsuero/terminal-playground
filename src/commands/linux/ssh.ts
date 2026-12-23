/** ssh and scp. This computer is the only one that answers: the others are not there. */
import { KERNEL } from "@/lib/hardware";
import { findUser } from "@/lib/access";
import { byteLength, toBytes } from "@/lib/bytes";
import { digest } from "@/lib/hash";
import type { ProcessIO, Running } from "@/lib/process";
import { ShellSession } from "@/lib/ShellSession";
import { strftime } from "@/lib/strftime";
import type { Command, TerminalLine } from "@/types/types";
import { fingerprint } from "./keys";
import { reach, resolve } from "./net";
import { baseName, err, info, joinPath, lines, note, parseFlags, setTime } from "./util";

/** Why there is no connection, or null when there is one. */
const unreachable = function* (session: ShellSession, host: string, port: number): Running<string | null> {
  if (!resolve(session, host)) return `ssh: Could not resolve hostname ${host}: Name or service not known`;
  const found = reach(session, host, port);
  if (found === "timeout") yield { wait: 2000 };
  return found === "open" ? null : `ssh: connect to host ${host} port ${port}: ${found === "timeout" ? "Connection timed out" : "Connection refused"}`;
};
const ALONE = "The playground has no other computers. ssh localhost does open a session here.";

/** Ask once whether the computer is the right one, and remember it. */
const trust = function* (session: ShellSession, host: string, io: ProcessIO): Running<boolean> {
  const path = `${session.user.home}/.ssh/known_hosts`;
  const known = session.getFile(path)?.content ?? "";
  if (known.split("\n").some((l) => l.split(" ")[0] === host)) return true;
  const key = fingerprint(digest("sha256", toBytes(`host key of ${session.envVars.HOSTNAME}`)));
  if (!session.interactive || io.in) {
    io.write([err("Host key verification failed.")]);
    return false;
  }
  io.write(lines([`The authenticity of host '${host} (${resolve(session, host)})' can't be established.`, `ED25519 key fingerprint is ${key}.`, "This key is not known by any other names."]));
  const answer = yield { ask: { prompt: "Are you sure you want to continue connecting (yes/no/[fingerprint])? " } };
  if (answer?.trim() !== "yes" && answer?.trim() !== key) {
    io.write([err("Host key verification failed.")]);
    return false;
  }
  session.createDirectory(`${session.user.home}/.ssh`);
  session.setPermissions(`${session.user.home}/.ssh`, "drwx------");
  session.createFile(path, `${known}${host} ssh-ed25519 ${key.slice(7)}\n`);
  io.write([info(`Warning: Permanently added '${host}' (ED25519) to the list of known hosts.`)]);
  return true;
};

export const ssh: Command = {
  name: "ssh",
  description: "Open a session on another computer",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    // The options end at the name of the computer: what follows is a command for it.
    const valued = "bcDEeFIiJLlmOopQRSWw";
    let i = 0;
    while (i < args.length && /^-./.test(args[i])) i += args[i].length === 2 && valued.includes(args[i][1]) ? 2 : 1;
    const f = parseFlags(args.slice(0, i), { bool: "46AaCfGgKkMNnqsTtVvXxYy", value: valued });
    const [target, ...command] = args.slice(i);
    const fail = (message: string) => {
      io.write([err(message)]);
      return 255;
    };
    if (f.has("V")) {
      io.write([info("OpenSSH_9.2p1 Debian-2+deb12u3, OpenSSL 3.0.13 30 Jan 2024")]);
      return 0;
    }
    if (f.unknown || target === undefined) return fail(`${f.unknown ? `unknown option -- ${f.unknown}\n` : ""}usage: ssh [-46AaCfGgKkMNnqsTtVvXxYy] [-B bind_interface] [-b bind_address]\n           [-i identity_file] [-J destination] [-L address] [-l login_name]\n           [-o option] [-p port] destination [command [argument ...]]`);
    const [, user = f.get("l") ?? session.user.name, host, at] = target.match(/^(?:ssh:\/\/)?(?:([^@]+)@)?([^:/]+)(?::(\d+))?$/) ?? [];
    if (!host) return fail(`ssh: Could not resolve hostname ${target}: Name or service not known`);
    if (f.get("i") !== undefined && !session.pathExists(f.get("i")!)) io.write([info(`Warning: Identity file ${f.get("i")} not accessible: ${session.whyMissing(f.get("i")!)}.`)]);
    const problem = yield* unreachable(session, host, Number(f.get("p") ?? at ?? 22));
    if (problem) {
      fail(problem);
      io.write([note(ALONE)]);
      return 255;
    }
    if (!(yield* trust(session, host, io))) return 255;
    // Only your own user has a key that opens this computer.
    const account = findUser(session.vfs, user);
    if (!account || user !== session.user.name) return fail(`${user}@${host}: Permission denied (publickey).`);
    if (Object.getPrototypeOf(session) !== ShellSession.prototype) return fail(`Connection closed by ${resolve(session, host)} port 22`);

    const other = new ShellSession(session.vfs, { user: account, cwd: account.home });
    if (command.length > 0) {
      other.interactive = false;
      const run = other.execute(command.join(" "));
      let { code } = run;
      io.write(run.lines);
      for (let step: { next?: number | null; done?: boolean; code?: number } = { next: run.stream?.delay }; run.stream && !step.done; code = step.code ?? code) {
        yield { wait: step.next ?? 0 };
        const tick = run.stream.tick();
        io.write(tick.lines);
        step = tick;
      }
      other.close();
      return code;
    }
    if (!session.interactive || io.in) {
      other.close();
      return fail("Pseudo-terminal will not be allocated because stdin is not a terminal.");
    }
    io.write(lines([`${KERNEL.name} ${session.envVars.HOSTNAME} ${KERNEL.release} ${KERNEL.version} ${KERNEL.machine}`, `Last login: ${strftime("%a %b %e %H:%M:%S %Y", new Date())} from ${resolve(session, host)}`]));
    yield { attach: other };
    io.write([info(`Connection to ${host} closed.`)]);
    return other.lastExit;
  },
};

export const scp: Command = {
  name: "scp",
  description: "Copy files to or from another computer",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    const f = parseFlags(args, { bool: "346ABCOpqRrsTv", value: "cDFiJloPSX" });
    const operands = [...f.operands];
    const target = operands.length > 1 ? operands.pop()! : undefined;
    const fail = (message: string) => {
      io.write([err(message)]);
      return 1;
    };
    if (f.unknown || target === undefined) return fail(`${f.unknown ? `unknown option -- ${f.unknown}\n` : ""}usage: scp [-346ABCOpqRrsTv] [-c cipher] [-D sftp_server_path] [-F ssh_config]\n           [-i identity_file] [-J destination] [-l limit] [-o ssh_option]\n           [-P port] [-S program] [-X sftp_option] source ... target`);
    /** "user@host:path", or null for a file of this computer. */
    const remote = (path: string) => path.match(/^(?:([^@/:]+)@)?([^/:]+):(.*)$/);
    const paths: string[] = [];
    for (const path of [...operands, target]) {
      const m = remote(path);
      if (!m) {
        paths.push(path);
        continue;
      }
      const problem = yield* unreachable(session, m[2], Number(f.get("P") ?? 22));
      if (problem) {
        fail(`${problem}\nscp: Connection closed`);
        io.write([note(ALONE)]);
        return 255;
      }
      if (!(yield* trust(session, m[2], io))) return 255;
      if (m[1] !== undefined && m[1] !== session.user.name) return fail(`${m[1]}@${m[2]}: Permission denied (publickey).\nscp: Connection closed`);
      // A path of the other side starts at the home of the user.
      paths.push(m[3].startsWith("/") ? m[3] : joinPath(session.user.home, m[3] || "."));
    }
    const dest = paths.pop()!;
    let status = 0;
    const said: TerminalLine[] = [];
    const copy = (from: string, to: string) => {
      const item = session.getFile(from);
      const trouble = (message: string) => {
        said.push(err(message));
        status = 1;
      };
      if (!item) return trouble(`scp: stat local "${from}": ${session.whyMissing(from)}`);
      if (item.type === "directory") {
        if (!f.has("r")) return trouble(`scp: local "${from}" is not a regular file`);
        if (!session.pathExists(to) && !session.createDirectory(to)) return trouble(`scp: mkdir "${to}": ${session.problem}`);
        for (const child of session.getDirectory(from)) copy(joinPath(from, child.name), joinPath(to, child.name));
        return;
      }
      if (!session.can(from, "r")) return trouble(`scp: open local "${from}": Permission denied`);
      if (!session.createFile(to, item.content ?? "")) return trouble(`scp: dest open "${to}": ${session.problem}`);
      if (f.has("p")) setTime(session, to, item.modified);
      const size = byteLength(item.content ?? "");
      const shown = size < 10_240 ? `${size} ` : size < 10_485_760 ? `${Math.round(size / 1024)}KB` : `${Math.round(size / 1024 ** 2)}MB`;
      if (!f.has("q")) said.push(...lines([`${baseName(from).padEnd(46)}100% ${shown.padStart(6)} ${(size / 1024 / 0.4).toFixed(1).padStart(7)}KB/s   00:00`]));
    };
    if (paths.length > 1 && !session.isDirectory(dest)) return fail(`scp: ${dest}: ${session.pathExists(dest) ? "Not a directory" : session.whyMissing(dest)}`);
    for (const path of paths) copy(path, session.isDirectory(dest) ? joinPath(dest, baseName(session.resolvePath(path))) : dest);
    io.write(said);
    return status;
  },
};
