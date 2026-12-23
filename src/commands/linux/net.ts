/** Looking at names, addresses and ports. */
import { listGroups, listUsers } from "@/lib/access";
import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { addressOf, isPublicName, parseUrl } from "@/lib/web";
import { strftime } from "@/lib/strftime";
import type { Command } from "@/types/types";
import { Listening, listening, serviceName } from "./sockets";
import { badFlag, err, info, lines, note, parseFlags, text } from "./util";

const hostsFile = (session: ShellSession) =>
  (session.getFile("/etc/hosts")?.content ?? "127.0.0.1 localhost\n").split("\n").map((l) => l.replace(/#.*/, "").trim().split(/\s+/)).filter((r) => r.length > 1);

/** The address a name stands for on this computer, or null. */
export const resolve = (session: ShellSession, name: string): string | null => {
  if (/^\d+(\.\d+){3}$/.test(name)) return name;
  const row = hostsFile(session).find(([, ...names]) => names.includes(name));
  if (row) return row[0];
  if (/^(.+\.)?localhost$/.test(name) || name === session.envVars.HOSTNAME) return "127.0.0.1";
  const near = session.lookup(name);
  if (near) return near.ip;
  return isPublicName(name) && !session.offline ? addressOf(name) : null;
};

/** The addresses of this computer that others know: not 127.0.0.1, nor the 127.0.1.1 its name has. */
const ownAddresses = (session: ShellSession) => {
  const own = hostsFile(session).filter(([ip, ...names]) => names.includes(session.envVars.HOSTNAME) && !ip.startsWith("127.")).map(([ip]) => ip);
  return own.length > 0 ? own : session.offline ? [] : ["192.0.2.15"];
};

export const hostname: Command = {
  name: "hostname",
  description: "Print the name of this computer",
  execute: (args, session: ShellSession) => {
    const name = (session.getFile("/etc/hostname")?.content ?? session.envVars.HOSTNAME ?? "localhost").trim();
    if (args.some((a) => /^-[iI]$/.test(a))) return lines([ownAddresses(session).join(" ") || "127.0.0.1"]);
    if (args[0] === "-s") return lines([name.split(".")[0]]);
    if (args[0] === "-d") return lines([name.split(".").slice(1).join(".")]);
    if (args.length > 0 && args[0] !== "-f") {
      if (args[0].startsWith("-")) return [badFlag("hostname", args[0].slice(1))];
      if (session.user.uid !== 0) return [err("hostname: you must be root to change the host name")];
      session.createFile("/etc/hostname", `${args[0]}\n`);
      session.envVars.HOSTNAME = args[0];
      return [];
    }
    return lines([name]);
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

// ---- Names: nslookup, dig, host, whois ---------------------------------------------------------------

const nameServer = (session: ShellSession) => (session.getFile("/etc/resolv.conf")?.content ?? "").match(/nameserver\s+(\S+)/)?.[1] ?? "192.0.2.53";

export const nslookup: Command = {
  name: "nslookup",
  description: "Ask the name server for an address",
  execute: (args, session: ShellSession) => {
    const name = args.find((a) => !a.startsWith("-"));
    if (!name) return [err("usage: nslookup NAME")];
    const server = nameServer(session);
    const head = `Server:\t\t${server}\nAddress:\t${server}#53\n`;
    const near = session.lookup(name);
    const ip = near?.ip ?? resolve(session, name);
    if (!ip) {
      session.status = 1;
      return lines([head, `** server can't find ${name}: NXDOMAIN`]);
    }
    return lines([head, `Non-authoritative answer:\n${(near?.all ?? [ip]).map((a) => `Name:\t${near?.full ?? name}\nAddress: ${a}`).join("\n")}`]);
  },
};

const TYPES = ["A", "AAAA", "MX", "NS", "TXT", "CNAME", "SOA", "PTR", "CAA", "SRV", "ANY"];
/** The records the playground knows, besides the address of every name. */
const RECORDS: Record<string, Record<string, string[]>> = {
  "example.com": { NS: ["a.iana-servers.net.", "b.iana-servers.net."], MX: ["0 ."], TXT: ['"v=spf1 -all"'], SOA: ["ns.icann.org. noc.dns.icann.org. 2026010100 7200 3600 1209600 3600"] },
};
/** The answers to a question, or null when the name does not exist. */
const ask = (session: ShellSession, name: string, type: string): string[] | null => {
  const ip = resolve(session, name);
  if (type === "PTR") return [];
  if (!ip) return null;
  return type === "A" ? [ip] : Object.hasOwn(RECORDS, name) ? RECORDS[name][type] ?? [] : [];
};

const dig: Command = {
  name: "dig",
  description: "Ask the name server, and show the whole answer",
  execute: (args, session: ShellSession) => {
    let server = nameServer(session);
    let type = "A";
    const names: string[] = [];
    const plus = new Set<string>();
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a.startsWith("@")) server = resolve(session, a.slice(1)) ?? a.slice(1);
      else if (a.startsWith("+")) plus.add(a.slice(1));
      else if (a === "-t") type = (args[++i] ?? "A").toUpperCase();
      else if (a === "-x") {
        names.push(`${(args[++i] ?? "").split(".").reverse().join(".")}.in-addr.arpa`);
        type = "PTR";
      } else if (a.startsWith("-")) return [err(`Invalid option: ${a}\nUsage:  dig [@global-server] [domain] [q-type] [q-class] {q-opt}\n            {global-d-opt} host [@local-server] {local-d-opt}\n            [ host [@local-server] {local-d-opt} [...]]\n\nUse "dig -h" (or "dig -h | more") for complete list of options`)];
      else if (TYPES.includes(a.toUpperCase()) && names.length + Number(args.length > 1) > 0) type = a.toUpperCase();
      else if (a.toUpperCase() !== "IN") names.push(a.replace(/\.$/, "").toLowerCase());
    }
    if (plus.has("trace")) return [err("dig: the playground has no other name servers to go through: +trace is not available")];
    if (session.offline) {
      session.status = 9;
      return lines([`;; communications error to ${server}#53: timed out`, ";; no servers could be reached"]);
    }
    return names.flatMap((name) => {
      const answers = ask(session, name, type);
      if (plus.has("short")) return lines(answers ?? []);
      const row = (rest: string) => `${`${name}.`.padEnd(23)} `.replace(/ +$/, "\t") + rest;
      const answer = (answers ?? []).map((a) => row(`3600\tIN\t${type}\t${a}`));
      if (plus.has("noall")) return lines(plus.has("answer") ? answer : []);
      const authority = answer.length === 0 ? [`${(name.split(".").slice(-2).join(".") + ".").padEnd(23).replace(/ +$/, "\t")}900\tIN\tSOA\tns1.${name.split(".").slice(-2).join(".")}. hostmaster.${name.split(".").slice(-2).join(".")}. 2026010100 7200 3600 1209600 900`] : [];
      return lines([
        "", `; <<>> DiG 9.18.28 <<>> ${args.join(" ")}`, ";; global options: +cmd", ";; Got answer:",
        `;; ->>HEADER<<- opcode: QUERY, status: ${answers ? "NOERROR" : "NXDOMAIN"}, id: ${1000 + Math.floor(Math.random() * 60_000)}`,
        `;; flags: qr rd ra; QUERY: 1, ANSWER: ${answer.length}, AUTHORITY: ${authority.length}, ADDITIONAL: 1`, "",
        ";; OPT PSEUDOSECTION:", "; EDNS: version: 0, flags:; udp: 1232", ";; QUESTION SECTION:", `;${name}.`.padEnd(24).replace(/ +$/, "\t\t") + `IN\t${type}`, "",
        ...(answer.length > 0 ? [";; ANSWER SECTION:", ...answer, ""] : []), ...(authority.length > 0 ? [";; AUTHORITY SECTION:", ...authority, ""] : []),
        `;; Query time: ${8 + Math.floor(Math.random() * 20)} msec`, `;; SERVER: ${server}#53(${server}) (UDP)`, `;; WHEN: ${strftime("%a %b %d %H:%M:%S %Z %Y", new Date())}`, `;; MSG SIZE  rcvd: ${40 + name.length + answer.length * 16}`, "",
      ]);
    });
  },
};

const host: Command = {
  name: "host",
  description: "Turn a name into an address",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "av4", value: "t" });
    const [name] = f.operands;
    if (!name) return [err("Usage: host [-aCdilrTvVw] [-c class] [-N ndots] [-t type] [-W time]\n            [-R number] [-m flag] [-p port] hostname [server]")];
    const type = (f.get("t") ?? "A").toUpperCase();
    const answers = ask(session, name, type);
    if (!answers) {
      session.status = 1;
      return lines([`Host ${name} not found: 3(NXDOMAIN)`]);
    }
    const words: Record<string, string> = { A: "has address", MX: "mail is handled by", NS: "name server", TXT: "descriptive text", SOA: "has SOA record" };
    if (answers.length === 0) return lines([`${name} has no ${type} record`]);
    return lines([...answers.map((a) => `${name} ${words[type] ?? `has ${type} record`} ${a}`), ...(f.get("t") === undefined ? (ask(session, name, "MX") ?? []).map((a) => `${name} mail is handled by ${a}`) : [])]);
  },
};

const whois: Command = {
  name: "whois",
  description: "Ask who has registered a name",
  execute: (args, session: ShellSession) => {
    if (args.length === 0) return [err("Usage: whois [OPTION]... OBJECT...")];
    session.status = 2;
    return [err("connect: Network is unreachable"), note("The registries of names are outside: the playground has no internet access.")];
  },
};

// ---- Interfaces: ip, ifconfig ---------------------------------------------------------------------------

interface Interface {
  index: number;
  name: string;
  mac?: string;
  ip?: string;
  bits: number;
  up: boolean;
}
const interfaces = (session: ShellSession): Interface[] => {
  const mac = (ip: string, vendor: string) => `${vendor}:${ip.split(".").slice(vendor.split(":").length === 2 ? 0 : 1).map((n) => Number(n).toString(16).padStart(2, "0")).join(":")}`;
  return [
    { index: 1, name: "lo", ip: "127.0.0.1", bits: 8, up: true },
    ...ownAddresses(session).map((ip, i) => ({ index: 2 + i, name: `eth${i}`, ip, bits: ip.startsWith("172.") ? 16 : 24, up: true, mac: ip.startsWith("172.") ? mac(ip, "02:42") : mac(ip, "52:54:00") })),
    // The bridge of the containers, on a computer that has Docker.
    ...(session.findCommand("docker") ? [{ index: 9, name: "docker0", ip: "172.17.0.1", bits: 16, up: true, mac: "02:42:9d:1c:5e:07" }] : []),
  ];
};
const network = (ip: string, bits: number) => ip.split(".").map((n, i) => (i < bits / 8 ? n : "0")).join(".");
const broadcast = (ip: string, bits: number) => ip.split(".").map((n, i) => (i < bits / 8 ? n : "255")).join(".");
const gateway = (i: Interface) => network(i.ip!, i.bits).replace(/0$/, "1");
const linkLocal = (mac: string) => {
  const b = mac.split(":").map((h) => parseInt(h, 16));
  const words = [((b[0] ^ 2) << 8) | b[1], (b[2] << 8) | 0xff, 0xfe00 | b[3], (b[4] << 8) | b[5]];
  return `fe80::${words.map((w) => w.toString(16)).join(":")}`;
};

const ip: Command = {
  name: "ip",
  description: "Show addresses, routes and network interfaces",
  execute: (args, session: ShellSession) => {
    const flags = args.filter((a) => a.startsWith("-"));
    const [given = "", action = "show", ...rest] = args.filter((a) => !a.startsWith("-"));
    const what = ["address", "route", "link", "neighbour", "rule"].find((w) => given !== "" && w.startsWith(given)) ?? (given === "neigh" || given === "neighbor" ? "neighbour" : undefined);
    const bad = flags.find((f) => !/^-(4|6|br|brief|c|color.*|o|oneline|s|stats|d|j|json)$/.test(f));
    if (bad) return [err(`Option "${bad}" is unknown, try "ip -help".`)];
    if (!what) {
      session.status = given === "" ? 255 : 1;
      return [err(given === "" ? "Usage: ip [ OPTIONS ] OBJECT { COMMAND | help }\nwhere  OBJECT := { address | link | neigh | route | rule }\n       OPTIONS := { -4 | -6 | -br[ief] | -c[olor] | -o[neline] }" : `Object "${given}" is unknown, try "ip help".`)];
    }
    const brief = flags.some((f) => /^-br/.test(f));
    const only = (n: string) => flags.includes(n);
    if (flags.some((f) => /^-j/.test(f))) return [err("ip: the playground has no -json")];
    const reads = ["show", "list", "lst", "sh", "s", "ls", "l", "get", "dev"].includes(action);
    if (!reads) {
      // Changing the network needs root, and here there is only one.
      session.status = 2;
      if (session.user.uid !== 0) return [err("RTNETLINK answers: Operation not permitted")];
      return [err(`ip: the playground does not change its network: ip ${given} ${action} is not available`)];
    }
    const all = interfaces(session);
    const named = action === "dev" ? rest[0] : rest.filter((w) => !["dev", "up"].includes(w))[0];

    if (what === "route") {
      const out = all.filter((i) => i.name !== "lo");
      const main = out.find((i) => i.name.startsWith("eth"));
      if (action === "get") {
        const to = named ?? "";
        const near = out.find((i) => network(to, i.bits) === network(i.ip!, i.bits));
        if (!/^\d+(\.\d+){3}$/.test(to)) return [err(`Error: any valid prefix is expected rather than "${to}".`)];
        if (to.startsWith("127.") || out.some((i) => i.ip === to)) return lines([`local ${to} dev lo src ${to} uid ${session.user.uid}`, "    cache <local>"]);
        const via = near ?? main;
        if (!via) return [err("RTNETLINK answers: Network is unreachable")];
        return lines([`${to} ${near ? "" : `via ${gateway(via)} `}dev ${via.name} src ${via.ip} uid ${session.user.uid} `, "    cache "]);
      }
      return lines([
        ...(main ? [`default via ${gateway(main)} dev ${main.name} ${main.ip!.startsWith("172.") ? "" : "proto static "}`] : []),
        ...out.map((i) => `${network(i.ip!, i.bits)}/${i.bits} dev ${i.name} proto kernel scope link src ${i.ip} `),
      ].filter((r) => named === undefined || r.startsWith(named)));
    }
    if (what === "neighbour") {
      const main = all.find((i) => i.name === "eth0");
      return lines(main ? [`${gateway(main)} dev eth0 lladdr 52:54:00:00:00:01 REACHABLE`] : []);
    }
    if (what === "rule") return lines(["0:\tfrom all lookup local", "32766:\tfrom all lookup main", "32767:\tfrom all lookup default"]);
    const shown = all.filter((i) => named === undefined || i.name === named);
    if (shown.length === 0) return [err(`Device "${named}" does not exist.`)];
    const six = (i: Interface) => (i.mac ? `${linkLocal(i.mac)}/64` : "::1/128");
    return lines(shown.flatMap((i) => {
      const state = i.name === "lo" ? "UNKNOWN" : "UP";
      const marks = i.name === "lo" ? "<LOOPBACK,UP,LOWER_UP>" : "<BROADCAST,MULTICAST,UP,LOWER_UP>";
      if (brief) return [`${i.name.padEnd(16)} ${state.padEnd(14)} ${what === "link" ? `${i.mac ?? "00:00:00:00:00:00"} ${marks} ` : [...(only("-6") ? [] : [`${i.ip}/${i.bits}`]), ...(only("-4") ? [] : [six(i)])].join(" ") + " "}`];
      const head = `${i.index}: ${i.name}: ${marks} mtu ${i.name === "lo" ? 65536 : 1500} qdisc ${i.name === "lo" || i.name === "docker0" ? "noqueue" : "fq_codel"} state ${state}${what === "link" ? " mode DEFAULT" : ""} group default qlen 1000`;
      const link = `    link/${i.name === "lo" ? "loopback" : "ether"} ${i.mac ?? "00:00:00:00:00:00"} brd ${i.mac ? "ff:ff:ff:ff:ff:ff" : "00:00:00:00:00:00"}`;
      const four = [`    inet ${i.ip}/${i.bits} ${i.mac ? `brd ${broadcast(i.ip!, i.bits)} scope global` : "scope host"} ${i.name}`, "       valid_lft forever preferred_lft forever"];
      const v6 = [`    inet6 ${six(i)} scope ${i.mac ? "link" : "host"} `, "       valid_lft forever preferred_lft forever"];
      if (only("-o") || only("-oneline")) return what === "link" ? [`${head}\\${link}`] : [`${i.index}: ${i.name}${four[0]}\\${four[1]}`];
      return [head, ...(only("-4") || only("-6") ? [] : [link]), ...(what === "link" ? [] : [...(only("-6") ? [] : four), ...(only("-4") ? [] : v6)])];
    }));
  },
};

const ifconfig: Command = {
  name: "ifconfig",
  description: "Show the network interfaces: the older ip addr",
  execute: (args, session: ShellSession) => {
    const [name, ...changes] = args.filter((a) => a !== "-a");
    const shown = interfaces(session).filter((i) => name === undefined || i.name === name);
    if (shown.length === 0) return [err(`${name}: error fetching interface information: Device not found`)];
    if (changes.length > 0) return [err(session.user.uid !== 0 ? "SIOCSIFADDR: Operation not permitted" : "ifconfig: the playground does not change its network")];
    const mask = (bits: number) => broadcast("0.0.0.0", bits).split(".").map((n) => 255 - Number(n)).join(".");
    return lines(shown.sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((i) => {
      const up = Math.floor((Date.now() - session.machine.booted) / 1000) * (i.mac ? 1 : 0);
      const traffic = (way: string, packets: number, bytes: number) => [`        ${way} packets ${packets}  bytes ${bytes} (${bytes < 1000 ? `${bytes.toFixed(1)} B` : bytes < 1e6 ? `${(bytes / 1000).toFixed(1)} KB` : `${(bytes / 1e6).toFixed(1)} MB`})`, `        ${way} errors 0  dropped 0 ${way === "RX" ? " overruns 0  frame 0" : "overruns 0  carrier 0  collisions 0"}`];
      return [
        `${i.name}: flags=${i.mac ? "4163<UP,BROADCAST,RUNNING,MULTICAST>" : "73<UP,LOOPBACK,RUNNING>"}  mtu ${i.mac ? 1500 : 65536}`,
        `        inet ${i.ip}  netmask ${mask(i.bits)}${i.mac ? `  broadcast ${broadcast(i.ip!, i.bits)}` : ""}`,
        `        inet6 ${i.mac ? linkLocal(i.mac) : "::1"}  prefixlen ${i.mac ? 64 : 128}  scopeid ${i.mac ? "0x20<link>" : "0x10<host>"}`,
        ...(i.mac ? [`        ether ${i.mac}  txqueuelen 1000  (Ethernet)`] : ["        loop  txqueuelen 1000  (Local Loopback)"]),
        ...traffic("RX", up * 3, up * 1890), ...traffic("TX", up * 2, up * 214), "",
      ];
    }));
  },
};

// ---- Ports: ss, netstat, nc, telnet -----------------------------------------------------------------------

interface Socket extends Listening {
  state: "LISTEN" | "ESTAB";
  peer: string;
}
/** What listens, and who is connected: whoever came in through ssh. */
const sockets = (session: ShellSession): Socket[] => {
  const open = listening(session).map((s): Socket => ({ ...s, state: "LISTEN", peer: "" }));
  const ssh = open.find((s) => s.port === 22);
  return ssh && session.machine.get(session.pid)?.ppid === ssh.pid ? [...open, { ...ssh, state: "ESTAB", peer: "192.0.2.10:40022" }] : open;
};
/** Only root sees the programs of others. */
const mine = (session: ShellSession, s: Socket) => s.pid !== undefined && (session.user.uid === 0 || s.user === session.user.name);
const portName = (port: number, numeric: boolean) => (numeric ? undefined : serviceName(port)) ?? String(port);

export const ss: Command = {
  name: "ss",
  description: "List the ports programs listen on, and the connections",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "tulnpa46exrsmioHO", long: ["tcp", "udp", "listening", "numeric", "processes", "all", "no-header", "summary"] });
    if (f.unknown) return [err(`ss: ${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\nUsage: ss [ OPTIONS ]\n       ss [ OPTIONS ] [ FILTER ]`)];
    const all = sockets(session);
    const count = (state: string) => all.filter((s) => s.state === state).length;
    if (f.has("s", "summary")) return lines([`Total: ${all.length + 120}`, `TCP:   ${all.length} (estab ${count("ESTAB")}, closed 0, orphaned 0, timewait 0)`, "", "Transport Total     IP        IPv6", ...[["RAW", 0], ["UDP", 0], ["TCP", all.length], ["INET", all.length], ["FRAG", 0]].map(([k, n]) => `${String(k).padEnd(10)}${String(n).padEnd(10)}${String(n).padEnd(10)}0`), ""]);
    const [tcp, udp] = [f.has("t", "tcp"), f.has("u", "udp")];
    const filter = f.operands.join(" ").match(/(?:([sd])port\s*(?:=|==|eq)?\s*:?(\w+))/);
    const shown = all.filter((s) => (f.has("a", "all") || (s.state === "LISTEN") === f.has("l", "listening")) && (!(tcp || udp) || (s.protocol === "tcp" ? tcp : udp)) && (!filter || (filter[1] === "s" ? [String(s.port), serviceName(s.port)].includes(filter[2]) : s.peer.endsWith(`:${filter[2]}`))));
    const numeric = f.has("n", "numeric");
    // With only one kind of socket there is no column for it.
    const kinds = tcp === udp;
    const address = (s: Socket) => `${s.local ? "127.0.0.1" : s.state === "ESTAB" ? ownAddresses(session)[0] : "0.0.0.0"}:${portName(s.port, numeric)}`;
    const rows = shown.map((s) => ({ kind: s.protocol, state: s.state, cells: ["0", s.state === "LISTEN" ? (s.port === 22 ? "128" : "511") : "0"], here: address(s), there: s.peer || "0.0.0.0:*", process: f.has("p", "processes") && mine(session, s) ? `users:(("${s.program}",pid=${s.pid},fd=3))` : "" }));
    const [here, there] = [Math.max(18, ...rows.map((r) => r.here.length)), Math.max(17, ...rows.map((r) => r.there.length))];
    const noState = !f.has("a", "all") && !f.has("l", "listening");
    const line = (kind: string, state: string, queue: string[], a: string, b: string, process: string) =>
      `${kinds ? kind.padEnd(6) : ""}${noState && !kinds ? state.padEnd(6) : state.padEnd(7)}${queue[0].padEnd(7)}${queue[1].padEnd(7)}${a.padStart(here)} ${b.padStart(there)} ${process}`.trimEnd();
    return lines([...(f.has("H", "no-header") ? [] : [line("Netid", "State", ["Recv-Q", "Send-Q"], "Local Address:Port", "Peer Address:Port", "Process")]), ...rows.map((r) => line(r.kind, r.state, r.cells, r.here, r.there, r.process))]);
  },
};

export const netstat: Command = {
  name: "netstat",
  description: "List ports and connections: the older ss",
  execute: (args, session: ShellSession) => {
    const f = parseFlags(args, { bool: "tulnparisecWo46", long: ["tcp", "udp", "listening", "numeric", "programs", "all", "route"] });
    if (f.unknown) return [err(`netstat: ${f.unknown.startsWith("--") ? `unrecognized option '${f.unknown}'` : `invalid option -- '${f.unknown}'`}\nusage: netstat [-vWeenNcCF] [<Af>] -r         netstat {-V|--version|-h|--help}\n       netstat [-vWnNcaeol] [<Socket> ...]`)];
    if (f.has("r", "route")) {
      const out = interfaces(session).filter((i) => i.name !== "lo");
      const row = (cells: string[]) => `${cells[0].padEnd(16)}${cells[1].padEnd(16)}${cells[2].padEnd(16)}${cells[3].padEnd(6)}    0 0          0 ${cells[4]}`;
      return lines(["Kernel IP routing table", "Destination     Gateway         Genmask         Flags   MSS Window  irtt Iface", ...out.slice(0, 1).map((i) => row([f.has("n", "numeric") ? "0.0.0.0" : "default", gateway(i), "0.0.0.0", "UG", i.name])), ...out.map((i) => row([network(i.ip!, i.bits), "0.0.0.0", i.bits === 16 ? "255.255.0.0" : "255.255.255.0", "U", i.name]))]);
    }
    const [tcp, udp] = [f.has("t", "tcp"), f.has("u", "udp")];
    const onlyListening = f.has("l", "listening");
    const numeric = f.has("n", "numeric");
    const shown = sockets(session).filter((s) => (f.has("a", "all") || (s.state === "LISTEN") === onlyListening) && (tcp === udp || (s.protocol === "tcp" ? tcp : udp)));
    const programs = f.has("p", "programs");
    const rows = shown.map((s) => {
      const local = `${s.local ? "127.0.0.1" : s.state === "ESTAB" ? ownAddresses(session)[0] : "0.0.0.0"}:${portName(s.port, numeric)}`;
      return `${s.protocol.padEnd(5)}      0      0 ${local.padEnd(23)} ${(s.peer || "0.0.0.0:*").padEnd(23)} ${(s.state === "ESTAB" ? "ESTABLISHED" : "LISTEN").padEnd(11)}${programs ? ` ${mine(session, s) ? `${s.pid}/${s.program}` : "-"}` : ""}`.padEnd(programs ? 100 : 0);
    });
    const warning = programs && session.user.uid !== 0 ? [info("(Not all processes could be identified, non-owned process info\n will not be shown, you would have to be root to see it all.)")] : [];
    const kind = f.has("a", "all") ? "servers and established" : onlyListening ? "only servers" : "w/o servers";
    return [...warning, ...lines([`Active Internet connections (${kind})`, `Proto Recv-Q Send-Q Local Address           Foreign Address         State      ${programs ? " PID/Program name    " : " "}`, ...rows])];
  },
};

type Reach = "open" | "refused" | "timeout" | "unknown";
/** Whether something answers at a port. */
export const reach = (session: ShellSession, name: string, port: number): Reach => {
  const address = resolve(session, name);
  if (!address) return "unknown";
  if ((address.startsWith("127.") || ownAddresses(session).includes(address)) && listening(session).some((s) => s.port === port)) return "open";
  const answer = session.request({ scheme: "http", host: name, port, path: "/" });
  // A server that does not speak HTTP says nothing, but it is there.
  if ("error" in answer) return answer.error === "empty" || answer.error === "reset" ? "open" : answer.error === "dns" ? "unknown" : "refused";
  const near = session.lookup(name) !== null || address.startsWith("127.");
  // Of the internet only the web is simulated: other ports answer nothing.
  return near || port === 80 || port === 443 ? "open" : "timeout";
};
const SSH_GREETING = "SSH-2.0-OpenSSH_9.2p1 Debian-2+deb12u3";

const nc: Command = {
  name: "nc",
  description: "Try a port, or talk to it by hand",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    const f = parseFlags(args, { bool: "zvnul46kNC", value: "wpsq" });
    const fail = (message: string) => {
      io.write([err(message)]);
      return 1;
    };
    if (f.unknown) return fail(`nc: invalid option -- '${f.unknown}'\nusage: nc [-46CDdFhklNnrStUuvZz] [-I length] [-i interval] [-M ttl]\n\t  [-m minttl] [-O length] [-P proxy_username] [-p source_port]\n\t  [-q seconds] [-s sourceaddr] [-T keyword] [-V rtable] [-W recvlimit]\n\t  [-w timeout] [-X proxy_protocol] [-x proxy_address[:port]]\n\t  [destination] [port]`);
    if (f.has("l")) return fail("nc: the playground has no other computer to connect to this one: -l is not available");
    const [name, ...ports] = f.operands;
    if (ports.length === 0) return fail(name === undefined ? "usage: nc [-46CDdFhklNnrStUuvZz] [-w timeout] [destination] [port]" : "nc: missing port number");
    const wanted: number[] = [];
    for (const range of ports) {
      const [first, last = first] = range.split("-").map(Number);
      if (!(first > 0 && last <= 65_535 && last >= first)) return fail(`nc: port number invalid: ${range}`);
      for (let port = first; port <= Math.min(last, first + 1023); port++) wanted.push(port);
    }
    const address = resolve(session, name);
    const kind = f.has("u") ? "udp" : "tcp";
    if (!address) return fail(`nc: getaddrinfo for host "${name}" port ${ports[0]}: Name or service not known`);
    let any = false;
    for (const port of wanted) {
      const found = reach(session, name, port);
      const where = f.has("n") || name === address ? name : `${name} (${address})`;
      if (found !== "open") {
        if (found === "timeout") yield { wait: Math.min(Number(f.get("w") ?? 3), 5) * 1000 };
        // Without -v a port that does not answer is only an exit status.
        if (f.has("v")) io.write([info(`nc: connect to ${where} port ${port} (${kind}) ${found === "timeout" ? "timed out: Operation now in progress" : "failed: Connection refused"}`)]);
        continue;
      }
      any = true;
      if (f.has("v")) io.write([info(`Connection to ${where} ${port} port [${kind}/${serviceName(port) ?? "*"}] succeeded!`)]);
      if (f.has("z")) continue;
      if (port === 22) io.write(lines([SSH_GREETING]));
      const sent = io.in ? io.in.rest() : yield* io.interpreter.typed();
      const request = sent.match(/^([A-Z]+) (\S+)(?: HTTP\/[\d.]+)?\r?\n/);
      if (!request || port === 22) continue;
      const [head, ...body] = sent.split(/\r?\n\r?\n/);
      const named = head.match(/^Host:\s*(\S+)/im)?.[1] ?? name;
      const answer = session.request({ ...(parseUrl(`http://${named}`) ?? { scheme: "http", host: name, port, path: "/" }), host: name, port, path: request[2] }, request[1], body.join("\n\n") || undefined);
      if (!("error" in answer)) io.write(text(`HTTP/1.1 ${answer.status} ${answer.reason}\r\nContent-Type: ${answer.type}\r\nContent-Length: ${answer.body.length}\r\nConnection: close\r\n\r\n${answer.body}`));
    }
    return Number(!any);
  },
};

const telnet: Command = {
  name: "telnet",
  description: "Connect to a port: an old way to see whether it answers",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    const [name, port = "23"] = args.filter((a) => !a.startsWith("-"));
    const say = (...list: string[]) => io.write(lines(list));
    if (name === undefined) {
      io.write([err("usage: telnet HOST [PORT]")]);
      return 1;
    }
    const address = resolve(session, name);
    if (!address) {
      io.write([err(`telnet: could not resolve ${name}/${port}: Name or service not known`)]);
      return 1;
    }
    say(`Trying ${address}...`);
    const found = reach(session, name, Number(port));
    if (found !== "open") {
      if (found === "timeout") yield { wait: 3000 };
      io.write([err(`telnet: Unable to connect to remote host: Connection ${found === "timeout" ? "timed out" : "refused"}`)]);
      return 1;
    }
    say(`Connected to ${name}.`, "Escape character is '^]'.");
    if (port === "22") say(SSH_GREETING);
    const typed: string[] = [];
    for (let line = yield { ask: { prompt: "" } }; line !== null && line !== undefined; line = yield { ask: { prompt: "" } }) {
      const request = typed[0]?.match(/^([A-Z]+) (\S+)/);
      if (line === "" && request) {
        const answer = session.request({ scheme: "http", host: name, port: Number(port), path: request[2] }, request[1]);
        if (!("error" in answer)) say(`HTTP/1.1 ${answer.status} ${answer.reason}`, `Content-Type: ${answer.type}`, `Content-Length: ${answer.body.length}`, "", answer.body.replace(/\n$/, ""));
        break;
      }
      typed.push(line);
    }
    say("Connection closed by foreign host.");
    return 1;
  },
};

export const networkTools: Record<string, Command> = { dig, host, whois, ip, ifconfig, nc, telnet };
