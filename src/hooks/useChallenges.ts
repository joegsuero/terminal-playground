/**
 * React view over the daily challenge. The catalogue and the day-to-challenge
 * mapping are in `@/lib/challenges`; completion state lives in the terminal
 * store. Hint progression is view state and stays local.
 */
import { useCallback, useMemo, useState } from "react";
import { Challenge, challengeForDay, dayKey } from "@/lib/challenges";
import { useTerminalStore } from "@/store/terminalStore";

export type { Challenge } from "@/lib/challenges";
export { DAILY_CHALLENGES } from "@/lib/challenges";

export const useChallenges = () => {
  const completedChallenges = useTerminalStore((s) => s.completedChallenges);
  const completeChallengeInStore = useTerminalStore((s) => s.completeChallenge);

  // Resolved once per mount: a session crossing midnight keeps today's puzzle.
  const today = useMemo(() => dayKey(), []);
  const challenge: Challenge = useMemo(() => challengeForDay(new Date()), []);

  const [revealedHints, setRevealedHints] = useState(0);

  const completed = completedChallenges.includes(today);

  const showNextHint = useCallback(() => {
    setRevealedHints((n) => Math.min(n + 1, challenge.hints.length));
  }, [challenge.hints.length]);

  const completeChallenge = useCallback(
    () => completeChallengeInStore(today),
    [completeChallengeInStore, today]
  );

  return {
    challenge,
    today,
    completed,
    completeChallenge,
    hints: challenge.hints.slice(0, revealedHints),
    hasMoreHints: revealedHints < challenge.hints.length,
    showNextHint,
    completedCount: completedChallenges.length,
  };
};
