import React from "react";
import { BookOpen } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The nudge for a first visit on narrow screens. It takes the place of the
 * guide's line under the terminal instead of floating over it, so it covers
 * neither the prompt nor the keys, and it stays until the first command has
 * run: the command can still be read while it is being typed.
 */
export const FirstRunCard: React.FC<{ command: string; onOpenGuide: () => void; compact: boolean }> = ({
  command,
  onOpenGuide,
  compact,
}) => (
  <section
    aria-label="First steps"
    className={cn(
      "shrink-0 border-t sm:border sm:rounded-lg bg-card px-3.5 typing:order-first typing:border-t-0 typing:border-b",
      compact ? "flex items-center gap-2 h-10" : "pt-1.5 pb-3.5"
    )}
  >
    <div className={compact ? "contents" : "flex items-center justify-between gap-2"}>
      <p className={cn("shrink-0 text-[13.5px]", compact && "text-muted-foreground")}>
        {compact ? (
          "Type"
        ) : (
          <>
            <span className="font-semibold">New here?</span>{" "}
            <span className="text-muted-foreground">Type this and press Enter.</span>
          </>
        )}
      </p>
      <button
        type="button"
        onClick={onOpenGuide}
        className={cn(
          "shrink-0 inline-flex items-center gap-1.5 h-10 -mr-2 px-2 rounded-md text-[13px] font-medium text-primary",
          compact && "order-last"
        )}
      >
        <BookOpen className="h-4 w-4" />
        Lessons
      </button>
    </div>
    <code
      className={cn(
        "flex gap-2 font-mono text-[13px]",
        compact ? "flex-1 min-w-0" : "rounded-md border bg-terminal px-3 py-2"
      )}
    >
      <span aria-hidden className="text-primary select-none">
        $
      </span>
      <span className={compact ? "truncate" : "break-all"}>{command}</span>
    </code>
  </section>
);
