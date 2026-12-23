import React from "react";
import { ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LessonRunner } from "@/hooks/useLessonRunner";

/**
 * The guide in short on narrow screens: the current step and its command.
 * Tapping it opens the full guide as a sheet. Compact, with the keyboard open
 * or the phone on its side, only the command is left.
 */
export const MobileCoach: React.FC<{ runner: LessonRunner; onOpen: () => void; compact: boolean }> = ({
  runner,
  onOpen,
  compact,
}) => {
  const done = runner.stepState.kind === "done";
  const command = (
    <code className="min-w-0 flex gap-2 font-mono text-[13px]">
      <span aria-hidden className="text-primary select-none">
        $
      </span>
      <span className={cn("text-primary", compact ? "truncate" : "break-all line-clamp-2")}>{runner.expected}</span>
    </code>
  );
  const frame = cn(
    "shrink-0 w-full text-left border-t sm:border sm:rounded-lg transition-colors typing:order-first typing:border-t-0 typing:border-b",
    done ? "border-success/50 bg-success/[0.07]" : "bg-card"
  );
  const step = `${runner.step + 1}/${runner.totalSteps}`;

  if (compact) {
    return (
      <button type="button" onClick={onOpen} aria-label={`Open the guide. Step ${step}: ${runner.expected}`} className={cn(frame, "flex items-center gap-2.5 h-10 px-3.5")}>
        <span className={cn("font-mono text-[11px]", done ? "text-success" : "text-muted-foreground")}>{done ? "✓" : step}</span>
        <span className="flex-1 min-w-0">{command}</span>
        <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>
    );
  }
  return (
    <button type="button" onClick={onOpen} className={cn(frame, "px-3.5 py-2.5")}>
      <span className="flex justify-between text-xs text-muted-foreground">
        <span>
          Lesson {runner.lessonIndex + 1} · Step {step}
        </span>
        <span className="flex items-center gap-1">
          {done ? <span className="text-success">✓ Done</span> : "Guide"}
          <ChevronUp className="h-3.5 w-3.5" />
        </span>
      </span>
      <span className="block text-[13.5px] leading-snug mt-1 mb-1.5 line-clamp-2">
        {runner.lesson.commandExplanations[runner.step]}
      </span>
      {command}
    </button>
  );
};
