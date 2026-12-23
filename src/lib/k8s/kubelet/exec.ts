/** Run a command in a container from beginning to end, for probes and hooks. */
import { cannotStart, openSession } from "@/commands/docker/runtime";
import { OutOfMemory } from "@/commands/docker/serve";
import { Interpreter } from "@/lib/interpreter";
import { Capture, Input, nowhere, Pause, waitOf } from "@/lib/process";
import type { NodeEngine } from "../NodeEngine";

export type ExecResult = { code: number; output: string } | { problem: string } | "timeout";

/** Its waits are not waited for, only added up: longer than `limit` (ms) is too long. */
export const execOnce = (engine: NodeEngine, id: string, argv: string[], limit: number): ExecResult => {
  const c = engine.containers.find((x) => x.id === id);
  const main = engine.processes.get(id);
  if (!c || !main) return { problem: "container not running" };
  const session = openSession(engine, c, argv, main.session.machine);
  const log = new Capture(nowhere);
  try {
    const refused = cannotStart(session, argv);
    if (refused) return { problem: `failed to exec in container: failed to start exec: OCI runtime exec failed: exec failed: unable to start container process: ${refused.reason}: unknown` };
    const io = { in: new Input(""), out: log, err: log };
    const shell = new Interpreter(session, nowhere);
    const body = shell.isolated(() => shell.call(argv, io, { functions: false }), io);
    let spent = 0;
    for (;;) {
      const { done, value } = body.next(null);
      if (done) return { code: value as number, output: log.text };
      spent += waitOf(value as Pause) ?? 0;
      if (spent >= limit) {
        body.return(0);
        return "timeout";
      }
    }
  } catch (e) {
    if (!(e instanceof OutOfMemory)) throw e;
    return { code: 137, output: log.text };
  } finally {
    session.close();
  }
};
