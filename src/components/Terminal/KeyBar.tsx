import React, { useEffect, useState } from "react";

/**
 * Keys a phone keyboard does not have, or hides behind long presses, but a
 * shell needs all the time. Shown only on touch screens, under the terminal.
 */
const KEYS: { label: string; data: string; aria: string; mod?: boolean }[] = [
  { label: "Tab", data: "\t", aria: "Tab (complete)", mod: true },
  { label: "Ctrl", data: "", aria: "Control, for the next key", mod: true },
  { label: "Esc", data: "\x1b", aria: "Escape", mod: true },
  { label: "^C", data: "\x03", aria: "Control C (cancel)", mod: true },
  { label: "↑", data: "\x1b[A", aria: "Previous command" },
  { label: "↓", data: "\x1b[B", aria: "Next command" },
  { label: "←", data: "\x1b[D", aria: "Cursor left" },
  { label: "→", data: "\x1b[C", aria: "Cursor right" },
  { label: "|", data: "|", aria: "Pipe" },
  { label: "-", data: "-", aria: "Dash" },
  { label: "/", data: "/", aria: "Slash" },
  { label: "~", data: "~", aria: "Tilde" },
  { label: "$", data: "$", aria: "Dollar" },
  { label: ">", data: ">", aria: "Redirect" },
  { label: "&", data: "&", aria: "Ampersand" },
  { label: "*", data: "*", aria: "Asterisk" },
  { label: "'", data: "'", aria: "Quote" },
  { label: '"', data: '"', aria: "Double quote" },
];

const coarsePointer = () =>
  typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

interface KeyBarProps {
  onKey: (data: string) => void;
  /** Ctrl was pressed here: it goes with the next key of the keyboard. */
  ctrl: boolean;
  onCtrl: (on: boolean) => void;
}

export const KeyBar: React.FC<KeyBarProps> = ({ onKey, ctrl, onCtrl }) => {
  const [visible, setVisible] = useState(coarsePointer);

  useEffect(() => {
    const mql = window.matchMedia("(pointer: coarse)");
    const update = () => setVisible(mql.matches);
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, []);

  if (!visible) return null;

  return (
    <div
      role="toolbar"
      aria-label="Terminal keys"
      className="flex gap-1.5 overflow-x-auto scroll-quiet px-2 py-2 bg-secondary border-t"
    >
      {KEYS.map((k) => (
        <button
          key={k.label}
          type="button"
          aria-label={k.aria}
          // Keep focus (and the on-screen keyboard) on the terminal.
          onPointerDown={(e) => e.preventDefault()}
          aria-pressed={k.data === "" ? ctrl : undefined}
          onClick={() => (k.data === "" ? onCtrl(!ctrl) : onKey(k.data))}
          className={`shrink-0 min-w-[2.75rem] h-10 px-2 rounded-md bg-accent border-b-2 border-border-strong font-mono text-sm font-semibold active:translate-y-px ${
            k.mod ? "text-primary" : "text-foreground"
          } ${k.data === "" && ctrl ? "ring-2 ring-primary" : ""}`}
        >
          {k.label}
        </button>
      ))}
    </div>
  );
};
