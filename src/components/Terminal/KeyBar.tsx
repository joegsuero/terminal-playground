import React from "react";
import { ClipboardPaste } from "lucide-react";
import { useTouch } from "@/hooks/useMediaQuery";
import { PHONE_KEYS } from "./keys";

const keyClass =
  "shrink-0 min-w-[2.625rem] h-10 short:h-9 px-2 rounded-md bg-accent border-b-2 border-border-strong font-mono text-sm font-semibold active:translate-y-px";

interface KeyBarProps {
  onKey: (data: string) => void;
  /** Ctrl was pressed here: it goes with the next key of the keyboard. */
  ctrl: boolean;
  onCtrl: (on: boolean) => void;
  onPaste: (text: string) => void;
}

export const KeyBar: React.FC<KeyBarProps> = ({ onKey, ctrl, onCtrl, onPaste }) => {
  const visible = useTouch();
  if (!visible) return null;

  return (
    <div
      role="toolbar"
      aria-label="Terminal keys"
      className="shrink-0 flex gap-1.5 overflow-x-auto slide-row pl-2 pr-7 py-2 short:py-1.5 bg-secondary border-t"
    >
      {PHONE_KEYS.map((k) => (
        <button
          key={k.label}
          type="button"
          aria-label={k.aria}
          // Keep focus (and the on-screen keyboard) on the terminal.
          onPointerDown={(e) => e.preventDefault()}
          aria-pressed={k.data === "" ? ctrl : undefined}
          onClick={() => (k.data === "" ? onCtrl(!ctrl) : onKey(k.data))}
          className={`${keyClass} ${
            k.mod ? "text-primary" : "text-foreground"
          } ${k.data === "" && ctrl ? "ring-2 ring-primary" : ""}`}
        >
          {k.label}
        </button>
      ))}
      {/* A long press on the terminal offers no Paste. */}
      {navigator.clipboard?.readText && (
        <button
          type="button"
          aria-label="Paste"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => navigator.clipboard.readText().then(onPaste, () => {})}
          className={`${keyClass} inline-flex items-center justify-center gap-1.5 text-primary`}
        >
          <ClipboardPaste className="h-4 w-4" />
          Paste
        </button>
      )}
    </div>
  );
};
