import React from "react";

/**
 * A one-time nudge for a first visit, floating over the bottom of the
 * terminal. The workbench removes it at the first keystroke.
 */
export const FirstRunHint: React.FC<{ command: string; onOpenGuide: () => void }> = ({
  command,
  onOpenGuide,
}) => (
  <div className="pointer-events-none absolute inset-x-0 bottom-10 flex justify-center px-4">
    <p className="pointer-events-auto flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-full border border-border-strong bg-secondary/95 backdrop-blur px-4 py-2 text-[13px] text-muted-foreground shadow-lg">
      New here? Type
      <code className="font-mono font-semibold text-primary">{command}</code>
      and press
      <kbd className="font-mono text-[11px] border border-border-strong border-b-2 rounded px-1.5">
        Enter
      </kbd>
      <span className="text-faint">·</span>
      <button
        type="button"
        onClick={onOpenGuide}
        className="font-medium text-foreground underline-offset-4 hover:underline"
      >
        or follow a lesson
      </button>
    </p>
  </div>
);
