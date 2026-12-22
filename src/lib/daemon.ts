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
    this.follow(() => this.body.next(null));
  }

  private follow(go: () => IteratorResult<Pause, number>): void {
    clearTimeout(this.timer);
    for (let next = go(); ; next = this.body.next(null)) {
      if (next.done) return this.finish({ code: next.value as number });
      // Nobody is there to answer a question, or to look at a screen.
      const wait = waitOf(next.value as Pause);
      if (wait === undefined) continue;
      if (wait < FOREVER) this.timer = setTimeout(() => this.step(), wait);
      return;
    }
  }

  signal(signal: string): void {
    if (this.ending || ["CONT", "STOP", "TSTP", "CHLD", "WINCH"].includes(signal) || this.session.ignores(signal)) return;
    if (signal === "KILL") {
      this.body.return(0);
      return this.finish({ code: 128 + SIGNALS.KILL, signal });
    }
    try {
      // It may have something to do before it goes, and then end as it likes.
      this.follow(() => this.body.throw(new Interrupt(signal)));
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
