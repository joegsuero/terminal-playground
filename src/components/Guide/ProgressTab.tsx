import React from "react";
import { cn } from "@/lib/utils";
import { ENVIRONMENTS, isReady } from "@/lib/environments";
import { useAchievements } from "@/hooks/useAchievements";
import { useTerminalStore } from "@/store/terminalStore";
import { LESSONS } from "@/data/lessons";

/** Lessons per environment, the numbers behind the achievements, and badges. */
export const ProgressTab: React.FC = () => {
  const { achievements, unlockedCount, totalCount, streak } = useAchievements();
  const done = useTerminalStore((s) => s.progress);
  const commands = useTerminalStore((s) => s.stats.commandsExecuted);
  const challenges = useTerminalStore((s) => s.completedChallenges.length);

  const stats = [
    { label: "Commands run", value: commands },
    { label: "Day streak", value: streak },
    { label: "Daily challenges", value: challenges },
  ];

  return (
    <div className="flex flex-col gap-6 p-4 sm:p-5">
      <section>
        <h3 className="font-mono text-[11px] uppercase tracking-wider text-faint mb-2.5">Lessons</h3>
        <ul className="space-y-3">
          {ENVIRONMENTS.map((e) => {
            const total = isReady(e.id) ? LESSONS[e.id].length : 0;
            const n = isReady(e.id) ? done[e.id]?.length ?? 0 : 0;
            return (
              <li key={e.id} className={cn(e.status === "soon" && "opacity-60")}>
                <div className="flex justify-between text-[13px] mb-1.5">
                  <span>{e.name}</span>
                  <span className="font-mono text-xs text-faint">
                    {e.status === "soon" ? "coming soon" : `${n}/${total}`}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-accent overflow-hidden">
                  {total ? (
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${(n / total) * 100}%`,
                        background: `hsl(${e.accent.dark.hsl})`,
                      }}
                    />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="grid grid-cols-3 gap-2">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg border bg-secondary px-3 py-2.5">
            <div className="text-lg font-semibold tabular-nums">{s.value}</div>
            <div className="text-[11.5px] text-muted-foreground leading-tight">{s.label}</div>
          </div>
        ))}
      </section>

      <section>
        <h3 className="font-mono text-[11px] uppercase tracking-wider text-faint mb-2.5">
          Achievements · {unlockedCount}/{totalCount}
        </h3>
        <ul className="space-y-1">
          {achievements.map((a) => (
            <li
              key={a.id}
              className={cn(
                "flex items-center gap-3 rounded-md px-2 py-1.5",
                a.unlocked ? "" : "opacity-50"
              )}
            >
              <span aria-hidden className={cn("text-lg leading-none", !a.unlocked && "grayscale")}>
                {a.icon}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium">{a.title}</span>
                <span className="block text-xs text-muted-foreground">{a.description}</span>
              </span>
              <span className="font-mono text-[11px] text-faint">{a.unlocked ? "✓" : "locked"}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};
