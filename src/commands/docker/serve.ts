/** What every server program does: take a port, answer, and stop when told to. */
import { FOREVER, Interrupt, rawText, Running, Sink } from "@/lib/process";
import type { ContainerSession } from "@/lib/ContainerSession";
import type { ShellSession } from "@/lib/ShellSession";
import type { Server } from "@/lib/web";

export const say = (sink: Sink, text: string) => sink.write({ ...rawText(text + "\n", "output"), info: true });

/** How much memory a program takes, in MiB: what `docker stats` shows and --memory limits. */
export const takes = (session: ShellSession & Partial<Pick<ContainerSession, "memoryLimit">>, mebibytes: number) => {
  session.process.memory = Math.round(mebibytes * 1024);
  if (memoryOf(session) > (session.memoryLimit?.() ?? Infinity)) throw new OutOfMemory();
};

/** Memory of everything that runs in a container, in bytes. */
export const memoryOf = (session: ShellSession) => session.machine.list().reduce((n, p) => n + p.memory, 0) * 1024;

/** The kernel ends a program that went over the limit of its container. */
export class OutOfMemory {}

/** Wait for connections on a port, or on several, until the process is stopped. */
export function* serve(session: ShellSession, port: number | number[], server: Server | ((port: number) => Server), stopped?: () => void): Running {
  const { servers } = session.machine;
  const ports = [port].flat();
  for (const p of ports) servers.set(p, { process: session.process, ...(typeof server === "function" ? server(p) : server) });
  try {
    for (;;) yield { wait: FOREVER };
  } catch (e) {
    if (!(e instanceof Interrupt)) throw e;
    stopped?.();
    return 0;
  } finally {
    for (const p of ports) servers.delete(p);
  }
}

const TYPES: Record<string, string> = { html: "text/html", htm: "text/html", css: "text/css", js: "application/javascript", json: "application/json", txt: "text/plain", svg: "image/svg+xml", png: "image/png" };
/** What a web server says a file is, by its name. */
export const typeOf = (name: string) => TYPES[name.split(".").pop()!];

const two = (n: number) => String(n).padStart(2, "0");
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The times programs write in their logs. Containers live in UTC. */
export const stamp = {
  /** 2024/01/10 09:00:00 */
  nginx: (d = new Date()) => `${d.getUTCFullYear()}/${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`,
  /** 10/Jan/2024:09:00:00 +0000 */
  access: (d = new Date()) => `${two(d.getUTCDate())}/${MONTHS[d.getUTCMonth()]}/${d.getUTCFullYear()}:${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} +0000`,
  /** 2024-01-10 09:00:00.000 UTC */
  postgres: (d = new Date()) => d.toISOString().replace("T", " ").replace("Z", " UTC"),
  /** Wed Jan 10 09:00:00.000000 2024. PHP leaves out the fraction. */
  apache: (d = new Date(), fraction = true) => `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${two(d.getUTCDate())} ${d.toISOString().slice(11, 19)}${fraction ? `.${String(d.getUTCMilliseconds()).padStart(3, "0")}000` : ""} ${d.getUTCFullYear()}`,
  /** 10 Jan 2024 09:00:00.000 */
  redis: (d = new Date()) => `${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.toISOString().slice(0, 4)} ${d.toISOString().slice(11, 23)}`,
};
