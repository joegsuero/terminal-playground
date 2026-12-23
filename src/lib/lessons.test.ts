import { describe, expect, it } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { lessons } from "@/data/linuxLessons";
import { dockerLessons } from "@/data/dockerLessons";
import { DAILY_CHALLENGES } from "./challenges";
import { DockerEngine } from "./DockerEngine";
import { DockerSession } from "./DockerSession";
import { commandMatches } from "./lessonCheck";
import type { ReplSession } from "./repl";
import { ReadlineShell } from "./ReadlineShell";
import { ShellSession } from "./ShellSession";
import { HOME, VirtualFileSystem } from "./vfs";

/**
 * A learner at the keyboard: every character goes through the line editor, one
 * at a time, because that is the only way a step can be completed. Commands
 * that keep printing (ping) are cut with Ctrl+C.
 */
const learner = (session: ReplSession) => {
  let type: (d: string) => void = () => {};
  const runs: { line: string; ok: boolean }[] = [];
  const term = {
    write() {},
    focus() {},
    onData(fn: (d: string) => void) {
      type = fn;
      return { dispose() {} };
    },
  };
  new ReadlineShell(term as unknown as Terminal, session, {
    onEditor: () => {},
    onExit: () => {},
    onUpdate: () => {},
    onCommand: (line, ok) => runs.push({ line, ok }),
  }).start(false);
  return (command: string) => {
    const before = runs.length;
    for (const key of command) type(key);
    type("\r");
    type(String.fromCharCode(3));
    return runs.slice(before);
  };
};

describe("a learner can complete every step by typing it", () => {
  it.each([
    ["linux", lessons, () => new ShellSession(new VirtualFileSystem())],
    ["docker", dockerLessons, () => new DockerSession(new DockerEngine())],
  ] as const)("%s lessons, in order", (_, list, session) => {
    const typeIn = learner(session());
    for (const lesson of list) {
      lesson.commands.forEach((command, i) => {
        const runs = typeIn(command);
        const at = `lesson ${lesson.id} step ${i + 1}: ${command}`;
        expect(runs, at).toHaveLength(1);
        expect(commandMatches(runs[0].line, command), at).toBe(true);
        expect(runs[0].ok, at).toBe(true);
      });
    }
  });

  it("daily challenges, each on a fresh machine", () => {
    for (const challenge of DAILY_CHALLENGES) {
      const typeIn = learner(new ShellSession(new VirtualFileSystem()));
      for (const command of challenge.commands) {
        expect(typeIn(command), `${challenge.id}: ${command}`).toEqual([{ line: command, ok: true }]);
      }
    }
  });
});

/** The Linux lessons promise what each step does; hold the shell to it. */
describe("the Linux lessons tell the truth", () => {
  const sh = new ShellSession(new VirtualFileSystem());
  const output = new Map<string, string>();
  for (const lesson of lessons) {
    lesson.commands.forEach((command, i) => {
      const res = sh.execute(command);
      output.set(`${lesson.id}.${i + 1}`, res.lines.map((l) => l.content).join("\n"));
      // Checked now: later lessons delete some of these files.
      if (command.startsWith("wget")) output.set("index.html", sh.getFile("index.html")?.content ?? "");
    });
  }

  it("lesson 4 and 8 make files with one word per line", () => {
    expect(output.get("4.2")).toBe("apple\nbanana\napple\ncherry");
    expect(output.get("4.3")).toBe("apple\napple");
    expect(output.get("4.5")).toBe("apple\nbanana");
    expect(output.get("8.4")).toBe("three\ntwo\none");
  });

  it("lesson 6: chmod is silent and ls -l shows the new permissions", () => {
    expect(output.get("6.4")).toBe("");
    expect(output.get("6.5")).toMatch(/^-rwxr-xr-x .* renamed\.txt$/m);
  });

  it("lesson 7: wget saves the page and curl prints JSON", () => {
    expect(output.get("7.3")).toContain("'index.html' saved");
    expect(output.get("index.html")).toContain("Example Domain");
    expect(JSON.parse(output.get("7.4")!)).toHaveProperty("slideshow");
  });

  it("lesson 10: tar makes an archive that holds the files", () => {
    expect(output.get("10.4")).toBe("");
    expect(output.get("10.5")).toContain("backup.tar.gz");
    expect(output.get("10.5")).not.toContain("fruits.txt");
    const list = sh.execute("tar -tzf backup.tar.gz").lines.map((l) => l.content).join("\n");
    expect(list.split("\n")).toContain("hello.txt");
    expect(sh.isDirectory(HOME)).toBe(true);
  });
});
