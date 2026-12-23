import React, { useEffect, useRef } from "react";
import { EDITING_KEYS, PANE_KEYS } from "./keys";
import { useTouch } from "@/hooks/useMediaQuery";

const Keys: React.FC<{ title: string; rows: [string, string][] }> = ({ title, rows }) => (
  <section>
    <h3 className="text-primary font-semibold mb-1.5">{title}</h3>
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      {rows.map(([keys, what]) => (
        <React.Fragment key={keys}>
          <dt className="text-foreground whitespace-pre">{keys}</dt>
          <dd className="text-muted-foreground">{what}</dd>
        </React.Fragment>
      ))}
    </dl>
  </section>
);

/** Ctrl+B ?: every key, over the panes. Any key closes it. */
export const KeyHelp: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const box = useRef<HTMLDivElement>(null);
  const touch = useTouch();
  useEffect(() => box.current?.focus(), []);
  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Keyboard shortcuts"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
        e.preventDefault();
        onClose();
      }}
      onClick={onClose}
      className="absolute inset-0 z-10 overflow-y-auto bg-terminal p-4 font-mono text-[13px] outline-none"
    >
      <div className="grid gap-5 md:grid-cols-2 max-w-4xl">
        <Keys title="Typing" rows={EDITING_KEYS} />
        <Keys title="Panes and windows: Ctrl B, then" rows={PANE_KEYS} />
      </div>
      <p className="mt-5 text-faint">{touch ? "Tap to go back." : "Press any key to go back."}</p>
    </div>
  );
};
