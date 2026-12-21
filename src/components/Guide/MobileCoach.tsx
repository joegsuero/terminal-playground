import React from "react";
import { ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LessonRunner } from "@/hooks/useLessonRunner";

/**
 * The guide folded into one line under the terminal on narrow screens: the
 * current step and its command. Tapping it opens the full guide as a sheet.
 */
export const MobileCoach: React.FC<{ runner: LessonRunner; onOpen: () => void }> = ({
  runner,
  onOpen,
}) => {
  const done = runner.stepState.kind === "done";
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "shrink-0 w-full text-left rounded-lg border px-3.5 py-2.5 transition-colors",
        done ? "border-success/50 bg-success/[0.07]" : "bg-card"
      )}
    >
      <span className="flex justify-between font-mono text-[10.5px] font-semibold uppercase tracking-wider text-faint">
        <span>
          Lesson {runner.lessonIndex + 1} · step {runner.step + 1}/{runner.totalSteps}
        </span>
        <span className="flex items-center gap-1">
          {done ? <span className="text-success">✓ done</span> : "guide"}
          <ChevronUp className="h-3 w-3" />
        </span>
      </span>
      <span className="block text-[13.5px] mt-1 truncate">
        {runner.lesson.commandExplanations[runner.step]}{" "}
        <code className="font-mono text-primary">{runner.expected}</code>
      </span>
    </button>
  );
};
