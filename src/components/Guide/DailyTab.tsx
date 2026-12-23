import React, { useEffect, useRef, useState } from "react";
import { CheckCircle2, Lightbulb } from "lucide-react";
import { cn } from "@/lib/utils";
import { useChallenges } from "@/hooks/useChallenges";
import { useTerminalStore } from "@/store/terminalStore";
import { commandMatches } from "@/lib/lessonCheck";

const DIFFICULTY: Record<string, string> = {
  easy: "text-success border-success/40",
  medium: "text-warning border-warning/40",
  hard: "text-destructive border-destructive/40",
};

/**
 * Today's challenge. Each of its commands is ticked when it runs in the
 * terminal, in any order; the challenge completes when all have run. The
 * commands stay hidden until the learner asks, so it is a puzzle, not a recipe.
 */
export const DailyTab: React.FC = () => {
  const { challenge, completed, completeChallenge, hints, hasMoreHints, showNextHint } =
    useChallenges();
  const streak = useTerminalStore((s) => s.streak);
  const lastRun = useTerminalStore((s) => s.lastRun);

  const [ran, setRan] = useState<Set<number>>(() => new Set());
  const [reveal, setReveal] = useState(false);
  const seenSeq = useRef(lastRun?.seq ?? 0);

  useEffect(() => {
    if (!lastRun || lastRun.seq <= seenSeq.current || completed) return;
    seenSeq.current = lastRun.seq;
    if (!lastRun.success) return;
    const i = challenge.commands.findIndex((c, idx) => !ran.has(idx) && commandMatches(lastRun.line, c));
    if (i === -1) return;
    const next = new Set(ran).add(i);
    setRan(next);
    if (next.size === challenge.commands.length) completeChallenge();
  }, [lastRun, challenge.commands, ran, completed, completeChallenge]);

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-5">
      <header className="flex items-start justify-between gap-3">
        <div>
          <p className="font-mono text-xs text-faint">Today's challenge · Linux</p>
          <h2 className="text-[17px] font-semibold tracking-tight mt-1">{challenge.title}</h2>
        </div>
        <span
          className={cn(
            "font-mono text-[10.5px] uppercase tracking-wider border rounded-full px-2 py-0.5 mt-1",
            DIFFICULTY[challenge.difficulty]
          )}
        >
          {challenge.difficulty}
        </span>
      </header>

      <p className="text-sm">{challenge.description}</p>

      {completed ? (
        <div className="flex gap-3 rounded-lg border border-success/50 bg-success/[0.07] p-3 text-[13px]">
          <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-success" />
          <div>
            <p className="font-medium">Done for today</p>
            <p className="text-muted-foreground">
              A new challenge unlocks tomorrow.{streak > 1 ? ` You're on a ${streak}-day streak.` : ""}
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className="rounded-lg border border-border-strong bg-secondary p-3.5">
            <div className="flex justify-between font-mono text-[11px] font-semibold uppercase tracking-wider text-faint">
              <span>Progress</span>
              <span>
                {ran.size}/{challenge.commands.length} commands
              </span>
            </div>
            <div className="flex gap-1 mt-2.5">
              {challenge.commands.map((_, i) => (
                <span
                  key={i}
                  className={cn("h-1 flex-1 rounded-full", ran.has(i) ? "bg-success" : "bg-accent")}
                />
              ))}
            </div>
            {reveal ? (
              <ol className="mt-3 space-y-1.5">
                {challenge.commands.map((c, i) => (
                  <li
                    key={c}
                    className={cn(
                      "flex gap-2 rounded-md border bg-terminal px-2.5 py-1.5 font-mono text-[13px]",
                      ran.has(i) && "text-success"
                    )}
                  >
                    <span className="select-none text-primary">{ran.has(i) ? "✓" : "$"}</span>
                    <span className="break-all">{c}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-3 text-[12.5px] text-muted-foreground">
                Solve it in the terminal. Each step ticks itself when it runs.
              </p>
            )}
          </div>

          {hints.length > 0 && (
            <ul className="space-y-1.5">
              {hints.map((hint) => (
                <li key={hint} className="flex gap-2 text-[13px] text-muted-foreground">
                  <Lightbulb className="h-3.5 w-3.5 mt-0.5 shrink-0 text-warning" />
                  {hint}
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-2">
            {hasMoreHints && (
              <button
                type="button"
                onClick={showNextHint}
                className="h-8 touch:h-10 px-3 rounded-md border text-[12.5px] text-muted-foreground hover:text-foreground"
              >
                {hints.length === 0 ? "Need a hint?" : "Another hint"}
              </button>
            )}
            {!reveal && (
              <button
                type="button"
                onClick={() => setReveal(true)}
                className="h-8 touch:h-10 px-3 rounded-md border text-[12.5px] text-muted-foreground hover:text-foreground"
              >
                Show solution
              </button>
            )}
            <button
              type="button"
              onClick={completeChallenge}
              className="h-8 touch:h-10 px-3 rounded-md text-[12.5px] text-faint hover:text-foreground"
            >
              I solved it another way
            </button>
          </div>
        </>
      )}
    </div>
  );
};
