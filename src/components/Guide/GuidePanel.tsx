import React, { useState } from "react";
import { SquareTerminal } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LessonRunner } from "@/hooks/useLessonRunner";
import { useAchievements } from "@/hooks/useAchievements";
import { useTerminalStore } from "@/store/terminalStore";
import { dayKey } from "@/lib/challenges";
import { LearnTab } from "./LearnTab";
import { DailyTab } from "./DailyTab";
import { ProgressTab } from "./ProgressTab";

type Tab = "learn" | "daily" | "progress";

/** The guide beside the terminal: lessons, today's challenge and progress. */
export const GuidePanel: React.FC<{
  runner: LessonRunner;
  /** Go back to the terminal, where the guide covers it. */
  onType?: () => void;
}> = ({ runner, onType }) => {
  const [tab, setTab] = useState<Tab>("learn");
  const { unlockedCount, totalCount } = useAchievements();
  const dailyDone = useTerminalStore((s) => s.completedChallenges.includes(dayKey()));

  const tabs: { id: Tab; label: string; meta?: string }[] = [
    {
      id: "learn",
      label: "Learn",
      meta: `${runner.completedIds.length}/${runner.lessons.length}`,
    },
    { id: "daily", label: "Daily", meta: dailyDone ? "✓" : "•" },
    { id: "progress", label: "Progress", meta: `${unlockedCount}/${totalCount}` },
  ];

  return (
    <div className="flex flex-col min-h-0 h-full">
      <div role="tablist" aria-label="Guide sections" className="flex gap-0.5 px-3 h-11 touch:h-12 shrink-0 border-b">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "flex items-center gap-1.5 px-2.5 text-[13px] border-b-2 -mb-px transition-colors",
              tab === t.id
                ? "text-foreground border-primary"
                : "text-muted-foreground border-transparent hover:text-foreground"
            )}
          >
            {t.label}
            {t.meta && (
              <span
                className={cn(
                  "font-mono text-[10.5px]",
                  t.id === "daily" && !dailyDone ? "text-warning" : "text-faint"
                )}
              >
                {t.meta}
              </span>
            )}
          </button>
        ))}
      </div>

      <div role="tabpanel" className="flex-1 min-h-0 overflow-y-auto overscroll-contain scroll-quiet">
        {tab === "learn" && <LearnTab runner={runner} />}
        {tab === "daily" && <DailyTab />}
        {tab === "progress" && <ProgressTab />}
      </div>

      {onType && tab !== "progress" && (
        <div className="shrink-0 border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] short:py-2">
          <button
            type="button"
            onClick={onType}
            className="w-full inline-flex items-center justify-center gap-2 h-11 short:h-10 rounded-lg bg-primary text-primary-foreground text-sm font-semibold"
          >
            <SquareTerminal className="h-4 w-4" />
            Type it in the terminal
          </button>
        </div>
      )}
    </div>
  );
};
