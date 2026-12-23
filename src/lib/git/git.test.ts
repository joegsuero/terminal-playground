import { describe, expect, it } from "vitest";
import { ShellSession } from "../ShellSession";
import { VirtualFileSystem } from "../vfs";
import golden from "./__fixtures__/git-cases.json";
import { createRepository } from "./create";
import { createGitHost, GIT_INTRO } from "./host";
import { hashObject } from "./objects";
import { Files } from "./files";

/** Run a line to its end and return what it wrote, errors included. */
const finish = (sh: ShellSession, line: string): string => {
  const first = sh.execute(line);
  const lines = [...first.lines];
  for (let i = 0, done = false; first.stream && !done && i < 1000; i++) {
    const step = first.stream.tick();
    lines.push(...step.lines);
    done = step.done;
  }
  return lines.map((l) => l.content + (l.partial ? "" : "\n")).join("");
};

/**
 * Output, status and commit ids of these scenarios were recorded from git
 * 2.43.0, one line at a time, a minute apart from each other.
 */
describe("the same as the real git", () => {
  const cases = golden as { name: string; lines: [command: string, output: string, status: number][] }[];

  it.each(cases.map((c) => [c.name, c.lines] as const))("%s", (_, lines) => {
    const sh = new ShellSession(new VirtualFileSystem());
    sh.interactive = false;
    Object.assign(sh.envVars, { LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_EDITOR: "true", TZ: "UTC" });
    sh.vfs.writeFile("/home/user/.gitconfig", "[user]\n\tname = Ana Ruiz\n\temail = ana@example.com\n[init]\n\tdefaultBranch = main\n");
    lines.forEach(([command, output, status], i) => {
      sh.envVars.GIT_AUTHOR_DATE = sh.envVars.GIT_COMMITTER_DATE = `@${1767603660 + 60 * i} +0000`;
      const got = finish(sh, command);
      expect({ command, output: got, status: sh.lastExit }).toEqual({ command, output, status });
    });
  });
});

describe("what is in .git", () => {
  const setUp = () => {
    const sh = new ShellSession(createGitHost());
    for (const line of ["git config --global user.name Ada", "git config --global user.email ada@example.com", "git init -q r", "cd r"]) finish(sh, line);
    return sh;
  };

  it("names objects as git does", () => {
    expect(hashObject("blob", "")).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
    expect(hashObject("blob", "hello\n")).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    // Letters that take more than one byte.
    expect(hashObject("blob", "ñandú €\n")).toBe("15593e14dcdbbaa7ce491cd5489d9a784fb1dbe6");
  });

  it("can be read with cat", () => {
    const sh = setUp();
    finish(sh, "echo a > a && git add a && git commit -qm A");
    expect(finish(sh, "cat .git/HEAD")).toBe("ref: refs/heads/main\n");
    expect(finish(sh, "cat .git/refs/heads/main")).toBe(finish(sh, "git rev-parse HEAD"));
    expect(finish(sh, "cat .git/config")).toBe("[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n");
  });

  it("takes little room when it is saved", () => {
    const sh = setUp();
    const before = sh.vfs.serialize().length;
    finish(sh, 'for i in $(seq 1 50); do echo "line $i" >> notes; git add notes; git commit -qm "Note $i"; done');
    expect(sh.vfs.serialize().length - before).toBeLessThan(120_000);
    // And it opens again as it was.
    const again = new ShellSession(VirtualFileSystem.deserialize(sh.vfs.serialize()), { cwd: "/home/user/r" });
    expect(finish(again, "git rev-list --count HEAD; git status -s")).toBe("50\n");
  });

  it("records where a link points, and brings links back", () => {
    const sh = setUp();
    finish(sh, "echo hi > a; ln -s a odd; mkdir d; echo in > d/f; ln -s d way; git add . ; git commit -qm links");
    expect(finish(sh, "git ls-files -s")).toContain("120000 2e65efe2a145dda7ee51d1741299f848e5bf752e 0\todd");
    expect(finish(sh, "git ls-files")).toBe("a\nd/f\nodd\nway\n");
    expect(finish(sh, "ln -sf nowhere odd; git diff --stat | cat; git diff odd | tail -5")).toBe(" odd | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+nowhere\n\\ No newline at end of file\n");
    expect(finish(sh, "git restore odd; readlink odd; cat a; rm odd; echo plain > odd; git status -s | cat; git checkout -q odd; readlink odd")).toBe("a\nhi\n T odd\na\n");
  });

  it("does not touch a repository that is there already", () => {
    const sh = setUp();
    finish(sh, "git switch -qc topic");
    expect(createRepository(sh, "/home/user/r/.git", { branch: "other" })).toBe(true);
    expect(new Files(sh).read("/home/user/r/.git/HEAD")).toBe("ref: refs/heads/topic\n");
  });
});

describe("the first lines of the Git terminal", () => {
  it("speak of git, and the Linux ones of Linux", () => {
    expect(new ShellSession(createGitHost(), { intro: GIT_INTRO }).welcome()).toContain("Git sandbox");
    expect(new ShellSession(new VirtualFileSystem()).welcome()).toContain("Linux sandbox");
  });

  it("name a command that works", () => {
    const sh = new ShellSession(createGitHost(), { intro: GIT_INTRO });
    expect(finish(sh, GIT_INTRO.start)).toContain("These are common Git commands");
    expect(sh.lastExit).toBe(0);
  });
});
