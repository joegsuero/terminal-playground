import React from "react";
import { BookOpen } from "lucide-react";

/**
 * The nudge for a first visit on narrow screens. It takes the place of the
 * guide's line under the terminal instead of floating over it, so it covers
 * neither the prompt nor the keys, and it stays until the first command has
 * run: the command can still be read while it is being typed.
 */
export const FirstRunCard: React.FC<{ command: string; onOpenGuide: () => void }> = ({ command, onOpenGuide }) => (
  <section aria-label="First steps" className="shrink-0 rounded-lg border bg-card px-3.5 pt-1.5 pb-3.5">
    <div className="flex items-center justify-between gap-2">
      <p className="text-[13.5px]">
        <span className="font-semibold">New here?</span>{" "}
        <span className="text-muted-foreground">Type this and press Enter.</span>
      </p>
      <button
        type="button"
        onClick={onOpenGuide}
        className="shrink-0 inline-flex items-center gap-1.5 h-10 -mr-2 px-2 rounded-md text-[13px] font-medium text-primary"
      >
        <BookOpen className="h-4 w-4" />
        Lessons
      </button>
    </div>
    <code className="flex gap-2 rounded-md border bg-terminal px-3 py-2 font-mono text-[13px]">
      <span aria-hidden className="text-primary select-none">
        $
      </span>
      <span className="break-all">{command}</span>
    </code>
  </section>
);
