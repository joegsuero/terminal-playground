/** Who came in and when: what `who`, `w` and `last` read. */
import type { VirtualFileSystem } from "./vfs";

export interface Login {
  user: string;
  /** "pts/0", or "system boot". */
  tty: string;
  from: string;
  at: number;
  until?: number;
  /** The computer went off with it open. */
  crashed?: boolean;
}

/** The computer people connect from, on the network of this one. */
export const CLIENT = "192.168.1.20";
const WTMP = "/var/log/wtmp";
const MAX_LOGINS = 100;
const REBOOT = "reboot";

export class Logins {
  /** When each open terminal was last used. */
  readonly used = new Map<string, number>();
  private readonly here: Login[] = [];

  /** @param booted when the computer started. What was still open before that ended then. */
  constructor(
    private readonly vfs: VirtualFileSystem,
    booted: number
  ) {
    if (!vfs.stat(WTMP)) return;
    this.save([...this.all().map((l) => (l.until ? l : { ...l, until: booted, crashed: true })), { user: REBOOT, tty: "system boot", from: "5.15.0-generic", at: booted }]);
  }

  /** Everyone there has been, the oldest first. */
  all(): Login[] {
    return (this.vfs.stat(WTMP)?.content ?? "").split("\n").flatMap((line) => {
      const [user, tty, from, at, until, crashed] = line.split("\0");
      return at ? [{ user, tty, from, at: Number(at), ...(until && { until: Number(until) }), ...(crashed && { crashed: true }) }] : [];
    });
  }

  private save(list: Login[]): void {
    this.vfs.writeFile(WTMP, list.slice(-MAX_LOGINS).map((l) => [l.user, l.tty, l.from, l.at, l.until ?? "", l.crashed ? 1 : ""].join("\0") + "\n").join(""));
  }

  open(user: string, tty: string): void {
    const login = { user, tty, from: CLIENT, at: Date.now() };
    this.here.push(login);
    this.used.set(tty, login.at);
    if (this.vfs.stat(WTMP)) this.save([...this.all(), login]);
  }

  close(tty: string): void {
    const at = this.here.findIndex((l) => l.tty === tty);
    if (at === -1) return;
    const [gone] = this.here.splice(at, 1);
    this.used.delete(tty);
    if (this.vfs.stat(WTMP)) this.save(this.all().map((l) => (l.tty === tty && l.at === gone.at ? { ...l, until: Date.now() } : l)));
  }

  /** The terminals that are open now. */
  now(): Login[] {
    return this.here;
  }
}
