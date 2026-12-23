import { create } from "zustand";
import { persist } from "zustand/middleware";
import { LESSONS } from "@/data/lessons";
import type { ReadyEnvironmentId } from "@/lib/environments";
import {
  Achievement,
  AchievementContext,
  Stats,
  commandStatDeltas,
  emptyStats,
  newlyUnlocked,
} from "@/lib/achievements";
import { dayKey } from "@/lib/challenges";

interface TerminalState {
  commandToExecute: string;
  /** Ids of the lessons completed in each environment. */
  progress: Partial<Record<ReadyEnvironmentId, string[]>>;
  stats: Stats;
  /** Distinct directories visited, for the Explorer achievement. */
  visitedDirectories: string[];
  /** Ids of unlocked achievements, in unlock order. */
  unlockedAchievements: string[];
  /** Achievements unlocked but not yet announced to the user. */
  pendingAchievements: string[];
  /** Day keys (YYYY-MM-DD) whose daily challenge was completed. */
  completedChallenges: string[];
  streak: number;
  lastVisit: string;
  /**
   * The last command line run in any pane, so the guide can validate lesson
   * steps without reaching into xterm. `seq` increases on every run; consumers
   * compare it with the value they saw on mount. Not persisted.
   */
  lastRun: LastRun | null;
  /** Where the learner is in each environment's lessons, to resume on reload. */
  lessonCursor: Record<string, LessonCursor>;
  /** Whether the guide panel is open (desktop). Null until the user decides. */
  guideOpen: boolean | null;
  /** The first-visit welcome has been shown and closed. */
  introSeen: boolean;
  setCommandToExecute: (command: string) => void;
  clearCommand: () => void;
  completeLesson: (env: ReadyEnvironmentId, lessonId: string) => void;
  resetAll: () => void;
  /** Record one executed command line and unlock anything it earned. */
  recordCommand: (line: string, success: boolean, cwd?: string, language?: "sql") => void;
  completeChallenge: (day?: string) => void;
  acknowledgeAchievements: () => void;
  updateStreak: () => void;
  noteRun: (line: string, success: boolean, cwd?: string) => void;
  setLessonCursor: (env: string, cursor: LessonCursor) => void;
  setGuideOpen: (open: boolean) => void;
  setIntroSeen: () => void;
}

export interface LastRun {
  line: string;
  success: boolean;
  cwd?: string;
  seq: number;
}

export interface LessonCursor {
  lesson: number;
  step: number;
  /** Steps of this lesson already validated (not skipped). */
  done: number[];
}

const gamificationDefaults = {
  stats: emptyStats(),
  visitedDirectories: [] as string[],
  unlockedAchievements: [] as string[],
  pendingAchievements: [] as string[],
  completedChallenges: [] as string[],
  streak: 0,
  lastVisit: "",
};

export const useTerminalStore = create<TerminalState>()(
  persist(
    (set) => ({
      commandToExecute: "",
      progress: {},
      ...gamificationDefaults,
      lastRun: null,
      lessonCursor: {},
      guideOpen: null,
      introSeen: false,
      setCommandToExecute: (command) => set({ commandToExecute: command }),
      clearCommand: () => set({ commandToExecute: "" }),
      completeLesson: (env, lessonId) =>
        set((state) => {
          const done = state.progress[env] ?? [];
          if (done.includes(lessonId)) return state;
          const progress = { ...state.progress, [env]: [...done, lessonId] };
          return { progress, ...unlock({ ...state, progress }) };
        }),
      resetAll: () =>
        set({
          progress: {},
          ...gamificationDefaults,
          stats: emptyStats(),
          lessonCursor: {},
        }),
      recordCommand: (line, success, cwd, language) =>
        set((state) => {
          const deltas = commandStatDeltas(line, success, language);
          if (Object.keys(deltas).length === 0) return state;

          const stats = { ...state.stats };
          for (const [key, value] of Object.entries(deltas)) {
            // Saved by a version that did not count this yet.
            stats[key as keyof Stats] = (stats[key as keyof Stats] ?? 0) + (value as number);
          }

          const visitedDirectories =
            cwd && !state.visitedDirectories.includes(cwd)
              ? [...state.visitedDirectories, cwd]
              : state.visitedDirectories;

          return {
            stats,
            visitedDirectories,
            ...unlock({ ...state, stats, visitedDirectories }),
          };
        }),
      completeChallenge: (day = dayKey()) =>
        set((state) =>
          state.completedChallenges.includes(day)
            ? state
            : { completedChallenges: [...state.completedChallenges, day] }
        ),
      acknowledgeAchievements: () => set({ pendingAchievements: [] }),
      updateStreak: () =>
        set((state) => {
          const today = new Date().toDateString();
          const yesterday = new Date(Date.now() - 86400000).toDateString();

          if (state.lastVisit === today) return state;

          return {
            streak: state.lastVisit === yesterday ? state.streak + 1 : 1,
            lastVisit: today,
          };
        }),
      noteRun: (line, success, cwd) =>
        set((state) => ({
          lastRun: { line, success, cwd, seq: (state.lastRun?.seq ?? 0) + 1 },
        })),
      setLessonCursor: (env, cursor) =>
        set((state) => ({ lessonCursor: { ...state.lessonCursor, [env]: cursor } })),
      setGuideOpen: (open) => set({ guideOpen: open }),
      setIntroSeen: () => set({ introSeen: true }),
    }),
    {
      name: "terminal-storage",
      version: 2,
      // lastRun is a live event, not progress: never restore a stale one.
      partialize: ({ lastRun: _lastRun, commandToExecute: _cmd, ...rest }) => rest,
      // Wrapped rather than passed by name: the config object is built while
      // migrateTerminalState is still in its temporal dead zone below.
      migrate: (persisted, version) => migrateTerminalState(persisted, version),
    }
  )
);

/**
 * v0 kept achievements as full objects in this store, and the old hooks kept
 * two more copies in the `terminal-achievements` / `terminal-challenges` keys.
 * Fold whatever a returning user has into the single list of ids, so nobody
 * loses progress on this upgrade.
 *
 * Exported for testing: losing a returning user's unlocked achievements is
 * silent and irreversible, so it is worth pinning down.
 */
export const migrateTerminalState = (
  persisted: unknown,
  version: number
): Record<string, unknown> => {
  const state = (persisted ?? {}) as Record<string, unknown>;
  if (version < 2) {
    // Each environment had its own list. The histories were never used.
    const { linuxProgress, dockerProgress } = state;
    state.progress = { linux: linuxProgress ?? [], docker: dockerProgress ?? [], ...((state.progress as object) ?? {}) };
    for (const key of ["linuxProgress", "dockerProgress", "linuxHistory", "dockerHistory"]) delete state[key];
  }
  if (version >= 1) return state;

  const ids = new Set<string>(
    Array.isArray(state.achievements)
      ? (state.achievements as Achievement[])
          .filter((a) => a && typeof a.id === "string")
          .map((a) => a.id)
      : []
  );
  for (const id of legacyUnlockedIds()) ids.add(id);
  delete state.achievements;

  return {
    ...gamificationDefaults,
    ...state,
    stats: { ...emptyStats(), ...((state.stats as object) ?? {}) },
    unlockedAchievements: [...ids],
    pendingAchievements: [],
  };
};

/**
 * Achievement ids unlocked in the pre-store `terminal-achievements` key. Reads
 * defensively: this runs once, against data written by an older build.
 */
const legacyUnlockedIds = (): string[] => {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem("terminal-achievements");
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((a) => a && typeof a.id === "string" && a.unlocked)
      .map((a) => a.id as string);
  } catch {
    return [];
  }
};

/**
 * Shared tail of every state change that can earn an achievement. Newly
 * unlocked ids go to both the permanent list and the pending queue, which the
 * toast layer drains.
 */
const unlock = (
  state: Pick<
    TerminalState,
    "stats" | "visitedDirectories" | "progress" | "unlockedAchievements" | "pendingAchievements"
  >
): Partial<TerminalState> => {
  const ctx: AchievementContext = {
    stats: state.stats,
    visitedDirectories: state.visitedDirectories.length,
    finished: (Object.keys(LESSONS) as ReadyEnvironmentId[]).filter((env) => LESSONS[env].every((l) => state.progress[env]?.includes(l.id))),
  };
  const earned = newlyUnlocked(ctx, state.unlockedAchievements);
  if (earned.length === 0) return {};

  const ids = earned.map((a) => a.id);
  return {
    unlockedAchievements: [...state.unlockedAchievements, ...ids],
    pendingAchievements: [...state.pendingAchievements, ...ids],
  };
};
