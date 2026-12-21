import { describe, expect, it } from "vitest";
import { canonicalCommand, commandMatches } from "./lessonCheck";
import { lessons as linuxLessons } from "@/data/linuxLessons";
import { dockerLessons } from "@/data/dockerLessons";
import { ShellSession } from "./ShellSession";
import { VirtualFileSystem } from "./vfs";

describe("commandMatches", () => {
  it("accepts the exact command", () => {
    expect(commandMatches("ls -l", "ls -l")).toBe(true);
  });

  it("ignores surrounding and repeated whitespace", () => {
    expect(commandMatches("  cd    Documents ", "cd Documents")).toBe(true);
  });

  it("ignores the quoting style", () => {
    expect(commandMatches(`grep 'hello world' notes.txt`, `grep "hello world" notes.txt`)).toBe(true);
    expect(commandMatches(`echo hi > a.txt`, `echo "hi" > a.txt`)).toBe(true);
  });

  it("ignores a trailing slash on path arguments", () => {
    expect(commandMatches("cd Documents/", "cd Documents")).toBe(true);
    expect(commandMatches("mv a.txt dir/", "mv a.txt dir")).toBe(true);
  });

  it("keeps the root directory as it is", () => {
    expect(commandMatches("cd /", "cd /")).toBe(true);
    expect(commandMatches("cd /", "cd")).toBe(false);
  });

  it("rejects a different command, argument or flag", () => {
    expect(commandMatches("ls", "pwd")).toBe(false);
    expect(commandMatches("cd Downloads", "cd Documents")).toBe(false);
    expect(commandMatches("ls -a", "ls -l")).toBe(false);
  });

  it("tells redirections and pipes apart", () => {
    expect(commandMatches("echo a >> f", "echo a > f")).toBe(false);
    expect(commandMatches("ls | wc -l", "ls -la | wc -l")).toBe(false);
    expect(commandMatches("ls -la | wc -l", "ls -la|wc -l")).toBe(true);
  });

  it("compares command lists including their connectors", () => {
    expect(commandMatches("mkdir a && cd a", "mkdir a && cd a")).toBe(true);
    expect(commandMatches("mkdir a ; cd a", "mkdir a && cd a")).toBe(false);
  });

  it("does not match an empty line", () => {
    expect(commandMatches("", "ls")).toBe(false);
    expect(canonicalCommand("   ")).toBeNull();
  });
});

describe("lesson data", () => {
  // Every expected command must parse, or its step could never be validated.
  it.each([
    ["linux", linuxLessons],
    ["docker", dockerLessons],
  ])("every %s lesson command parses", (_, lessons) => {
    for (const lesson of lessons) {
      for (const cmd of lesson.commands) {
        expect(canonicalCommand(cmd), `${lesson.title}: ${cmd}`).not.toBeNull();
        expect(commandMatches(cmd, cmd)).toBe(true);
      }
    }
  });

  // Run in order on a fresh shell, every Linux step must work as written: a
  // step whose command errors cannot be validated, and the learner gets stuck.
  // (Several Docker lessons still use commands the engine does not implement,
  // such as `docker inspect` and `docker volume create`, so Docker is not held
  // to this yet.)
  it("every linux lesson runs start to finish without errors", () => {
    const sh = new ShellSession(new VirtualFileSystem());
    for (const lesson of linuxLessons) {
      for (const cmd of lesson.commands) {
        const errors = sh
          .execute(cmd)
          .lines.filter((l) => l.type === "error")
          .map((l) => l.content);
        expect(errors, `${lesson.title}: ${cmd}`).toEqual([]);
      }
    }
  });
});
