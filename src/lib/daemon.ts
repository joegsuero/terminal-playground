/** A program that runs by itself, away from any terminal: what services and cron start. */
import { FOREVER, Interrupt, Pause, Running, SIGNALS, waitOf } from "./process";
import type { ShellSession } from "./ShellSession";

/** How it ended: by itself, or because of a signal. */
export interface Ending {
  code: number;
  signal?: string;
}

export class Daemon {
  ending?: Ending;
  private due = 0;
  private timer?: ReturnType<typeof setTimeout>;

  /** @param ended called once, when it is over. */
  constructor(
    readonly session: ShellSession,
    private readonly body: Running,
    private readonly ended: (ending: Ending) => void
  ) {
    session.process.kill = (signal) => {
      this.signal(signal);
      return true;
    };
  }

  /** Run it until it has to wait, or ends. */
  step(): void {
    clearTimeout(this.timer);
    while (!this.ending) {
      const { done, value } = this.body.next(null);
      if (done) return this.finish({ code: value as number });
      // Nobody is there to answer a question, or to look at a screen.
      const wait = waitOf(value as Pause);
      if (wait === undefined) continue;
      if (wait >= FOREVER) return;
      this.due = Date.now() + wait;
      break;
    }
    if (!this.ending) this.timer = setTimeout(() => this.step(), Math.max(0, this.due - Date.now()));
  }

  signal(signal: string): void {
    if (this.ending || ["CONT", "STOP", "TSTP", "CHLD", "WINCH"].includes(signal)) return;
    if (signal === "KILL") {
      this.body.return(0);
      return this.finish({ code: 128 + SIGNALS.KILL, signal });
    }
    try {
      // It may have something to do before it goes, and then end as it likes.
      const { done, value } = this.body.throw(new Interrupt(signal));
      if (done) this.finish({ code: value as number });
      else this.step();
    } catch (e) {
      if (!(e instanceof Interrupt)) throw e;
      this.finish({ code: 128 + (SIGNALS[signal] ?? 15), signal });
    }
  }

  private finish(ending: Ending): void {
    clearTimeout(this.timer);
    this.ending = ending;
    this.session.close();
    this.ended(ending);
  }
}
