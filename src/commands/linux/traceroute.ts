import type { ProcessIO, Running } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { resolve } from "./net";
import { err, lines, note, parseFlags } from "./util";

/** Three times of one step, in milliseconds: each a little different. */
const times = (around: number) => Array.from({ length: 3 }, () => `${(around * (0.9 + Math.random() / 4)).toFixed(3)} ms`).join("  ");

export const traceroute: Command = {
  name: "traceroute",
  description: "Show the way to another computer, step by step",
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number> {
    const f = parseFlags(args, { bool: "46nIT", value: "mqwpf" });
    const [name] = f.operands;
    if (f.unknown || name === undefined) {
      io.write([err(f.unknown ? `Bad option \`-${f.unknown}' (argc 1)` : "Usage:\n  traceroute [ -46nIT ] [ -m max_ttl ] [ -q nqueries ] [ -w wait ] host")]);
      return 2;
    }
    const address = resolve(session, name);
    if (!address) {
      io.write([err(`${name}: Name or service not known\nCannot handle "host" cmdline arg \`${name}' on position 1 (argc 1)`)]);
      return 2;
    }
    const near = address.startsWith("127.") || session.lookup(name) !== null;
    // The way out is always the same: the router, the provider, and then the other side.
    const steps: [name: string, address: string, around: number][] = near
      ? [[name, address, 0.04]]
      : [["_gateway", "192.0.2.1", 0.6], ["198.51.100.1", "198.51.100.1", 4.2], ["core1.isp.example", "198.51.100.34", 9.8], [name, address, 12.4]];
    const most = Number(f.get("m") ?? 30);
    io.write(lines([`traceroute to ${name} (${address}), ${most} hops max, 60 byte packets`]));
    for (const [i, [host, ip, around]] of steps.slice(0, most).entries()) {
      if (io.interpreter.isLive(io)) yield { wait: 40 + around * 10 };
      io.write(lines([`${String(i + 1).padStart(2)}  ${f.has("n") ? ip : `${host} (${ip})`}  ${times(around)}`]));
    }
    if (!near && io.interpreter.isLive(io)) io.write([note("The steps are invented: nothing leaves the browser.")]);
    return 0;
  },
};
