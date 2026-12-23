import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { VirtualFileSystem } from "./vfs";
import { ShellSession } from "./ShellSession";
import { ReadlineShell } from "./ReadlineShell";

const CTRL_C = String.fromCharCode(3);

describe("which lines stream", () => {
  const sh = () => new ShellSession(new VirtualFileSystem());

  it("a lone ping or tail -f at the prompt streams", () => {
    const s = sh();
    s.execute("echo a > log.txt");
    expect(s.execute("ping localhost").stream).toBeDefined();
    expect(s.execute("tail -f log.txt").stream).toBeDefined();
    expect(s.execute("echo hi && ping -c 2 localhost").stream).toBeDefined();
    expect(s.execute("ping -c 2 localhost && echo done").stream).toBeDefined();
  });

  it("pipes, redirects and substitution do not", () => {
    const s = sh();
    s.execute("echo a > log.txt");
    expect(s.execute("ping localhost | head -2").stream).toBeUndefined();
    expect(s.execute("ping -c 2 localhost > out.txt").stream).toBeUndefined();
    expect(s.getFile("out.txt")?.content).toContain("2 packets transmitted");
    expect(s.execute("echo $(ping -c 1 localhost)").stream).toBeUndefined();
    expect(s.execute("tail log.txt").stream).toBeUndefined();
  });

  it("plain tail ignores -f in a pipe instead of reading a file called -f", () => {
    const s = sh();
    s.execute("echo hello > log.txt");
    const res = s.execute("tail -f log.txt | cat");
    expect(res.lines.map((l) => l.content)).toEqual(["hello"]);
  });
});

describe("a pipe that ends in filters", () => {
  const typed = (line: string, ms: number) => {
    vi.useFakeTimers();
    const s = new ShellSession(new VirtualFileSystem());
    const first = s.execute(line);
    const shown = first.lines.map((l) => l.content);
    let step: { next: number | null; done?: boolean } = { next: first.stream?.delay ?? null };
    for (let left = ms; first.stream && !step.done && left > 0; left -= step.next ?? 0) {
      vi.advanceTimersByTime(step.next ?? 0);
      const now = first.stream.tick();
      shown.push(...now.lines.map((l) => l.content));
      step = now;
    }
    if (!step.done) first.stream?.interrupt();
    vi.useRealTimers();
    return { shown, s };
  };

  it("shows each line as it comes", () => {
    expect(typed("while true; do echo a1; echo b2; sleep 1; done | grep a | sed 's/a/x/'", 1500).shown).toEqual(["x1", "x1", "x1"]);
    const { shown, s } = typed("for i in 1 2 3; do echo $i; sleep 1; done | grep -v 2 | tee log; echo ${PIPESTATUS[@]}", 9000);
    expect(shown).toEqual(["1", "3", "0 0 0"]);
    expect(s.getFile("log")?.content).toBe("1\n3\n");
    expect(typed("ping localhost | grep --color seq=2", 2500).shown).toEqual([expect.stringContaining("icmp_seq=2")]);
  });

  it("waits for the end when the reader needs all of it", () => {
    expect(typed("while true; do echo a; sleep 1; done | sort", 2500).shown).toEqual([]);
    expect(typed("for i in 1 2; do echo $i; sleep 1; done | grep -c .", 9000).shown).toEqual(["2"]);
    expect(typed("for i in 1 2; do echo $i; sleep 1; done | awk '{s+=$1} END {print s}'", 9000).shown).toEqual(["3"]);
  });
});

describe("tail -f", () => {
  const two = () => {
    const vfs = new VirtualFileSystem();
    return [new ShellSession(vfs), new ShellSession(vfs)] as const;
  };
  const text = (lines: { content: string }[]) => lines.map((l) => l.content).join("\n");

  it("prints what another pane appends", () => {
    const [a, b] = two();
    a.execute("echo one > log.txt; echo two >> log.txt");
    const res = a.execute("tail -f log.txt");
    expect(text(res.lines)).toBe("one\ntwo");
    expect(res.stream!.tick().lines).toEqual([]);
    b.execute("echo three >> log.txt");
    b.execute("echo four >> log.txt");
    expect(text(res.stream!.tick().lines)).toBe("three\nfour");
    expect(res.stream!.tick().next).toBe(250);
  });

  it("says when the file is truncated, then shows the new content", () => {
    const [a, b] = two();
    a.execute("echo old > log.txt");
    const { stream } = a.execute("tail -f log.txt");
    b.execute("echo new > log.txt");
    const out = stream!.tick().lines;
    expect(out[0]).toMatchObject({ type: "error", content: "tail: log.txt: file truncated" });
    expect(out[1].content).toBe("new");
  });

  it("-F waits for a missing file and follows it when it appears", () => {
    const [a, b] = two();
    const res = a.execute("tail -F later.txt");
    expect(res.lines[0].content).toContain("cannot open 'later.txt'");
    b.execute("echo hi > later.txt");
    expect(text(res.stream!.tick().lines)).toBe("tail: 'later.txt' has appeared;  following new file\nhi");
    b.execute("rm later.txt");
    expect(text(res.stream!.tick().lines)).toContain("has become inaccessible");
  });

  it("-f on files that do not exist gives up", () => {
    const res = new ShellSession(new VirtualFileSystem()).execute("tail -f nope.txt");
    expect(res.stream).toBeUndefined();
    expect(text(res.lines)).toContain("tail: no files remaining");
  });

  it("with two files, labels output by file", () => {
    const [a, b] = two();
    a.execute("echo 1 > a.log");
    a.execute("echo 2 > b.log");
    const res = a.execute("tail -f a.log b.log");
    expect(text(res.lines)).toBe("==> a.log <==\n1\n\n==> b.log <==\n2");
    b.execute("echo 3 >> a.log");
    expect(text(res.stream!.tick().lines)).toBe("\n==> a.log <==\n3");
  });
});

/** A stand-in for xterm: records writes, lets the test type. */
const fakeTerm = () => {
  let listener: (d: string) => void = () => {};
  const term = {
    out: "",
    write(s: string) {
      term.out += s;
    },
    onData(fn: (d: string) => void) {
      listener = fn;
      return { dispose: () => {} };
    },
    focus() {},
    type: (d: string) => listener(d),
  };
  return term;
};

describe("ReadlineShell with a streaming command", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    const term = fakeTerm();
    const commands: string[] = [];
    const shell = new ReadlineShell(term as unknown as Terminal, new ShellSession(new VirtualFileSystem()), {
      onExit: () => {},
      onUpdate: () => {},
      onCommand: (line) => commands.push(line),
    });
    shell.start(false);
    // eslint-disable-next-line no-control-regex
    const screen = () => term.out.replace(/\x1b\[[0-9;]*m/g, "");
    return { term, shell, commands, screen };
  };

  it("prints ping replies over time and returns to the prompt after -c", () => {
    const { term, screen } = setup();
    term.type("ping -c 3 localhost\r");
    expect(screen()).not.toContain("icmp_seq=1");
    vi.advanceTimersByTime(100);
    expect(screen()).toContain("icmp_seq=1");
    expect(screen()).not.toContain("icmp_seq=2");
    vi.advanceTimersByTime(2000);
    expect(screen()).toContain("3 packets transmitted");
    expect(screen().trimEnd().endsWith("$")).toBe(true);
  });

  it("Ctrl+C stops it, prints ^C and the statistics, and gives the prompt back", () => {
    const { term, screen } = setup();
    term.type("ping localhost\r");
    vi.advanceTimersByTime(2500);
    term.type(CTRL_C);
    expect(screen()).toMatch(/\^C\r\n\r?\n?--- localhost ping statistics ---[\s\S]*3 packets transmitted/);
    const after = screen().length;
    vi.advanceTimersByTime(5000);
    expect(screen().length).toBe(after);
  });

  it("ignores typing while the command runs", () => {
    const { term, commands } = setup();
    term.type("ping localhost\r");
    term.type("ls\r");
    vi.advanceTimersByTime(1500);
    expect(commands).toEqual(["ping localhost"]);
    term.type(CTRL_C);
    term.type("pwd\r");
    expect(commands).toEqual(["ping localhost", "pwd"]);
  });

  it("closing the pane stops the timers", () => {
    const { term, shell, screen } = setup();
    term.type("ping localhost\r");
    shell.dispose();
    const before = screen();
    vi.advanceTimersByTime(5000);
    expect(screen()).toBe(before);
  });
});
