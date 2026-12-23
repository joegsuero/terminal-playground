import { useEffect } from "react";
import { toast } from "sonner";
import { ACHIEVEMENTS_BY_ID } from "@/lib/achievements";
import { useTerminalStore } from "@/store/terminalStore";

/**
 * Drains the store's queue of freshly unlocked achievements into toasts.
 * Renders nothing; mount it once, next to the Sonner <Toaster />.
 */
export const AchievementToaster = () => {
  const pending = useTerminalStore((s) => s.pendingAchievements);
  const acknowledge = useTerminalStore((s) => s.acknowledgeAchievements);

  useEffect(() => {
    if (pending.length === 0) return;

    pending.forEach((id, i) => {
      const achievement = ACHIEVEMENTS_BY_ID[id];
      if (!achievement) return;
      // Stagger so several unlocking at once do not land on top of each other.
      setTimeout(() => {
        toast(`${achievement.icon}  Achievement unlocked`, {
          description: `${achievement.title} — ${achievement.description}`,
          // Over the terminal on a phone, so not for long.
          duration: window.matchMedia("(pointer: coarse)").matches ? 3000 : 5000,
        });
      }, i * 600);
    });

    acknowledge();
  }, [pending, acknowledge]);

  return null;
};
