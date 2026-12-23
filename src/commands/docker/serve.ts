/** What every server program does: take a port, answer, and stop when told to. */
import type { ContainerSession } from "@/lib/ContainerSession";
import { FOREVER, Interrupt, rawText, Running, Sink } from "@/lib/process";
import type { Server } from "@/lib/web";

export const say = (sink: Sink, text: string) => sink.write({ ...rawText(text + "\n", "output"), info: true });

/** Wait for connections until the process is stopped. */
export function* serve(session: ContainerSession, port: number, server: Server, stopped?: () => void): Running {
  const { servers } = session.machine;
  servers.set(port, server);
  try {
    for (;;) yield { wait: FOREVER };
  } catch (e) {
    if (!(e instanceof Interrupt)) throw e;
    stopped?.();
    return 0;
  } finally {
    servers.delete(port);
  }
}

const two = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The times programs write in their logs. Containers live in UTC. */
export const stamp = {
  /** 2024/01/10 09:00:00 */
  nginx: (d = new Date()) => `${d.getUTCFullYear()}/${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`,
  /** 10/Jan/2024:09:00:00 +0000 */
  access: (d = new Date()) => `${two(d.getUTCDate())}/${MONTHS[d.getUTCMonth()]}/${d.getUTCFullYear()}:${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} +0000`,
  /** 2024-01-10 09:00:00.000 UTC */
  postgres: (d = new Date()) => d.toISOString().replace("T", " ").replace("Z", " UTC"),
  /** 10 Jan 2024 09:00:00.000 */
  redis: (d = new Date()) => `${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.toISOString().slice(0, 4)} ${d.toISOString().slice(11, 23)}`,
};
