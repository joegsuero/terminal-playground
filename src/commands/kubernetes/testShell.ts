/** For the tests: a computer with kubectl, and what its commands print. Needs fake timers. */
import { vi } from "vitest";
import { Answer, answerOf } from "@/commands/docker/testShell";
import type { Cluster } from "@/lib/k8s/Cluster";
import { newCluster } from "@/lib/k8s/system";
import { KubernetesSession } from "@/lib/KubernetesSession";
import type { LiveStep } from "@/lib/repl";

export interface Typing {
  /** Seconds to wait for it before Ctrl+C. */
  limit?: number;
  /** What to type each time it asks for a line, or shows a screen. */
  keys?: (string | null | undefined)[];
  /** Something to do in another pane after a second. */
  meanwhile?: () => void;
}

export const clusterShell = (cluster: Cluster = newCluster()) => {
  const s = new KubernetesSession(cluster);
  const pass = (seconds: number) => void vi.advanceTimersByTime(seconds * 1000);
  /** Run a line to its end, with the clock going on while it waits. */
  const run = (line: string, { limit = 60, keys = [], meanwhile }: Typing = {}): Answer => {
    s.size = { columns: 100, rows: 30 };
    const first = s.execute(line);
    const lines = [...first.lines];
    let { code } = first;
    let step = first as unknown as LiveStep;
    let delay = first.stream?.delay ?? null;
    const start = Date.now();
    const typed = [...keys];
    while (first.stream && !step.done) {
      if (Date.now() - start > limit * 1000 || (delay === null && typed.length === 0)) {
        lines.push(...first.stream.interrupt());
        break;
      }
      if (meanwhile && Date.now() - start >= 1000) {
        meanwhile();
        meanwhile = undefined;
      }
      if (step.ask || step.frame) step = first.stream.tick(typed.length ? typed.shift() : null);
      else {
        vi.advanceTimersByTime(Math.min(delay ?? 0, 1000));
        step = first.stream.tick();
      }
      lines.push(...step.lines);
      delay = step.next;
      code = step.code ?? code;
    }
    return answerOf({ lines, code });
  };
  return {
    s,
    cluster,
    run,
    pass,
    write: (path: string, text: string) => s.vfs.writeFile(s.resolvePath(path), text),
  };
};
