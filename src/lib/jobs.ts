/** Commands left running with `&`: their list, and what moves them forward. */
import { Interrupt, Pause, Running } from "./process";
import type { Process } from "./machine";

export interface Job {
  id: number;
  process: Process;
  command: string;
  state: "Running" | "Done" | "Terminated" | "Killed";
  code: number;
  /** When it wants to go on (a time in ms). */
  due: number;
  body: Running;
  /** Started by a script: the prompt says nothing about it. */
  quiet: boolean;
}

const SIGNALS: Record<string, number> = { HUP: 1, INT: 2, QUIT: 3, KILL: 9, TERM: 15 };

export class Jobs {
  private list: Job[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** @param onStep called after a job moved while nothing else was running. */
  constructor(
    private ended: (job: Job) => void,
    private onStep: () => void
  ) {}

  start(process: Process, command: string, body: Running, quiet: boolean): Job {
    const id = Math.max(0, ...this.list.map((j) => j.id)) + 1;
    const job: Job = { id, process, command, body, quiet, state: "Running", code: 0, due: Date.now() };
    process.kill = (signal) => this.kill(job, signal);
    this.list.push(job);
    return job;
  }

  all(): Job[] {
    return this.list;
  }

  running(): Job[] {
    return this.list.filter((j) => j.state === "Running");
  }

  /** %1, %+, %name, or a process id. */
  find(spec: string): Job | undefined {
    if (/^\d+$/.test(spec)) return this.list.find((j) => j.process.pid === Number(spec));
    const name = spec.replace(/^%/, "");
    if (/^\d+$/.test(name)) return this.list.find((j) => j.id === Number(name));
    if (["", "+", "%"].includes(name)) return this.list[this.list.length - 1];
    if (name === "-") return this.list[this.list.length - 2] ?? this.list[this.list.length - 1];
    return this.list.find((j) => j.command.startsWith(name));
  }

  /** Run a job until it waits or ends. */
  step(job: Job): void {
    if (job.state !== "Running") return;
    const { done, value } = job.body.next();
    if (done) this.end(job, "Done", value as number);
    // A job has no keyboard: anything but a wait gets no answer, at once.
    else {
      const pause = value as Pause;
      job.due = Date.now() + ("wait" in pause ? pause.wait : 0);
    }
  }

  kill(job: Job, signal: string): boolean {
    if (job.state !== "Running") return false;
    try {
      job.body.throw(new Interrupt());
    } catch (e) {
      if (!(e instanceof Interrupt)) throw e;
    }
    this.end(job, signal === "KILL" ? "Killed" : "Terminated", 128 + (SIGNALS[signal] ?? 15));
    return true;
  }

  private end(job: Job, state: Job["state"], code: number): void {
    job.state = state;
    job.code = code;
    this.ended(job);
  }

  /** Forget the jobs that ended, and return them: the shell announces them once. */
  finished(): Job[] {
    const gone = this.list.filter((j) => j.state !== "Running");
    this.list = this.running();
    return gone.filter((j) => !j.quiet);
  }

  forget(job: Job): void {
    this.list = this.list.filter((j) => j !== job);
  }

  /** Wake up for the next job that is due. Call it whenever the shell goes idle. */
  arm(): void {
    clearTimeout(this.timer);
    const running = this.running();
    if (running.length === 0) return;
    const next = running.reduce((a, b) => (b.due < a.due ? b : a));
    this.timer = setTimeout(() => {
      this.step(next);
      this.onStep();
      this.arm();
    }, Math.max(0, next.due - Date.now()));
  }

  /** The pane closed. */
  stopAll(): void {
    clearTimeout(this.timer);
    for (const job of this.running()) this.kill(job, "HUP");
    this.list = [];
  }
}
