import { Command, TerminalLine } from "@/types/types";

/**
 * A simulated ping in the iputils format. The engine runs commands to
 * completion, so it cannot stream replies until Ctrl+C like the real tool:
 * without -c it prints a handful of replies and says so (issue #5).
 */

const line = (type: TerminalLine["type"], content: string): TerminalLine => ({
  id: Date.now().toString() + Math.random().toString(36).slice(2),
  type,
  content,
  timestamp: new Date(),
});

/** Replies printed when no -c is given. */
const DEFAULT_COUNT = 4;
/** Never print more than this many reply lines. */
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
  /** What the reply lines show after "from". */
  label: string;
  ip: string;
  local: boolean;
}

const resolve = (host: string): Target | null => {
  if (host === "localhost" || host === "ip6-localhost") {
    return { label: "localhost (127.0.0.1)", ip: "127.0.0.1", local: true };
  }
  if (isIPv4(host)) return { label: host, ip: host, local: host.startsWith("127.") };
  const known = KNOWN_HOSTS[host];
  if (known) return { label: known, ip: known, local: false };
  // Bare words that are not hostnames fail like a real lookup would.
  if (!host.includes(".")) return null;
  const h = hash(host);
  const ip = `93.${184 + (h % 40)}.${(h >>> 8) % 256}.${1 + ((h >>> 16) % 254)}`;
  return { label: ip, ip, local: false };
};

const USAGE = `Usage
  ping [options] <destination>

Options:
  <destination>      dns name or ip address
  -c <count>         stop after <count> replies
  -i <interval>      seconds between sending each packet
  -q                 quiet output
  -W <timeout>       time to wait for response`;

export const ping: Command = {
  name: "ping",
  description: "Send ICMP echo requests to a host (simulated)",
  execute: (args) => {
    let count: number | null = null;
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

    const target = resolve(host);
    if (!target) return [line("error", `ping: ${host}: Name or service not known`)];

    const sent = Math.min(count ?? DEFAULT_COUNT, MAX_COUNT);
    const seed = hash(target.ip);
    const ttl = target.local ? 64 : 52 + (seed % 66);
    const base = target.local ? 0.03 : 8 + (seed % 25);
    const jitter = target.local ? 0.04 : 4;

    const times = Array.from({ length: sent }, (_, i) => {
      const r = (hash(`${target.ip}#${i}`) % 1000) / 1000;
      return base + r * jitter;
    });
    const fmt = (t: number) => (t < 1 ? t.toFixed(3) : t.toFixed(1));

    const out: string[] = [`PING ${host} (${target.ip}) 56(84) bytes of data.`];
    if (!quiet) {
      times.forEach((t, i) => {
        out.push(`64 bytes from ${target.label}: icmp_seq=${i + 1} ttl=${ttl} time=${fmt(t)} ms`);
      });
    }

    const min = Math.min(...times);
    const max = Math.max(...times);
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const mdev = Math.sqrt(times.reduce((a, t) => a + (t - avg) ** 2, 0) / times.length);
    out.push(
      "",
      `--- ${host} ping statistics ---`,
      `${sent} packets transmitted, ${sent} received, 0% packet loss, time ${(sent - 1) * 1000 + (seed % 9)}ms`,
      `rtt min/avg/max/mdev = ${min.toFixed(3)}/${avg.toFixed(3)}/${max.toFixed(3)}/${mdev.toFixed(3)} ms`
    );

    const lines = [line("output", out.join("\n"))];
    if (count === null) {
      const note = "(simulated: a real ping keeps going until you press Ctrl+C — use -c to choose how many)";
      lines.push({ ...line("output", note), segments: [{ text: note, color: "note" }] });
    }
    return lines;
  },
};
