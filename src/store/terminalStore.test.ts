import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * The store persists through localStorage, which does not exist in the Node
 * test environment. Stub it before importing the module under test.
 */
const memoryStorage = () => {
  let data: Record<string, string> = {};
  return {
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => {
      data[k] = String(v);
    },
    removeItem: (k: string) => {
      delete data[k];
    },
    clear: () => {
      data = {};
    },
    key: (i: number) => Object.keys(data)[i] ?? null,
    get length() {
      return Object.keys(data).length;
    },
  };
};

vi.stubGlobal("localStorage", memoryStorage());

const { useTerminalStore, migrateTerminalState } = await import("./terminalStore");

const state = () => useTerminalStore.getState();

beforeEach(() => {
  localStorage.clear();
  state().resetAll();
});

describe("recordCommand", () => {
  it("counts a command and unlocks First Steps", () => {
    state().recordCommand("echo hi", true);
    expect(state().stats.commandsExecuted).toBe(1);
    expect(state().unlockedAchievements).toContain("first-command");
  });

  it("queues each unlock for announcement exactly once", () => {
    state().recordCommand("echo hi", true);
    expect(state().pendingAchievements).toEqual(["first-command"]);

    state().recordCommand("echo again", true);
    expect(state().pendingAchievements).toEqual(["first-command"]);
    expect(
      state().unlockedAchievements.filter((id) => id === "first-command")
    ).toHaveLength(1);
  });

  it("drains the queue but keeps the unlock", () => {
    state().recordCommand("echo hi", true);
    state().acknowledgeAchievements();
    expect(state().pendingAchievements).toEqual([]);
    expect(state().unlockedAchievements).toContain("first-command");
  });

  it("ignores a blank line entirely", () => {
    state().recordCommand("   ", true);
    expect(state().stats.commandsExecuted).toBe(0);
    expect(state().unlockedAchievements).toEqual([]);
  });

  it("unlocks Pipe Master on the first real pipe", () => {
    state().recordCommand("ls | wc -l", true);
    expect(state().unlockedAchievements).toContain("pipe-master");
  });

  it("counts only distinct directories towards Explorer", () => {
    for (let i = 0; i < 6; i++) state().recordCommand("cd /tmp", true, "/tmp");
    expect(state().visitedDirectories).toEqual(["/tmp"]);
    expect(state().unlockedAchievements).not.toContain("directory-explorer");

    for (const dir of ["/etc", "/var", "/usr", "/bin"]) {
      state().recordCommand(`cd ${dir}`, true, dir);
    }
    expect(state().visitedDirectories).toHaveLength(5);
    expect(state().unlockedAchievements).toContain("directory-explorer");
  });

  it("unlocks Grep Wizard only after five successful greps", () => {
    for (let i = 0; i < 5; i++) state().recordCommand("grep x f", false);
    expect(state().unlockedAchievements).not.toContain("grep-wizard");

    for (let i = 0; i < 5; i++) state().recordCommand("grep x f", true);
    expect(state().unlockedAchievements).toContain("grep-wizard");
  });

  it("accumulates towards File Master across creates and deletes", () => {
    state().recordCommand("touch a b c d e f", true);
    state().recordCommand("rm a b c d", true);
    expect(state().stats.filesCreated).toBe(6);
    expect(state().stats.filesDeleted).toBe(4);
    expect(state().unlockedAchievements).toContain("file-master");
  });
});

describe("lessons", () => {
  it("unlocks Linux Zen only when every lesson is done", () => {
    for (let i = 1; i <= 9; i++) state().completeLesson("linux", String(i));
    expect(state().unlockedAchievements).not.toContain("linux-zen");

    state().completeLesson("linux", "10");
    expect(state().unlockedAchievements).toContain("linux-zen");
  });

  it("does not double-count a lesson completed twice", () => {
    state().completeLesson("linux", "1");
    state().completeLesson("linux", "1");
    expect(state().progress.linux).toEqual(["1"]);
  });
});

describe("daily challenge", () => {
  it("records a completion once per day", () => {
    state().completeChallenge("2026-09-01");
    state().completeChallenge("2026-09-01");
    expect(state().completedChallenges).toEqual(["2026-09-01"]);
  });

  it("keeps separate days apart", () => {
    state().completeChallenge("2026-09-01");
    state().completeChallenge("2026-09-02");
    expect(state().completedChallenges).toEqual(["2026-09-01", "2026-09-02"]);
  });
});

describe("streak", () => {
  it("starts at one on the first visit", () => {
    state().updateStreak();
    expect(state().streak).toBe(1);
  });

  it("does not grow twice in one day", () => {
    state().updateStreak();
    state().updateStreak();
    expect(state().streak).toBe(1);
  });

  it("increments after a visit yesterday", () => {
    useTerminalStore.setState({
      streak: 3,
      lastVisit: new Date(Date.now() - 86400000).toDateString(),
    });
    state().updateStreak();
    expect(state().streak).toBe(4);
  });

  it("resets after a gap", () => {
    useTerminalStore.setState({
      streak: 9,
      lastVisit: new Date(Date.now() - 5 * 86400000).toDateString(),
    });
    state().updateStreak();
    expect(state().streak).toBe(1);
  });
});

describe("resetAll", () => {
  it("clears progress and gamification together", () => {
    state().recordCommand("ls | wc -l", true);
    state().completeLesson("linux", "1");
    state().completeChallenge("2026-09-01");
    state().resetAll();

    expect(state().stats.commandsExecuted).toBe(0);
    expect(state().unlockedAchievements).toEqual([]);
    expect(state().pendingAchievements).toEqual([]);
    expect(state().completedChallenges).toEqual([]);
    expect(state().progress).toEqual({});
    expect(state().visitedDirectories).toEqual([]);
  });
});

/**
 * A returning user's unlocked achievements were spread across the old store
 * shape and the `terminal-achievements` key. Losing them is silent, so pin the
 * migration down.
 */
describe("migrateTerminalState", () => {
  it("carries over achievements from the old store shape", () => {
    const migrated = migrateTerminalState(
      { achievements: [{ id: "first-command" }, { id: "pipe-master" }] },
      0
    );
    expect(migrated.unlockedAchievements).toEqual([
      "first-command",
      "pipe-master",
    ]);
    expect(migrated.achievements).toBeUndefined();
  });

  it("also picks up the legacy hook's localStorage key", () => {
    localStorage.setItem(
      "terminal-achievements",
      JSON.stringify([
        { id: "vim-user", unlocked: true },
        { id: "grep-wizard", unlocked: false },
      ])
    );
    const migrated = migrateTerminalState({}, 0);
    expect(migrated.unlockedAchievements).toContain("vim-user");
    expect(migrated.unlockedAchievements).not.toContain("grep-wizard");
  });

  it("merges both sources without duplicating", () => {
    localStorage.setItem(
      "terminal-achievements",
      JSON.stringify([{ id: "first-command", unlocked: true }])
    );
    const migrated = migrateTerminalState(
      { achievements: [{ id: "first-command" }] },
      0
    );
    expect(migrated.unlockedAchievements).toEqual(["first-command"]);
  });

  it("preserves lesson progress and fills in missing stats", () => {
    const migrated = migrateTerminalState(
      { linuxProgress: ["1"], dockerProgress: ["2"], stats: { commandsExecuted: 7 } },
      0
    );
    expect(migrated.progress).toEqual({ linux: ["1"], docker: ["2"] });
    expect(migrated.linuxProgress).toBeUndefined();
    expect((migrated.stats as Record<string, number>).commandsExecuted).toBe(7);
    expect((migrated.stats as Record<string, number>).dockerUsed).toBe(0);
  });

  it("survives corrupt legacy data", () => {
    localStorage.setItem("terminal-achievements", "{not json");
    expect(() => migrateTerminalState({}, 0)).not.toThrow();
    expect(migrateTerminalState({}, 0).unlockedAchievements).toEqual([]);
  });

  it("leaves an already-current state alone", () => {
    const current = { unlockedAchievements: ["vim-user"] };
    expect(migrateTerminalState(current, 2)).toBe(current);
  });

  it("handles a missing persisted state", () => {
    expect(migrateTerminalState(undefined, 0).unlockedAchievements).toEqual([]);
  });
});
