/** Looking at names, addresses and ports. */
import { listGroups, listUsers } from "@/lib/access";
import type { ShellSession } from "@/lib/ShellSession";
import { addressOf } from "@/lib/web";
import { Command } from "@/types/types";
import { err, lines, parseFlags } from "./util";

const hostsFile = (session: ShellSession) =>
  (session.getFile("/etc/hosts")?.content ?? "127.0.0.1 localhost\n").split("\n").map((l) => l.replace(/#.*/, "").trim().split(/\s+/)).filter((r) => r.length > 1);

/** The address a name stands for on this computer, or null. */
const resolve = (session: ShellSession, name: string): string | null => {
  const row = hostsFile(session).find(([, ...names]) => names.includes(name));
  if (row) return row[0];
  const near = session.lookup(name);
  if (near) return near.ip;
  return name.includes(".") && !session.offline && !name.endsWith(".invalid") ? addressOf(name) : null;
};

export const hostname: Command = {
  name: "hostname",
  description: "Print the name of this computer",
  execute: (args, session: ShellSession) => {
    if (args.some((a) => /^-[iI]$/.test(a))) {
      const own = hostsFile(session).filter(([ip, ...names]) => names.includes(session.envVars.HOSTNAME) && ip !== "127.0.0.1").map(([ip]) => ip);
      return lines([own.join(" ") || "192.0.2.15"]);
    }
    if (args.length > 0 && !args[0].startsWith("-")) return [err("hostname: you must be root to change the host name")];
    return lines([(session.getFile("/etc/hostname")?.content ?? session.envVars.HOSTNAME ?? "localhost").trim()]);
  },
};

export const getent: Command = {
  name: "getent",
  description: "Look something up in the lists of the system: hosts, passwd, group",
  execute: (args, session: ShellSession) => {
    const [list, ...keys] = args;
    let found: string[];
    if (list === "hosts" || list === "ahosts") {
      found = keys.flatMap((k) => {
        const ip = resolve(session, k);
        return ip ? [`${ip.padEnd(15)} ${k}`] : [];
      });
    } else if (list === "passwd") found = (session.getFile("/etc/passwd")?.content ?? "").split("\n").filter((l) => l && (keys.length === 0 || keys.includes(l.split(":")[0]) || listUsers(session.vfs).some((u) => keys.includes(String(u.uid)) && l.startsWith(`${u.name}:`))));
    else if (list === "group") found = listGroups(session.vfs).filter((g) => keys.length === 0 || keys.includes(g.name)).map((g) => `${g.name}:x:${g.gid}:${g.members.join(",")}`);
    else return [err(list ? `Unknown database: ${list}\nTry \`getent --help' for more information.` : "getent: wrong number of arguments\nTry `getent --help' for more information.")];
    if (found.length === 0) session.status = 2;
    return lines(found);
  },
};

export const nslookup: Command = {
  name: "nslookup",
  description: "Ask the name server for an address",
  execute: (args, session: ShellSession) => {
    const name = args.find((a) => !a.startsWith("-"));
    if (!name) return [err("usage: nslookup NAME")];
    const server = (session.getFile("/etc/resolv.conf")?.content ?? "").match(/nameserver\s+(\S+)/)?.[1] ?? "192.0.2.53";
    const head = `Server:\t\t${server}\nAddress:\t${server}#53\n`;
    const near = session.lookup(name);
    const ip = near?.ip ?? resolve(session, name);
    if (!ip) {
      session.status = 1;
      return lines([head, `** server can't find ${name}: NXDOMAIN`]);
    }
    return lines([head, `Non-authoritative answer:\nName:\t${name}\nAddress: ${ip}`]);
  },
};

export const ss: Command = {
  name: "ss",
  description: "List the ports programs listen on",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "tulnpa" });
    const open = f.has("l") || f.has("a") ? session.openPorts() : [];
    const row = (cells: string[]) => `${cells[0].padEnd(8)}${cells[1].padEnd(8)}${cells[2].padEnd(8)}${cells[3].padStart(20)}  ${cells[4]}`.trimEnd();
    return lines([row(["State", "Recv-Q", "Send-Q", "Local Address:Port", "Peer Address:Port"]), ...open.map((p) => row(["LISTEN", "0", "511", `${p.local ? "127.0.0.1" : "0.0.0.0"}:${p.port}`, "0.0.0.0:*"]))]);
  },
};
export const netstat: Command = {
  name: "netstat",
  description: "List the ports programs listen on",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "tulnpa" });
    const open = f.has("l") || f.has("a") ? session.openPorts() : [];
    return lines(["Active Internet connections (only servers)", "Proto Recv-Q Send-Q Local Address           Foreign Address         State", ...open.map((p) => `tcp        0      0 ${`${p.local ? "127.0.0.1" : "0.0.0.0"}:${p.port}`.padEnd(23)} 0.0.0.0:*               LISTEN`)]);
  },
};
