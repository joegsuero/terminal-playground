/** The ports of this computer with a program behind them, and whose they are. */
import type { ShellSession } from "@/lib/ShellSession";
import { shortName } from "@/lib/liveFiles";

export interface Listening {
  protocol: "tcp" | "udp";
  port: number;
  /** Only this computer can reach it. */
  local: boolean;
  program: string;
  pid?: number;
  user?: string;
}

/** Services with a port of their own, by the name of their program. */
const SERVICES: Record<string, Pick<Listening, "protocol" | "port">> = { sshd: { protocol: "tcp", port: 22 } };

export const listening = (session: ShellSession): Listening[] => {
  const processes = session.machine.list();
  const open: Listening[] = session.openPorts().map(({ port, local, name }) => {
    const program = shortName(name);
    const owner = processes.find((p) => p.command === name) ?? processes.find((p) => shortName(p.command) === program);
    return { protocol: "tcp", port, local: Boolean(local), program, pid: owner?.pid, user: owner?.user };
  });
  for (const p of processes) {
    const name = shortName(p.command);
    const service = p.tty === "?" && Object.hasOwn(SERVICES, name) ? SERVICES[name] : undefined;
    if (service && !open.some((s) => s.port === service.port)) open.push({ ...service, local: false, program: name, pid: p.pid, user: p.user });
  }
  return open.sort((a, b) => a.port - b.port);
};

const NAMES: Record<number, string> = { 22: "ssh", 25: "smtp", 53: "domain", 80: "http", 110: "pop3", 143: "imap2", 443: "https", 3306: "mysql", 5432: "postgresql", 6379: "redis", 8080: "http-alt", 27017: "mongodb" };
/** What /etc/services calls a port. */
export const serviceName = (port: number): string | undefined => NAMES[port];
