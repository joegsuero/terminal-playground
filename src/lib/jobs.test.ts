import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecResult } from "./repl";
import { ShellSession } from "./ShellSession";
import { VirtualFileSystem } from "./vfs";

let sh: ShellSession;
let later: string[];
const show = (lines: ExecResult["lines"]) => lines.map((l) => l.content);
const run = (cmd: string) => show(sh.execute(cmd).lines);

beforeEach(() => {
  vi.useFakeTimers();
  sh = new ShellSession(new VirtualFileSystem());
  later = [];
  sh.onOutput = (lines) => later.push(...show(lines));
});
afterEach(() => vi.useRealTimers());

describe("background jobs", () => {
  it("& gives the prompt back and prints when it is done", () => {
    const [line] = run("sleep 5 && echo ready &");
    expect(line).toMatch(/^\[1\] \d+$/);
    expect(run("jobs")).toEqual(["[1]+  Running                 sleep 5 && echo ready &"]);
    vi.advanceTimersByTime(5000);
    expect(later).toEqual(["ready"]);
    expect(run("")).toEqual(["[1]+  Done                    sleep 5 && echo ready"]);
    expect(run("jobs")).toEqual([]);
  });

  it("does not change the shell that started it", () => {
    run("cd /tmp &");
    run("");
    expect(run("pwd")).toEqual(["/home/user"]);
  });

  it("can be ended by number, by process and by name", () => {
    run("sleep 100 &");
    expect(run("kill %1")).toEqual(["[1]+  Terminated              sleep 100"]);
    run("sleep 100 &");
    expect(run("kill -9 $!")).toEqual(["[1]+  Killed                  sleep 100"]);
    run("sleep 100 &");
    run("pkill sleep");
    expect(run("jobs; pgrep sleep; echo $?")).toEqual(["1"]);
    expect(run("kill %1")).toEqual(["bash: kill: %1: no such job"]);
  });

  it("shows in ps until it ends", () => {
    run("sleep 30 &");
    expect(run("ps").join("\n")).toMatch(/bash\n[^]*sleep/);
    expect(run("ps aux | grep -c '[s]leep 30'")).toEqual(["1"]);
    vi.advanceTimersByTime(30_000);
    expect(run("ps").join("\n")).not.toMatch(/00:00:00 sleep/);
  });

  it("Ctrl+Z, then fg or bg: it still waits what it had left", () => {
    sh.execute("sleep 10").stream!.suspend!();
    vi.advanceTimersByTime(3000);
    const front = sh.execute("fg");
    expect(front.stream?.delay).toBe(7000);
    vi.advanceTimersByTime(2000);
    expect(show(front.stream!.suspend!())).toContain("[1]+  Stopped                 sleep 10");
    run("bg");
    vi.advanceTimersByTime(4000);
    expect(run("jobs")).toEqual(["[1]+  Running                 sleep 10 &"]);
    vi.advanceTimersByTime(1000);
    expect(run("")).toEqual(["[1]+  Done                    sleep 10"]);
  });

  it("wait and fg wait for it", () => {
    run("(sleep 2; exit 3) &");
    const waiting = sh.execute("wait $!; echo $?");
    expect(waiting.stream?.delay).toBe(2000);
    vi.advanceTimersByTime(2000);
    expect(show(waiting.stream!.tick().lines)[0]).toBe("3");

    run("sleep 9 &");
    const front = sh.execute("fg");
    expect(show(front.lines)).toEqual(["sleep 9"]);
    front.stream!.interrupt();
    expect(run("jobs")).toEqual([]);
  });

  it("stop when the pane closes", () => {
    run("while true; do echo tick; sleep 1; done &");
    vi.advanceTimersByTime(2000);
    expect(later).toEqual(["tick", "tick"]);
    sh.close();
    vi.advanceTimersByTime(5000);
    expect(later).toHaveLength(2);
  });
});

describe("processes", () => {
  it("others' need root to be ended", () => {
    expect(run("kill 688")).toEqual(["bash: kill: (688) - Operation not permitted"]);
    run("sudo kill 688");
    expect(run("ps -p 688; echo $?").pop()).toBe("1");
    expect(run("kill 99999")).toEqual(["bash: kill: (99999) - No such process"]);
  });

  it("panes see each other's", () => {
    const other = new ShellSession(sh.vfs);
    other.execute("sleep 50 &");
    expect(run("pgrep sleep")).toHaveLength(1);
    run("pkill sleep");
    expect(show(other.execute("").lines)[0]).toContain("Terminated");
  });
});
