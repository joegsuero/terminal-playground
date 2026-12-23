/** Commands left running with `&`: their list, and what moves them forward. */
import { Interrupt, Pause, Running, SIGNALS, waitOf } from "./process";
import type { Process } from "./machine";

export interface Job {
  id: number;
  process: Process;
  command: string;
  state: "Running" | "Stopped" | "Done" | "Terminated" | "Killed";
  code: number;
  /** When it wants to go on (a time in ms). */
  due: number;
  /** What it is waiting for. */
  pause?: Pause;
  body: Running;
  /** `disown` left it alone: it is not in the list, or it outlives the pane. */
  free?: "unlisted" | "listed";
  /** Started by a script: the prompt says nothing about it. */
  quiet: boolean;
}

export class Jobs {
  /** The job `fg` brought back: it has the keyboard, and moves by itself. */
  foreground?: Job;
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

  /** Jobs that go on although the shell knows nothing of them. */
  private loose: Job[] = [];

  /** Forget a job without ending it. With `listed` it is still shown, but it outlives the pane. */
  disown(job: Job, listed: boolean): void {
    job.free = listed ? "listed" : "unlisted";
    if (listed) return;
    this.forget(job);
    if (job.state === "Running") this.loose.push(job);
    this.arm();
  }

  /** Running or stopped: it has not ended. */
  alive(): Job[] {
    return this.list.filter((j) => j.state === "Running" || j.state === "Stopped");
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
      this.rest(job, value as Pause);
      // Drawing on the screen from the background stops it, as in a real terminal.
      if ("frame" in job.pause!) job.state = "Stopped";
    }
  }

  /** Remember what a job waits for, and until when. */
  rest(job: Job, pause: Pause): void {
    job.pause = pause;
    job.due = Date.now() + (waitOf(pause) ?? 0);
  }

  /** Ctrl+Z. */
  pause(job: Job): void {
    job.state = "Stopped";
    if (this.foreground === job) this.foreground = undefined;
    // The last one stopped is the current one.
    this.list = [...this.list.filter((j) => j !== job), job];
  }

  /** `bg`, or a CONT signal. What it was waiting for has not changed. */
  resume(job: Job): void {
    job.state = "Running";
    this.arm();
  }

  kill(job: Job, signal: string): boolean {
    if (job.state !== "Running" && job.state !== "Stopped") return false;
    if (signal === "STOP" || signal === "TSTP") {
      job.state = "Stopped";
      return true;
    }
    if (signal === "CONT") {
      if (job.state === "Stopped") this.resume(job);
      return true;
    }
    if (signal === "KILL") job.body.return(137);
    else {
      try {
        // What it left in `trap` runs first, and may make it end in another way, or not at all.
        const { done, value } = job.body.throw(new Interrupt(signal));
        if (done) this.end(job, (value as number) === 128 + SIGNALS[signal] ? "Terminated" : "Done", value as number);
        else {
          this.rest(job, value as Pause);
          this.arm();
        }
        return true;
      } catch (e) {
        if (!(e instanceof Interrupt)) throw e;
      }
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
    const alive = this.alive();
    const gone = this.list.filter((j) => !alive.includes(j));
    this.list = alive;
    return gone.filter((j) => !j.quiet);
  }

  forget(job: Job): void {
    this.list = this.list.filter((j) => j !== job);
  }

  /** Wake up for the next job that is due. Call it whenever the shell goes idle. */
  arm(): void {
    clearTimeout(this.timer);
    this.loose = this.loose.filter((j) => j.state === "Running");
    const running = [...this.running(), ...this.loose].filter((j) => j !== this.foreground);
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
    for (const job of this.alive()) {
      if (!job.free) this.kill(job, "HUP");
      else if (job.state === "Running" && !this.loose.includes(job)) this.loose.push(job);
    }
    this.list = [];
    this.arm();
  }
}
