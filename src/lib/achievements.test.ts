import { describe, it, expect } from "vitest";
import {
  ACHIEVEMENTS,
  AchievementContext,
  commandStatDeltas,
  emptyStats,
  newlyUnlocked,
} from "./achievements";

describe("commandStatDeltas", () => {
  it("counts every non-empty line as one command", () => {
    expect(commandStatDeltas("ls").commandsExecuted).toBe(1);
  });

  it("ignores blank lines and comments", () => {
    expect(commandStatDeltas("   ")).toEqual({});
    expect(commandStatDeltas("# a note")).toEqual({});
  });

  it("still counts a line that fails to parse", () => {
    expect(commandStatDeltas("ls |")).toEqual({ commandsExecuted: 1 });
  });

  it("counts a pipe once per pipeline, not per stage", () => {
    expect(commandStatDeltas("ls | grep a | wc -l").pipesUsed).toBe(1);
  });

  it("does not count a single-stage command as a pipe", () => {
    expect(commandStatDeltas("ls -la").pipesUsed).toBeUndefined();
  });

  it("does not mistake a quoted pipe for a real one", () => {
    expect(commandStatDeltas('echo "a | b"').pipesUsed).toBeUndefined();
  });

  it("counts grep only when the command succeeded", () => {
    expect(commandStatDeltas("grep x f.txt", true).grepUsed).toBe(1);
    expect(commandStatDeltas("grep x f.txt", false).grepUsed).toBeUndefined();
  });

  it("counts grep in every stage of a pipeline", () => {
    expect(commandStatDeltas("cat f | grep a | grep b").grepUsed).toBe(2);
  });

  it("counts egrep and fgrep as grep", () => {
    expect(commandStatDeltas("egrep x f").grepUsed).toBe(1);
    expect(commandStatDeltas("fgrep x f").grepUsed).toBe(1);
  });

  it("counts a redirection as creating a file", () => {
    expect(commandStatDeltas("echo hi > a.txt").filesCreated).toBe(1);
    expect(commandStatDeltas("echo hi >> a.txt").filesCreated).toBe(1);
  });

  it("does not mistake a quoted > for a redirection", () => {
    expect(commandStatDeltas('echo "a > b"').filesCreated).toBeUndefined();
  });

  it("counts each file named by touch, ignoring flags", () => {
    expect(commandStatDeltas("touch a.txt b.txt c.txt").filesCreated).toBe(3);
    expect(commandStatDeltas("mkdir -p a b").filesCreated).toBe(2);
  });

  it("counts each file named by rm", () => {
    expect(commandStatDeltas("rm -rf a b").filesDeleted).toBe(2);
  });

  it("does not credit creations or deletions that failed", () => {
    expect(commandStatDeltas("touch a.txt", false).filesCreated).toBeUndefined();
    expect(commandStatDeltas("rm a.txt", false).filesDeleted).toBeUndefined();
  });

  it("counts cd, clear, editors, help and docker", () => {
    expect(commandStatDeltas("cd /tmp").directoriesNavigated).toBe(1);
    expect(commandStatDeltas("clear").clearUsed).toBe(1);
    expect(commandStatDeltas("vim a.txt").vimUsed).toBe(1);
    expect(commandStatDeltas("nano a.txt").vimUsed).toBe(1);
    expect(commandStatDeltas("man ls").helpUsed).toBe(1);
    expect(commandStatDeltas("help").helpUsed).toBe(1);
    expect(commandStatDeltas("docker ps").dockerUsed).toBe(1);
    expect(commandStatDeltas('git commit -m "One"').commitsMade).toBe(1);
    expect(commandStatDeltas("git commit -m One", false).commitsMade).toBeUndefined();
    expect(commandStatDeltas("git status").commitsMade).toBeUndefined();
    expect(commandStatDeltas("kubectl create deployment web --image=nginx").deploymentsMade).toBe(1);
    expect(commandStatDeltas("k apply -f web.yaml", false).deploymentsMade).toBeUndefined();
    expect(commandStatDeltas("kubectl create deployment web --image=nginx --dry-run=client -o yaml").deploymentsMade).toBeUndefined();
    expect(commandStatDeltas("kubectl get pods").deploymentsMade).toBeUndefined();
  });

  it("does not read SQL as if it were a line of the shell", () => {
    expect(commandStatDeltas("SELECT name || '!' FROM products WHERE price > 20;", true, "sql")).toEqual({ commandsExecuted: 1, queriesRun: 1 });
    expect(commandStatDeltas("SELECT nothing;", false, "sql")).toEqual({ commandsExecuted: 1 });
    expect(commandStatDeltas("\\d", true, "sql")).toEqual({ commandsExecuted: 1 });
    expect(commandStatDeltas("\\h SELECT", true, "sql")).toEqual({ commandsExecuted: 1, helpUsed: 1 });
  });

  it("counts each pipeline of a compound line", () => {
    const d = commandStatDeltas("cd /tmp && cd /etc");
    expect(d.directoriesNavigated).toBe(2);
  });
});

const ctx = (over: Partial<AchievementContext> = {}): AchievementContext => ({
  stats: emptyStats(),
  visitedDirectories: 0,
  finished: [],
  ...over,
});

describe("newlyUnlocked", () => {
  it("unlocks nothing for an untouched profile", () => {
    expect(newlyUnlocked(ctx(), [])).toEqual([]);
  });

  it("unlocks first-command after one command", () => {
    const earned = newlyUnlocked(
      ctx({ stats: { ...emptyStats(), commandsExecuted: 1 } }),
      []
    );
    expect(earned.map((a) => a.id)).toContain("first-command");
  });

  it("never re-unlocks something already earned", () => {
    const c = ctx({ stats: { ...emptyStats(), commandsExecuted: 1 } });
    expect(newlyUnlocked(c, ["first-command"])).toEqual([]);
  });

  it("counts creations and deletions together for file-master", () => {
    const stats = { ...emptyStats(), filesCreated: 6, filesDeleted: 4 };
    expect(newlyUnlocked(ctx({ stats }), []).map((a) => a.id)).toContain(
      "file-master"
    );
  });

  it("requires 5 distinct directories for the explorer", () => {
    expect(
      newlyUnlocked(ctx({ visitedDirectories: 4 }), []).map((a) => a.id)
    ).not.toContain("directory-explorer");
    expect(
      newlyUnlocked(ctx({ visitedDirectories: 5 }), []).map((a) => a.id)
    ).toContain("directory-explorer");
  });

  it("requires every lesson for linux-zen", () => {
    expect(
      newlyUnlocked(ctx({ finished: ["docker"] }), []).map((a) => a.id)
    ).not.toContain("linux-zen");
    expect(
      newlyUnlocked(ctx({ finished: ["docker", "linux"] }), []).map((a) => a.id)
    ).toContain("linux-zen");
  });

  it("does not unlock linux-zen when no lessons exist", () => {
    expect(
      newlyUnlocked(ctx({ finished: [] }), []).map((a) => a.id)
    ).not.toContain("linux-zen");
  });

  it("returns several at once in catalogue order", () => {
    const stats = { ...emptyStats(), commandsExecuted: 1, pipesUsed: 1 };
    const ids = newlyUnlocked(ctx({ stats }), []).map((a) => a.id);
    expect(ids).toEqual(["first-command", "pipe-master"]);
  });

  it("has a rule for every achievement in the catalogue", () => {
    const maxed = ctx({
      stats: {
        commandsExecuted: 99,
        filesCreated: 99,
        filesDeleted: 99,
        directoriesNavigated: 99,
        grepUsed: 99,
        pipesUsed: 99,
        clearUsed: 99,
        vimUsed: 99,
        helpUsed: 99,
        dockerUsed: 99,
        commitsMade: 99,
        deploymentsMade: 99,
        queriesRun: 99,
      },
      visitedDirectories: 99,
      finished: ["linux", "docker", "git", "kubernetes", "sql"],
    });
    expect(newlyUnlocked(maxed, []).map((a) => a.id).sort()).toEqual(
      ACHIEVEMENTS.map((a) => a.id).sort()
    );
  });
});
