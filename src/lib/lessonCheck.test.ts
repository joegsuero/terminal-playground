import { describe, expect, it } from "vitest";
import { canonicalCommand, commandMatches, stepMatches } from "./lessonCheck";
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

  // Run in order on a fresh shell, every Linux step must work as written. What
  // each step prints, and whether it can be typed at all, is in lessons.test.ts.
  it("every linux lesson runs start to finish without errors", () => {
    const sh = new ShellSession(new VirtualFileSystem());
    for (const lesson of linuxLessons) {
      for (const cmd of lesson.commands) {
        const errors = sh
          .execute(cmd)
          .lines.filter((l) => l.type === "error" && !l.info)
          .map((l) => l.content);
        expect(errors, `${lesson.title}: ${cmd}`).toEqual([]);
      }
    }
  });
});

describe("the steps of the SQL lessons", () => {
  const same = (typed: string, expected: string) => stepMatches("sql", typed, expected);
  const QUERY = "SELECT name, price FROM products WHERE category = 'tea' AND price <> 5 ORDER BY price DESC;";

  it("do not mind case, spaces, line breaks, comments or quotes that change nothing", () => {
    expect(same("select name,price\nfrom Products -- all\nwhere category='tea' and price!=5\norder by \"price\" desc ;", QUERY)).toBe(true);
    expect(same("SELECT count( * ) FROM orders;", "SELECT count(*) FROM orders;")).toBe(true);
  });

  it("mind what is asked, and what is between quotes", () => {
    expect(same(QUERY.replace("'tea'", "'Tea'"), QUERY)).toBe(false);
    expect(same(QUERY.replace("'tea'", "tea"), QUERY)).toBe(false);
    expect(same(QUERY.replace("<> 5", "< > 5"), QUERY)).toBe(false);
    expect(same(QUERY.replace("products", '"Products"'), QUERY)).toBe(false);
    expect(same(QUERY.replace("name, price", "name price"), QUERY)).toBe(false);
  });

  it("mind the semicolon, which is what runs a statement", () => {
    expect(same(QUERY.slice(0, -1), QUERY)).toBe(false);
    expect(same(`${QUERY};`, QUERY)).toBe(false);
    expect(same("SELECT 1 \\gx", "SELECT 1;")).toBe(false);
    expect(same("select 1 \\gx", "SELECT 1 \\gx")).toBe(true);
  });

  it("compare commands with a backslash by their words", () => {
    expect(same("  \\d   Orders ", "\\d orders")).toBe(true);
    expect(same("\\d orders;", "\\d orders")).toBe(true);
    expect(same("\\dt", "\\d t")).toBe(false);
    expect(same("\\x auto", "\\x on")).toBe(false);
    expect(same("d orders", "\\d orders")).toBe(false);
    expect(same("\\copy suppliers from '~/data/suppliers.csv' with (format csv,header)", "\\copy suppliers FROM ~/data/suppliers.csv WITH (FORMAT csv, HEADER)")).toBe(true);
    expect(same("\\copy suppliers FROM ~/data/Suppliers.csv CSV", "\\copy suppliers FROM ~/data/suppliers.csv CSV")).toBe(false);
  });

  it("compare a line of the shell as the shell reads it", () => {
    expect(same("cat  'products.csv'", "cat products.csv")).toBe(true);
    expect(stepMatches("linux", "LS", "ls")).toBe(false);
  });
});
