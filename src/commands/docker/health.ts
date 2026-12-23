/** Health checks: a command that runs in the container from time to time, and what its answers say. */
import type { DockerEngine } from "@/lib/DockerEngine";
import { Interpreter } from "@/lib/interpreter";
import { Capture, Input, Interrupt, nowhere, Running, waitOf } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { DockerContainer, HealthOptions } from "@/types/types";
import { emitContainer } from "./events";
import { detailsOf } from "./files";
import { cannotStart, openSession } from "./runtime";

const DEFAULTS = { interval: 30, timeout: 30, retries: 3, startPeriod: 0, startInterval: 5 };
/** Answers `docker inspect` shows. */
const KEPT = 5;

export type Health = Required<HealthOptions>;

/** The check of a container: what the image says, with what the options of `run` changed. null when it has none. */
export const healthOf = (engine: DockerEngine, c: DockerContainer): Health | null => {
  const given = Object.fromEntries(Object.entries(c.healthcheck ?? {}).filter(([, v]) => v !== undefined));
  const all = { ...DEFAULTS, ...detailsOf(engine, c.imageId, c.image).config.healthcheck, ...given } as HealthOptions;
  return !all.test || all.test.length === 0 || all.test[0] === "NONE" ? null : (all as Health);
};

const argvOf = ([kind, ...words]: string[], shell: string[] = ["/bin/sh", "-c"]) => (kind === "CMD-SHELL" ? [...shell, words.join(" ")] : words);

export class HealthCheck {
  private timer?: ReturnType<typeof setTimeout>;
  private probe?: Running;
  private session?: ShellSession;
  private readonly started = Date.now();

  constructor(
    private readonly engine: DockerEngine,
    private readonly id: string,
    private readonly o: Health
  ) {
    this.save({ status: "starting", failing: 0, log: [] });
    this.arm();
  }

  /** Milliseconds between checks. */
  get interval() {
    return this.o.interval * 1000;
  }

  private get container() {
    return this.engine.containers.find((c) => c.id === this.id);
  }

  private save(health: DockerContainer["health"]) {
    this.engine.update(this.id, { health });
  }

  private get beginning() {
    return Date.now() - this.started < this.o.startPeriod * 1000;
  }

  private arm() {
    clearTimeout(this.timer);
    const wait = this.beginning && this.container?.health?.status === "starting" ? this.o.startInterval : this.o.interval;
    this.due = Date.now() + Math.max(wait, 0.001) * 1000;
    this.timer = setTimeout(() => this.now(), this.due - Date.now());
  }

  /** Whether it is well already. When it is not, this does not count: its turn will come. */
  peek(): void {
    if (this.probe) return;
    this.early = true;
    this.now();
  }
  private early = false;
  /** When its turn is. */
  private due = 0;

  private now(): void {
    if (this.probe) return;
    clearTimeout(this.timer);
    const c = this.container;
    const main = this.engine.processes.get(this.id);
    if (!c || !main) return;
    if (c.paused) return this.arm();
    const start = new Date();
    const argv = argvOf(this.o.test, detailsOf(this.engine, c.imageId, c.image).config.shell);
    const session = (this.session = openSession(this.engine, c, argv, main.session.machine));
    const log = new Capture(nowhere);
    const finish = (code: number, output = log.text) => {
      this.probe = undefined;
      session.close();
      this.answer({ start: start.toISOString(), end: new Date().toISOString(), code, output });
    };
    const problem = cannotStart(session, argv);
    if (problem) return finish(-1, `OCI runtime exec failed: exec failed: unable to start container process: ${problem.reason}: unknown`);
    const io = { in: new Input(""), out: log, err: log };
    const shell = new Interpreter(session, nowhere);
    this.probe = shell.isolated(() => shell.call(argv, io, { functions: false }), io);
    const limit = start.getTime() + this.o.timeout * 1000;
    const step = () => {
      for (;;) {
        const { done, value } = this.probe!.next(null);
        if (done) return finish(value as number);
        const wait = waitOf(value as { wait: number });
        if (wait === undefined) continue;
        const left = limit - Date.now();
        this.timer = setTimeout(wait < left ? step : () => {
          this.cancel();
          finish(-1, `Health check exceeded timeout (${this.o.timeout}s)`);
        }, Math.max(0, Math.min(wait, left)));
        return;
      }
    };
    step();
  }

  private answer(entry: { start: string; end: string; code: number; output: string }) {
    const before = this.container?.health;
    if (!before) return;
    const early = this.early;
    this.early = false;
    if (early && entry.code !== 0) {
      this.timer = setTimeout(() => this.now(), Math.max(0, this.due - Date.now()));
      return;
    }
    const log = [...before.log, entry].slice(-KEPT);
    let { status, failing } = before;
    if (entry.code === 0) [status, failing] = ["healthy", 0];
    // While it starts, failing is no news.
    else if (!(status === "starting" && this.beginning) && ++failing >= this.o.retries) status = "unhealthy";
    this.save({ status, failing, log });
    if (status !== before.status) emitContainer(this.engine, this.container!, `health_status: ${status}`);
    this.arm();
  }

  private cancel() {
    try {
      this.probe?.throw(new Interrupt());
    } catch (e) {
      if (!(e instanceof Interrupt)) throw e;
    }
    if (this.probe) this.session?.close();
    this.probe = undefined;
  }

  /** The page is closing, or the container ended. */
  stop(): void {
    clearTimeout(this.timer);
    this.cancel();
  }
  resume(): void {
    this.arm();
  }
}

/** Begin the checks of a container that just started. */
export const startChecks = (engine: DockerEngine, c: DockerContainer): void => {
  stopChecks(engine, c.id);
  const health = healthOf(engine, c);
  if (health) engine.checks.set(c.id, new HealthCheck(engine, c.id, health));
  else if (c.health) engine.update(c.id, { health: undefined });
};

export const stopChecks = (engine: DockerEngine, id: string): void => {
  engine.checks.get(id)?.stop();
  engine.checks.delete(id);
};

/** The part of `docker inspect` about it, with times in nanoseconds. */
export const healthJson = (o: HealthOptions) => ({
  Test: o.test,
  ...(o.interval !== undefined && { Interval: o.interval * 1e9 }),
  ...(o.timeout !== undefined && { Timeout: o.timeout * 1e9 }),
  ...(o.startPeriod !== undefined && { StartPeriod: o.startPeriod * 1e9 }),
  ...(o.startInterval !== undefined && { StartInterval: o.startInterval * 1e9 }),
  ...(o.retries !== undefined && { Retries: o.retries }),
});
