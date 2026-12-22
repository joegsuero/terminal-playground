import { beforeEach, describe, expect, it } from "vitest";
import { ShellSession } from "./ShellSession";
import { VirtualFileSystem } from "./vfs";

let sh: ShellSession;
// eslint-disable-next-line no-control-regex
const prompt = () => sh.prompt().replace(/\x1b\[[0-9;]*m/g, "");

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

describe("PS1", () => {
  it("starts as user@host:directory$", () => {
    expect(prompt()).toBe("user@linux-playground:~$ ");
    sh.execute("cd /etc");
    expect(prompt()).toBe("user@linux-playground:/etc$ ");
  });

  it("can be changed, with escapes, variables and commands", () => {
    sh.execute("X=hey; PS1='[\\W $? $X $(echo hi)] \\\\ '");
    sh.execute("false");
    expect(prompt()).toBe("[~ 1 hey hi] \\ ");
    // Drawing it does not change $?.
    expect(sh.execute("echo $?").lines[0].content).toBe("1");
  });

  it("does not expand what an escape gives", () => {
    sh.execute("mkdir '$HOME'; cd '$HOME'");
    sh.execute("PS1='\\W> '");
    expect(prompt()).toBe("$HOME> ");
  });

  it("shows # to root", () => {
    sh.execute("sudo -i");
    expect(prompt()).toMatch(/^root@.*# $/);
  });

  it("PS2 waits for the rest of a command", () => {
    sh.execute("PS2='... '");
    sh.execute("for i in 1 2");
    expect(prompt()).toBe("... ");
  });
});
