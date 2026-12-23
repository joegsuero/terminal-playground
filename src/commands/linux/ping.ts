import { Command, CommandStream, TerminalLine } from "@/types/types";
import type { CommandFs } from "./util";

/**
 * A simulated ping in the iputils format.
 *
 * Typed at the prompt it runs live (`follow`): one reply per interval, until
 * -c replies were sent or the user presses Ctrl+C, then the statistics — the
 * way the real tool behaves (issue #5). In a pipe, a redirect or $(...) it
 * cannot wait for Ctrl+C, so `execute` prints a fixed number of replies.
 */

const line = (type: TerminalLine["type"], content: string): TerminalLine => ({
  id: Date.now().toString() + Math.random().toString(36).slice(2),
  type,
  content,
  timestamp: new Date(),
});

const note = (text: string): TerminalLine => ({ ...line("output", text), segments: [{ text, color: "note" }] });

/** Replies printed by `execute` when no -c is given. */
const DEFAULT_COUNT = 4;
/** `execute` never prints more than this many reply lines. */
const MAX_COUNT = 100;

const KNOWN_HOSTS: Record<string, string> = {
  "google.com": "142.250.184.14",
  "www.google.com": "142.250.184.4",
  "example.com": "93.184.215.14",
  "github.com": "140.82.121.4",
  "cloudflare.com": "104.16.132.229",
};

/** Small deterministic hash so a host always "resolves" and answers the same way. */
const hash = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const isIPv4 = (s: string) =>
  /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(s) &&
  s.split(".").every((n) => Number(n) <= 255);

interface Target {
  host: string;
  /** What the reply lines show after "from". */
  label: string;
  ip: string;
  local: boolean;
}

const resolve = (host: string, session?: CommandFs): Target | null => {
  const near = session?.lookup(host);
  if (near && near.ip !== "127.0.0.1") return { host, label: near.name ? `${near.name} (${near.ip})` : near.ip, ip: near.ip, local: true };
  if (host === "localhost" || host === "ip6-localhost") {
    return { host, label: "localhost (127.0.0.1)", ip: "127.0.0.1", local: true };
  }
  if (near) return { host, label: `${host} (${near.ip})`, ip: near.ip, local: true };
  if (isIPv4(host)) return { host, label: host, ip: host, local: host.startsWith("127.") };
  if (session?.offline) return null;
  const known = KNOWN_HOSTS[host];
  if (known) return { host, label: known, ip: known, local: false };
  // Bare words that are not hostnames fail like a real lookup would.
  if (!host.includes(".")) return null;
  const h = hash(host);
  const ip = `93.${184 + (h % 40)}.${(h >>> 8) % 256}.${1 + ((h >>> 16) % 254)}`;
  return { host, label: ip, ip, local: false };
};

const USAGE = `Usage
  ping [options] <destination>

Options:
  <destination>      dns name or ip address
  -c <count>         stop after <count> replies
  -i <interval>      seconds between sending each packet
  -q                 quiet output
  -W <timeout>       time to wait for response`;

interface Options {
  target: Target;
  /** null: until Ctrl+C. */
  count: number | null;
  /** Seconds between packets. */
  interval: number;
  quiet: boolean;
}

/** Parse the arguments, or return the error lines a real ping prints. */
const parse = (args: string[], session?: CommandFs): Options | TerminalLine[] => {
  let count: number | null = null;
  let interval = 1;
  let quiet = false;
  let host: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-c" || a === "-i" || a === "-W" || a === "-s" || a === "-t") {
      const value = args[++i];
      if (value === undefined) return [line("error", `ping: option requires an argument -- '${a.slice(1)}'`), line("error", USAGE)];
      if (a === "-c") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) return [line("error", `ping: invalid argument: '${value}'`)];
        count = n;
      } else if (a === "-i") {
        const s = Number(value);
        if (!(s >= 0)) return [line("error", `ping: bad timing interval: ${value}`)];
        // Real ping lets only root go below 0.2s; it also keeps the screen readable.
        interval = Math.max(0.2, s);
      }
    } else if (/^-c\d+$/.test(a)) {
      count = Number(a.slice(2));
    } else if (a === "-q") {
      quiet = true;
    } else if (a === "-4" || a === "-n") {
      /* accepted, no effect here */
    } else if (a === "-h" || a === "--help") {
      return [line("output", USAGE)];
    } else if (a.startsWith("-")) {
      return [line("error", `ping: invalid option -- '${a.replace(/^-+/, "")}'`), line("error", USAGE)];
    } else {
      host = a;
    }
  }

  if (!host) return [line("error", "ping: usage error: Destination address required")];
  const target = resolve(host, session);
  if (!target) return [line("error", `ping: ${host}: Name or service not known`)];
  return { target, count, interval, quiet };
};

/** Round-trip time of reply `seq` (1-based), stable per host. */
const rtt = (t: Target, seq: number) => {
  const seed = hash(t.ip);
  const base = t.local ? 0.03 : 8 + (seed % 25);
  const jitter = t.local ? 0.04 : 4;
  return base + ((hash(`${t.ip}#${seq}`) % 1000) / 1000) * jitter;
};

const ttl = (t: Target) => (t.local ? 64 : 52 + (hash(t.ip) % 66));
const fmt = (ms: number) => (ms < 1 ? ms.toFixed(3) : ms.toFixed(1));

const header = (t: Target) => `PING ${t.host} (${t.ip}) 56(84) bytes of data.`;
const reply = (t: Target, seq: number) =>
  `64 bytes from ${t.label}: icmp_seq=${seq} ttl=${ttl(t)} time=${fmt(rtt(t, seq))} ms`;

/** The block ping prints when it stops: after -c replies, or on Ctrl+C. */
const statistics = (o: Options, sent: number): string => {
  const times = Array.from({ length: sent }, (_, i) => rtt(o.target, i + 1));
  const elapsed = Math.max(0, Math.round((sent - 1) * o.interval * 1000)) + (hash(o.target.ip) % 9);
  const out = [
    "",
    `--- ${o.target.host} ping statistics ---`,
    `${sent} packets transmitted, ${sent} received, 0% packet loss, time ${elapsed}ms`,
  ];
  if (sent > 0) {
    const avg = times.reduce((a, b) => a + b, 0) / sent;
    const mdev = Math.sqrt(times.reduce((a, t) => a + (t - avg) ** 2, 0) / sent);
    out.push(
      `rtt min/avg/max/mdev = ${Math.min(...times).toFixed(3)}/${avg.toFixed(3)}/${Math.max(...times).toFixed(3)}/${mdev.toFixed(3)} ms`
    );
  }
  return out.join("\n");
};

export const ping: Command = {
  name: "ping",
  description: "Send ICMP echo requests to a host (simulated)",

  execute: (args, session?: CommandFs) => {
    const o = parse(args, session);
    if (Array.isArray(o)) return o;

    const sent = Math.min(o.count ?? DEFAULT_COUNT, MAX_COUNT);
    const out = [header(o.target)];
    if (!o.quiet) for (let seq = 1; seq <= sent; seq++) out.push(reply(o.target, seq));
    out.push(statistics(o, sent));

    const lines = [line("output", out.join("\n"))];
    if (o.count === null) {
      lines.push(note("(in a pipe or a redirect ping cannot wait for Ctrl+C, so it stopped here — use -c to choose how many)"));
    }
    return lines;
  },

  follow: (args, session?: CommandFs) => {
    const o = parse(args, session);
    if (Array.isArray(o)) return null;

    let sent = 0;
    const stream: CommandStream = {
      // The first reply arrives after one round trip; the rest one interval apart.
      delay: Math.max(20, Math.round(rtt(o.target, 1))),
      tick: () => {
        sent++;
        const lines = o.quiet ? [] : [line("output", reply(o.target, sent))];
        if (o.count !== null && sent >= o.count) {
          return { lines: [...lines, line("output", statistics(o, sent))], next: null };
        }
        return { lines, next: Math.round(o.interval * 1000) };
      },
      interrupt: () => [line("output", statistics(o, sent))],
    };
    return { lines: [line("output", header(o.target))], stream };
  },
};
