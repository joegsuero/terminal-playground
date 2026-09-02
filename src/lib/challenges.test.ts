import { describe, it, expect } from "vitest";
import { DAILY_CHALLENGES, challengeForDay, dayKey } from "./challenges";

describe("dayKey", () => {
  it("formats the local calendar day", () => {
    expect(dayKey(new Date(2026, 8, 1))).toBe("2026-09-01");
  });

  it("zero-pads month and day", () => {
    expect(dayKey(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  it("is stable across times of the same day", () => {
    expect(dayKey(new Date(2026, 8, 1, 0, 0))).toBe(
      dayKey(new Date(2026, 8, 1, 23, 59))
    );
  });
});

describe("challengeForDay", () => {
  it("returns the same challenge for the same day", () => {
    const a = challengeForDay(new Date(2026, 8, 1, 8, 0));
    const b = challengeForDay(new Date(2026, 8, 1, 21, 30));
    expect(a.id).toBe(b.id);
  });

  it("moves on to a different challenge the next day", () => {
    const today = challengeForDay(new Date(2026, 8, 1));
    const tomorrow = challengeForDay(new Date(2026, 8, 2));
    expect(today.id).not.toBe(tomorrow.id);
  });

  it("walks the whole catalogue before repeating", () => {
    const ids = Array.from({ length: DAILY_CHALLENGES.length }, (_, i) =>
      challengeForDay(new Date(2026, 8, 1 + i)).id
    );
    expect(new Set(ids).size).toBe(DAILY_CHALLENGES.length);
  });

  it("cycles back round after the catalogue runs out", () => {
    const first = challengeForDay(new Date(2026, 8, 1));
    const wrapped = challengeForDay(
      new Date(2026, 8, 1 + DAILY_CHALLENGES.length)
    );
    expect(first.id).toBe(wrapped.id);
  });

  it("always returns a real challenge, including for old dates", () => {
    for (const d of [new Date(1970, 0, 1), new Date(1969, 6, 20), new Date(2100, 11, 31)]) {
      expect(DAILY_CHALLENGES).toContain(challengeForDay(d));
    }
  });
});

describe("catalogue", () => {
  it("has unique ids", () => {
    const ids = DAILY_CHALLENGES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives every challenge at least one command and one hint", () => {
    for (const c of DAILY_CHALLENGES) {
      expect(c.commands.length, c.id).toBeGreaterThan(0);
      expect(c.hints.length, c.id).toBeGreaterThan(0);
    }
  });
});
