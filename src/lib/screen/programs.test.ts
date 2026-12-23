import { beforeEach, describe, expect, it } from "vitest";
import type { LiveStep } from "../repl";
import { DockerEngine } from "../DockerEngine";
import { DockerSession } from "../DockerSession";
import { ShellSession } from "../ShellSession";
import { VirtualFileSystem } from "../vfs";

let sh: ShellSession;
// eslint-disable-next-line no-control-regex
const plain = (step: Pick<LiveStep, "frame">) => (step.frame?.lines ?? []).map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").trimEnd());
const text = (lines: { content: string }[]) => lines.map((l) => l.content).join("\n");

const start = (line: string, session: ShellSession = sh) => {
  const first = session.execute(line);
  const run = first.stream!;
  return {
    first,
    run,
    keys: (...keys: (string | undefined)[]) => keys.reduce<LiveStep>((_, k) => run.tick(k), first as unknown as LiveStep),
  };
};

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
  sh.size.rows = 10;
  sh.size.columns = 60;
  sh.execute("seq 1 50 > numbers");
});

describe("less", () => {
  it("moves by pages and lines, and q leaves nothing behind", () => {
    const { first, keys } = start("less numbers");
    expect(plain(first as LiveStep).slice(0, 2)).toEqual(["1", "2"]);
    expect(plain(first as LiveStep)[9]).toBe("numbers");
    expect(plain(keys(" "))[0]).toBe("10");
    expect(plain(keys("j"))[0]).toBe("11");
    expect(plain(keys("b", "k"))[0]).toBe("1");
    expect(plain(keys("G")).slice(8)).toEqual(["50", "(END)"]);
    expect(plain(keys("2", "0", "g"))[0]).toBe("20");
    expect(keys("q")).toMatchObject({ done: true, lines: [], code: 0 });
  });

  it("searches, both ways, and says when there is nothing", () => {
    const { keys } = start("less numbers");
    expect(plain(keys("/", "3", "3", "\r"))[0]).toBe("33");
    expect(plain(keys("/", "4", "$", "\r"))[0]).toBe("34");
    expect(plain(keys("n"))[0]).toBe("42");
    expect(plain(keys("N"))[0]).toBe("34");
    expect(plain(keys("/", "x", "\r"))[9]).toBe("Pattern not found");
    expect(plain(keys("&", "5", "\r"))).toEqual(["5", "15", "25", "35", "45", "50", "~", "~", "~", "(END)"]);
  });

  it("reads a pipe, and in a pipe it is cat", () => {
    expect(plain(start("seq 5 60 | less").first as LiveStep)[0]).toBe("5");
    expect(text(sh.execute("less numbers | tail -1").lines)).toBe("50");
  });
});

describe("man", () => {
  it("opens the pager for a page that does not fit, and prints the others", () => {
    const { first, keys } = start("man sort");
    expect(plain(first as LiveStep)[9]).toContain("Manual page sort(1) line 1 (press h for help or q to quit)");
    expect(keys("q").done).toBe(true);
    sh.size.rows = 100;
    expect(text(sh.execute("man sort").lines)).toContain("EXAMPLES");
  });
});

describe("top", () => {
  it("refreshes, sorts and leaves with q", () => {
    sh.size.columns = 100;
    const { first, keys } = start("top");
    expect(plain(first as LiveStep)[6]).toContain("%CPU  %MEM");
    expect(first.stream!.delay).toBeGreaterThan(0);
    expect(plain(keys("M"))[7]).toContain("systemd-journal");
    expect(keys("q").done).toBe(true);
  });

  it("prints once for a pipe", () => {
    expect(text(sh.execute("top -b -n 1 | grep -c init").lines)).toBe("1");
  });
});

describe("watch", () => {
  it("runs the command again each time", () => {
    const { first, keys } = start("watch -n 1 'wc -l numbers'");
    expect(plain(first as LiveStep)[0]).toMatch(/^Every 1.0s: wc -l numbers/);
    expect(plain(first as LiveStep)[2]).toBe("50 numbers");
    expect(keys("q").done).toBe(true);
  });
});

describe("the options of vim", () => {
  it("-R does not write, and windows side by side are not simulated", () => {
    sh.execute("echo a > one; echo b > two");
    expect(text(sh.execute("vim -d one two").lines)).toContain("(vim -d shows several files side by side, which is not simulated here");
    const { keys } = start("vim -R one");
    expect(plain(keys("x", ":", "w", "\r")).join("\n")).toContain("E45: 'readonly' option is set (add ! to override)");
  });
});

describe("Ctrl+Z", () => {
  it("leaves vim as a stopped job, and fg brings it back as it was", () => {
    const { keys, run } = start("vim notes");
    keys("i", "h", "i");
    expect(text(run.suspend!())).toBe("\n[1]+  Stopped                 vim notes");
    expect(text(sh.execute("jobs").lines)).toBe("[1]+  Stopped                 vim notes");
    const again = start("fg");
    expect(plain(again.first as LiveStep)[0]).toBe("hi");
    again.keys("\x1b", ":", "w", "q", "\r");
    expect(text(sh.execute("cat notes; jobs").lines)).toBe("hi");
  });

  it("can be used again on the same job, and bg lets a command go on", () => {
    const { run } = start("sleep 100");
    run.suspend!();
    const again = start("fg %1");
    expect(text(again.run.suspend!())).toContain("[1]+  Stopped                 sleep 100");
    expect(text(sh.execute("bg").lines)).toBe("[1]+ sleep 100 &");
    expect(text(sh.execute("jobs").lines)).toContain("Running");
    sh.execute("kill %1");
  });

  it("a stopped job can be killed", () => {
    start("vim notes").run.suspend!();
    expect(text(sh.execute("kill %1; jobs").lines)).toContain("Terminated");
    expect(sh.jobs.all()).toEqual([]);
  });

  it("a program that needs the screen stops in the background", () => {
    sh.execute("top &");
    expect(text(sh.execute("jobs").lines)).toContain("Stopped");
  });
});

describe("the running command", () => {
  it("is in the list of processes of another pane, which can end it", () => {
    const other = new ShellSession(sh.vfs);
    const { run } = start("sleep 100");
    expect(text(other.execute("pgrep -a sleep").lines)).toMatch(/^\d+ sleep 100$/);
    other.execute("pkill sleep");
    const last = run.tick();
    expect(last).toMatchObject({ done: true, code: 143 });
    expect(text(last.lines)).toBe("Terminated");
  });
});

describe("in a container", () => {
  it("an editor of the image works with docker exec, and in its shell", () => {
    const docker = new DockerSession(new DockerEngine());
    docker.size.rows = 10;
    docker.size.columns = 60;
    docker.execute("docker pull alpine");
    docker.execute("docker run -dit --name box alpine");
    const { keys } = start("docker exec -it box vi /root/a", docker);
    keys("i", "y", "o", "\x1b", ":", "x", "\r");
    expect(text(docker.execute("docker exec box cat /root/a").lines)).toBe("yo");
    docker.execute("docker exec -it box sh");
    const inside = start("less /etc/passwd", docker);
    expect(plain(inside.first as LiveStep)[0]).toContain("root:x:0:0");
    inside.keys("q");
    docker.execute("exit");
  });

  it("top as the main process does not need anyone watching", () => {
    const docker = new DockerSession(new DockerEngine());
    docker.execute("docker pull alpine");
    docker.execute("docker run -dit --name box alpine top");
    expect(text(docker.execute("docker ps --format '{{.Status}}'").lines)).toMatch(/^Up/);
    docker.close();
  });
});
