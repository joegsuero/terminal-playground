/**
 * React view over the achievement state, which lives in the terminal store.
 * The catalogue and the unlock rules are in `@/lib/achievements`; this hook
 * only shapes them for the UI.
 */
import { useMemo } from "react";
import { ACHIEVEMENTS, Achievement } from "@/lib/achievements";
import { useTerminalStore } from "@/store/terminalStore";

export type { Achievement } from "@/lib/achievements";
export { ACHIEVEMENTS } from "@/lib/achievements";

export interface AchievementView extends Achievement {
  unlocked: boolean;
}

export const useAchievements = () => {
  const unlockedIds = useTerminalStore((s) => s.unlockedAchievements);
  const streak = useTerminalStore((s) => s.streak);
  const updateStreak = useTerminalStore((s) => s.updateStreak);

  const achievements: AchievementView[] = useMemo(() => {
    const unlocked = new Set(unlockedIds);
    return ACHIEVEMENTS.map((a) => ({ ...a, unlocked: unlocked.has(a.id) }));
  }, [unlockedIds]);

  const unlockedCount = unlockedIds.length;
  const totalCount = ACHIEVEMENTS.length;

  return {
    achievements,
    streak,
    updateStreak,
    isUnlocked: (id: string) => unlockedIds.includes(id),
    unlockedCount,
    totalCount,
    progressPercentage: totalCount === 0 ? 0 : (unlockedCount / totalCount) * 100,
  };
};
