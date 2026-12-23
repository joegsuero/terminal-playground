import { describe, expect, it } from "vitest";
import { ANSI, wrapWords } from "./ansi";
import { ShellSession } from "./ShellSession";
import { VirtualFileSystem } from "./vfs";

// eslint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

describe("wrapWords", () => {
  it("breaks between words and leaves what fits alone", () => {
    expect(wrapWords("one two three", 7)).toBe("one two\r\nthree");
    expect(wrapWords("one two", 7)).toBe("one two");
    expect(wrapWords("a\r\n\r\nb", 7)).toBe("a\r\n\r\nb");
  });

  it("does not count the escape codes", () => {
    const line = ANSI.bold + "one" + ANSI.reset + ANSI.dim + " two" + ANSI.reset;
    expect(wrapWords(line, 7)).toBe(line);
  });

  it("leaves a word wider than the line to the terminal", () => {
    expect(wrapWords("see https://example.com/long now", 10)).toBe("see\r\nhttps://example.com/long\r\nnow");
  });
});

describe("the banner on a phone", () => {
  const banner = (session: { welcome: (narrow?: boolean) => string }, narrow: boolean) => plain(session.welcome(narrow));

  it("says nothing of the panes, which need a keyboard", () => {
    const linux = new ShellSession(new VirtualFileSystem());
    expect(banner(linux, false)).toContain("Ctrl+B %");
    expect(banner(linux, true)).toBe("Linux sandbox — nothing you do here can break anything.\r\nType help for commands.\r\n\r\n");
  });

  it("cuts no word at 42 columns", () => {
    const words = plain(new ShellSession(new VirtualFileSystem()).welcome(true)).split(/\s+/);
    const wrapped = plain(wrapWords(new ShellSession(new VirtualFileSystem()).welcome(true), 42));
    expect(wrapped.split(/\s+/)).toEqual(words);
    expect(Math.max(...wrapped.split("\r\n").map((l) => l.length))).toBeLessThanOrEqual(42);
  });
});
