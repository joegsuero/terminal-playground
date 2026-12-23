import { describe, expect, it } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { commandMatches } from "@/lib/lessonCheck";
import { ReadlineShell } from "@/lib/ReadlineShell";
import { ShellSession } from "@/lib/ShellSession";
import { createGitHost, GIT_HOSTNAME } from "@/lib/git/host";
import { gitLessons } from "./gitLessons";

// eslint-disable-next-line no-control-regex
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");

/** Type a line key by key, as a learner does, and end what may wait with Ctrl+C. */
const learner = (session: ShellSession) => {
  let press: (data: string) => void = () => {};
  let screen = "";
  const runs: { line: string; ok: boolean }[] = [];
  const terminal = {
    write: (text: string) => void (screen += text),
    focus() {},
    onData: (fn: (data: string) => void) => ((press = fn), { dispose() {} }),
  };
  new ReadlineShell(terminal as unknown as Terminal, session, { onExit() {}, onUpdate() {}, onCommand: (line, ok) => runs.push({ line, ok }) }).start(false);
  return (command: string) => {
    runs.length = 0;
    screen = "";
    for (const key of command) press(key);
    press("\r");
    press("\x03");
    // Long output waits in the pager, as the lesson says.
    if (/(\(END\)|:)$/.test(plain(screen))) press("q");
    return { runs: [...runs], screen: plain(screen) };
  };
};

const screens = new Map<string, string>();

describe("the Git lessons", () => {
  const type = learner(new ShellSession(createGitHost(), { hostname: GIT_HOSTNAME, gitPrompt: true }));

  it.each(gitLessons)("lesson $id, $title: every step can be typed, in order", ({ id, commands, commandExplanations, expectedOutputs }) => {
    expect(commandExplanations).toHaveLength(commands.length);
    expect(expectedOutputs).toHaveLength(commands.length);
    commands.forEach((command, i) => {
      const { runs, screen } = type(command);
      const at = `step ${i + 1}: ${command}\n${screen.slice(-600)}`;
      expect(runs, at).toHaveLength(1);
      expect(commandMatches(runs[0].line, command), at).toBe(true);
      expect(runs[0].ok, at).toBe(!/\bfails\b/.test(commandExplanations[i]));
      screens.set(`${id}.${i + 1}`, screen);
    });
  });

  it("say what each step prints", () => {
    /** What the learner is told to look for, word for word. */
    const promised: [step: string, ...texts: string[]][] = [
      ["1.3", "Initialized empty Git repository in /home/user/recipes/.git/"],
      ["1.6", "Untracked files:", "README.md"],
      ["1.9", "[main (root-commit) ", "] Start the recipe book"],
      ["2.3", " M README.md", "?? tortilla.md"],
      ["2.7", "1 file changed, 6 insertions(+)"],
      ["4.5", ".gitignore:2:*.tmp\told.tmp"],
      ["5.9", 'Revert "Add sugar"'],
      ["5.10", "- 1 onion\n- a pinch of salt\n"],
      ["6.7", "README.md", "drafts", "old.tmp", "tortilla.md"],
      ["7.1", "Fast-forward", "soup.md | 4 ++++"],
      ["7.8", "Merge made by the 'ort' strategy."],
      ["8.5", "CONFLICT (content): Merge conflict in tortilla.md"],
      ["8.9", "- - no salt", " -- 2 spoons of salt", "++- 1 spoon of salt"],
      ["9.7", "Dropped refs/stash@{0}"],
      ["10.3", "v1.0-1-g"],
      ["10.7", "List the pizza"],
      ["10.9", "M  README.md"],
      ["11.9", " * [new branch]      toast -> toast"],
      ["11.11", "Your branch is ahead of 'origin/main' by 1 commit."],
      ["11.13", " - [deleted]         toast"],
      ["12.5", " ! [rejected]        main -> main (fetch first)"],
      ["12.7", "## main...origin/main [ahead 1, behind 1]"],
      ["12.9", "Successfully rebased and updated refs/heads/main."],
      ["13.10", "Successfully rebased and updated refs/heads/breakfast."],
      ["14.6", "Bisecting: 3 revisions left to test after this (roughly 2 steps)"],
      ["14.9", "is the first bad commit", "Step 6"],
      ["14.12", "log.txt:7:bug"],
    ];
    for (const [step, ...texts] of promised) for (const text of texts) expect(screens.get(step), step).toContain(text);
  });

  it("leave a prompt with the branch", () => {
    expect(type("cd ~/recipes").screen).toContain("(main)$ ");
  });
});
