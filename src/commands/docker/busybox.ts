/** The commands BusyBox has its own version of: those of Alpine. */
import type { ShellSession } from "@/lib/ShellSession";
import type { ProcessIO, Running } from "@/lib/process";
import type { Command, TerminalLine } from "@/types/types";
import { plainVi } from "@/commands/linux/editors";
import { nslookup as plainNslookup } from "@/commands/linux/net";
import { ping as plainPing } from "@/commands/linux/ping";
import { ps as procps, table } from "@/commands/linux/ps";
import { cat as plainCat } from "@/commands/linux/text";
import { err, info, lines, parseFlags } from "@/commands/linux/util";
import { rawText } from "@/lib/process";
import { addressOf, headersOf, parseUrl } from "@/lib/web";
import { busyboxAccounts } from "./accounts";
import { program } from "./databases";
import { applets } from "./packages";

const BANNER = "BusyBox v1.36.1 (2023-11-07 18:53:09 UTC) multi-call binary.";

/** Everything that runs in the container, always in the same columns unless -o asks for others. */
const ps: Command = {
  ...procps,
  execute: (args, session: ShellSession) => {
    if (args.some((a) => a.startsWith("-o"))) return procps.execute(["-e", ...args], session, []);
    return lines(["PID   USER     TIME  COMMAND", ...table(session, ["ps", ...args].join(" ")).map((p) => `${String(p.pid).padStart(5)} ${p.user.padEnd(8)}  0:00 ${p.command}`)]);
  },
};

/** The program itself: `busybox ls` is its ls. */
const multi: Command = {
  name: "busybox",
  description: "Many small programs in one",
  ownHelp: true,
  execute: () => [],
  *run([name, ...args]: string[], _session: ShellSession, io: ProcessIO): Running<number | void> {
    const names = applets();
    if (name === "--list") return void io.write(lines(names));
    if (name === undefined || name === "--help") {
      const rows = names.reduce<string[]>((all, n) => (all.length > 0 && all[all.length - 1].length + n.length < 70 ? [...all.slice(0, -1), `${all[all.length - 1]}, ${n}`] : [...all, n]), []);
      return void io.write(lines([BANNER, "", "Usage: busybox [function [arguments]...]", "   or: busybox --list", "", "Currently defined functions:", `\t${rows.join(",\n\t")}`]));
    }
    if (names.includes(name)) return yield* io.interpreter.call([name, ...args], io, { functions: false });
    io.write([err(`${name}: applet not found`)]);
    return 127;
  },
};

/** The same command with the words BusyBox uses for its errors. */
const cat: Command = {
  ...plainCat,
  execute: (args, session: ShellSession, history, stdin) => {
    const all = plainCat.execute(args, session, history, stdin);
    return all.map((l) => (l.type === "error" ? { ...l, content: l.content.replace(/^cat: (.+): (No such file or directory|Permission denied)$/gm, "cat: can't open '$1': $2") } : l));
  },
};

/** What ping says, line by line, in the words of BusyBox. */
const pingWords = (lines: TerminalLine[]): TerminalLine[] =>
  lines.map((l) => ({
    ...l,
    content: l.content
      .replace(/^ping: (\S+): Name or service not known$/m, "ping: bad address '$1'")
      .replace(/^PING (\S+) \((\S+)\) 56\(84\) bytes of data\.$/m, "PING $1 ($2): 56 data bytes")
      .replace(/^64 bytes from (?:\S+ \()?([\d.]+)\)?: icmp_seq=(\d+) ttl=(\d+) time=([\d.]+) ms$/gm, (_, ip, seq, ttl, time) => `64 bytes from ${ip}: seq=${Number(seq) - 1} ttl=${ttl} time=${Number(time).toFixed(3)} ms`)
      .replace(/^(\d+ packets transmitted, \d+) received, (.*), time \d+ms$/m, "$1 packets received, $2")
      .replace(/^rtt min\/avg\/max\/mdev = (\S+)\/\S+ ms$/m, "round-trip min/avg/max = $1 ms"),
  }));

const ping: Command = {
  ...plainPing,
  execute: (args, session: ShellSession, history) => pingWords(plainPing.execute(args, session, history)),
  follow: (args, session: ShellSession) => {
    const live = plainPing.follow!(args, session);
    if (!live?.stream) return live;
    const { stream } = live;
    return {
      lines: pingWords(live.lines),
      stream: {
        ...stream,
        tick: () => {
          const { lines, next } = stream.tick();
          return { lines: pingWords(lines), next };
        },
        interrupt: () => pingWords(stream.interrupt()),
      },
    };
  },
};

const vi: Command = {
  ...plainVi,
  name: "vi",
  ownHelp: true,
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const [option] = args.filter((a) => a.startsWith("--"));
    if (!option) return yield* plainVi.run!(args, session, io);
    io.write([err(`vi: unrecognized option: ${option.slice(2)}`), info(`${BANNER}\n\nUsage: vi [-c CMD] [-R] [-H] [FILE]...\n\nEdit FILE\n\n\t-c CMD\tInitial command to run ($EXINIT and ~/.exrc also available)\n\t-R\tRead-only\n\t-H\tList available features`)]);
    return 1;
  },
};

const nslookup: Command = {
  ...plainNslookup,
  execute: (args, session: ShellSession, history) => {
    const all = plainNslookup.execute(args, session, history);
    return all.map((l) => ({ ...l, content: l.content.replace(/#53\n/, ":53\n").replace("\nNon-authoritative answer:\n", "\n") }));
  },
};

/** Seconds until a connection that nobody answers is given up. */
const PATIENCE = 130;

/** The small wget of BusyBox: fewer options, and messages of its own. */
const wget = program("wget", "Download files", function* (args, session, io) {
  const o = parseFlags(args, { bool: "cqS", value: "OPTUYot", long: ["quiet", "spider", "continue", "server-response", "no-check-certificate"], longValue: ["output-document", "directory-prefix", "timeout", "header", "post-data", "user-agent"] });
  const [raw] = o.operands;
  const usage = `${BANNER}\n\nUsage: wget [-cqS] [--spider] [-O FILE] [-o LOGFILE] [--header STR]\n\t[--post-data STR | --post-file FILE] [-Y on/off]\n\t[-P DIR] [-U AGENT] [-T SEC] URL...`;
  if (o.unknown) io.write([err(`wget: ${o.unknown.startsWith("--") ? `unrecognized option: ${o.unknown.slice(2)}` : `unrecognized option: ${o.unknown}`}\n${usage}`)]);
  else if (!raw) io.write([err(usage)]);
  if (o.unknown || !raw) return 1;
  const fail = (text: string) => {
    io.write([err(`wget: ${text}`)]);
    return 1;
  };
  let u = parseUrl(raw);
  if (!u) return fail(`bad address '${raw}'`);
  const say = (text: string) => o.has("q", "quiet") || io.write([info(text)]);
  const data = o.get("post-data");
  const headers = headersOf(o.all("header"), { "User-Agent": o.get("U", "user-agent") ?? "Wget" });
  for (let hops = 0; hops < 10; hops++) {
    const res = session.request({ ...u, headers }, data === undefined ? "GET" : "POST", data);
    if ("error" in res && res.error === "dns") return fail(`bad address '${u.host}${/:\d+/.test(raw) ? `:${u.port}` : ""}'`);
    const ip = /^localhost$/.test(u.host) ? "127.0.0.1" : session.lookup(u.host)?.ip ?? addressOf(u.host);
    say(`Connecting to ${u.host}${/:\d+/.test(raw) ? `:${u.port}` : ""} (${ip}:${u.port})`);
    if ("error" in res) {
      if (res.error === "timeout") {
        const limit = Number(o.get("T", "timeout") ?? Infinity);
        yield { wait: Math.min(limit, PATIENCE) * 1000 };
        return fail(limit < PATIENCE ? "download timed out" : `can't connect to remote host (${ip}): Operation timed out`);
      }
      return fail(res.error === "refused" ? `can't connect to remote host (${ip}): Connection refused` : res.error === "reset" ? "error getting response: Connection reset by peer" : "error getting response");
    }
    if (o.has("S", "server-response")) io.write([info(`  HTTP/1.1 ${res.status} ${res.reason}\n  Content-Type: ${res.type}\n  `)]);
    if (res.headers?.Location) {
      u = parseUrl(new URL(res.headers.Location, `${u.scheme}://${u.host}:${u.port}${u.path}`).href)!;
      continue;
    }
    if (res.status >= 400) return fail(`server returned error: HTTP/1.1 ${res.status} ${res.reason}`);
    if (o.has("spider")) {
      say("remote file exists");
      return 0;
    }
    const target = o.get("O", "output-document");
    if (target === "-") {
      say("writing to stdout");
      io.out.write(rawText(res.body));
      say("-                    100% |********************************|   " + `${res.body.length}  0:00:00 ETA\nwritten to stdout`);
      return 0;
    }
    const wanted = u.path.split("?")[0].split("/").pop() || "index.html";
    const file = target ?? (o.get("P", "directory-prefix") ? `${o.get("P", "directory-prefix")}/${wanted}` : wanted);
    if (!target && session.pathExists(file)) return fail(`can't open '${file}': File exists`);
    if (!session.createFile(file, res.body)) return fail(`can't open '${file}': ${session.problem}`);
    say(`saving to '${file}'\n${wanted.padEnd(20)} 100% |********************************| ${String(res.body.length).padStart(5)}  0:00:00 ETA\n'${file}' saved`);
    return 0;
  }
  return fail("too many redirections");
});

export const busybox: Record<string, Command> = { ...busyboxAccounts, ps, cat, nslookup, ping, vi, wget, busybox: multi };
