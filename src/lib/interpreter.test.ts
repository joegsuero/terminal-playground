import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import golden from "./__fixtures__/bash-cases.json";
import type { ExecResult, LiveStep } from "./repl";
import { ShellSession } from "./ShellSession";
import { createInitialData, HOME, VirtualFileSystem } from "./vfs";

let sh: ShellSession;
beforeEach(() => {
  vi.useFakeTimers();
  sh = new ShellSession(new VirtualFileSystem());
});
afterEach(() => vi.useRealTimers());

const textOf = (lines: ExecResult["lines"], type?: "output" | "error") =>
  lines.filter((l) => !type || l.type === type).map((l) => l.content + (l.partial ? "" : "\n")).join("");

/** Run a line to its end, whatever it waits for. */
const finish = (line: string, answers: (string | null)[] = []) => {
  const first = sh.execute(line);
  const lines = [...first.lines];
  let { code } = first;
  let step: Partial<LiveStep> = first;
  for (let i = 0; first.stream && !step.done && i < 1000; i++) {
    vi.advanceTimersByTime(step.next ?? 0);
    step = first.stream.tick(step.ask ? answers.shift() ?? null : undefined);
    lines.push(...step.lines!);
    code = step.code;
  }
  return { output: textOf(lines, "output"), errors: textOf(lines, "error"), code };
};
const run = (line: string) => finish(line).output;

/**
 * Output and status of these scripts were recorded from bash 5.2 with the GNU
 * tools, so the sandbox is held to what a real terminal does.
 */
describe("the same as a real bash", () => {
  it.each(golden.cases.map((c) => [c.script, c] as const))("%s", (_, c) => {
    sh.vfs.mkdir(`${HOME}/w/dir/sub`, true);
    for (const [name, content] of Object.entries(golden.files)) sh.vfs.writeFile(`${HOME}/w/${name}`, content);
    sh.vfs.writeFile(`${HOME}/w/case.sh`, c.script + "\n");
    sh.execute("cd w");
    const result = finish("bash case.sh < /dev/null");
    expect({ output: result.output, status: result.code }).toEqual({ output: c.output, status: c.status });
  });
});

describe("at the prompt", () => {
  it("asks for the rest of an unfinished command", () => {
    expect(sh.execute("for i in 1 2; do")).toMatchObject({ lines: [], more: true });
    expect(sh.prompt()).toBe("> ");
    expect(sh.execute("echo n$i").more).toBe(true);
    expect(textOf(sh.execute("done").lines)).toBe("n1\nn2\n");
    expect(sh.commandHistory).toEqual(["for i in 1 2; do\necho n$i\ndone"]);
  });

  it("an open quote and a here-document go on too", () => {
    sh.execute("echo 'a");
    expect(textOf(sh.execute("b'").lines)).toBe("a\nb\n");
    sh.execute("cat << END");
    sh.execute("home: $HOME");
    expect(textOf(sh.execute("END").lines)).toBe(`home: ${HOME}\n`);
  });

  it("Ctrl+C forgets what was typed so far", () => {
    sh.execute("echo 'a");
    sh.cancel();
    expect(run("echo $?")).toBe("130\n");
  });

  it("read waits for a line, and Ctrl+D ends it", () => {
    const first = sh.execute('read -p "Name: " n; echo "hi $n"');
    expect(first.ask).toEqual({ prompt: "Name: ", secret: false });
    expect(textOf(first.stream!.tick("Ana").lines)).toBe("hi Ana\n");
    expect(finish("read x", [null]).code).toBe(1);
  });

  it("cat > file takes lines until Ctrl+D", () => {
    finish("cat > typed.txt", ["one", "two", null]);
    expect(sh.getFile("typed.txt")?.content).toBe("one\ntwo\n");
  });

  it("sleep waits, and Ctrl+C drops the rest of the line", () => {
    const first = sh.execute("sleep 2; echo never");
    expect(first.stream?.delay).toBe(2000);
    expect(first.stream!.interrupt()).toEqual([]);
    expect(run("echo $?")).toBe("130\n");
  });

  it("an editor in the middle of a line hands over and comes back", () => {
    const first = sh.execute("vim new.txt && cat new.txt");
    expect(first.frame?.lines[23]).toContain('"new.txt" [New]');
    let step = first.stream!.tick("i");
    for (const key of ["h", "e", "l", "l", "o", "\x1b", ":", "x", "\r"]) step = first.stream!.tick(key);
    expect(textOf(step.lines)).toBe("hello\n");
    expect(step.done).toBe(true);
  });

  it("stops a loop that never pauses instead of freezing the page", () => {
    const { errors, code } = finish("while true; do x=1; done");
    expect(errors).toContain("ran for too long");
    expect(code).toBe(130);
  });

  it("an endless loop that sleeps runs until Ctrl+C", () => {
    const { stream } = sh.execute("while true; do echo tick; sleep 1; done");
    expect(textOf(stream!.tick().lines)).toBe("tick\n");
    stream!.interrupt();
    expect(run("echo ok")).toBe("ok\n");
  });

  it("text without a line break stays open for what follows", () => {
    expect(sh.execute("echo -n hi").lines[0]).toMatchObject({ content: "hi", partial: true });
  });

  it("history expansion: a missing event is an error, quotes protect it", () => {
    run("echo first");
    expect(sh.execute("!!").echo).toBe("echo first");
    expect(finish("!nope").errors).toBe("bash: !nope: event not found\n");
    expect(run("echo 'wow!!'")).toBe("wow!!\n");
  });
});

describe("scripts", () => {
  it("run by path need the x bit, and get arguments", () => {
    run("printf '#!/bin/bash\\necho \"$0 $1 $#\"\\n' > s.sh");
    expect(finish("./s.sh")).toMatchObject({ errors: "bash: ./s.sh: Permission denied\n", code: 126 });
    run("chmod +x s.sh");
    expect(run("./s.sh one 'two three'")).toBe("./s.sh one 2\n");
  });

  it("are found through $PATH", () => {
    run("mkdir bin; echo 'echo mine' > bin/hey; chmod +x bin/hey; export PATH=$PATH:$HOME/bin");
    expect(run("hey")).toBe("mine\n");
    expect(run("type hey")).toBe(`hey is ${HOME}/bin/hey\n`);
  });

  it("see exported variables only, and change nothing outside", () => {
    run("A=1; export B=2; echo 'echo [$A][$B]; cd /; B=9' > s.sh");
    expect(run("bash s.sh; echo $B; pwd")).toBe(`[][2]\n2\n${HOME}\n`);
  });

  it("source runs them in this shell", () => {
    run("echo 'greet() { echo hello $1; }; X=5' > lib.sh; source lib.sh");
    expect(run("greet you; echo $X")).toBe("hello you\n5\n");
  });

  it("errors name the script and the line", () => {
    run("printf 'echo a\\nnosuch\\n' > s.sh");
    expect(finish("bash s.sh").errors).toBe("s.sh: line 2: nosuch: command not found\n");
  });

  it("~/.bashrc runs when a pane opens", () => {
    run("echo \"alias ll='ls -l'; export GREETING=hi\" > ~/.bashrc");
    const other = new ShellSession(sh.vfs);
    expect(other.aliases.ll).toBe("ls -l");
    expect(other.envVars.GREETING).toBe("hi");
    // And the history of the last one is there.
    expect(other.commandHistory).toHaveLength(1);
  });
});

describe("saved files", () => {
  it("from before files kept their last line break get it back", () => {
    const tree = createInitialData();
    tree[HOME] = [{ name: "log", type: "file", content: "one", permissions: "-rw-r--r--", owner: "user", group: "user", size: 3, modified: new Date() }];
    const old = JSON.stringify(tree);
    const vfs = VirtualFileSystem.deserialize(old);
    const restored = new ShellSession(vfs);
    restored.execute("echo two >> log");
    expect(restored.getFile("log")?.content).toBe("one\ntwo\n");
    expect(new ShellSession(VirtualFileSystem.deserialize(vfs.serialize())).getFile("log")?.content).toBe("one\ntwo\n");
  });
});
