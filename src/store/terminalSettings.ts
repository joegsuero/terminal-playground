import { create } from "zustand";
import { persist } from "zustand/middleware";

export const TEXT_SIZES = { min: 10, max: 24 };

export interface TerminalSettings {
  fontSize: number;
  /** Show in grey how the last command that began like this one went on. */
  suggestions: boolean;
  blink: boolean;
  /** xterm keeps a copy of the text that screen readers can read. */
  screenReader: boolean;
}

const narrow = () => typeof window !== "undefined" && window.innerWidth < 640;
const calm = () => typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

export const useTerminalSettings = create<TerminalSettings & { set: (change: Partial<TerminalSettings>) => void }>()(
  persist(
    (set) => ({
      fontSize: narrow() ? 13 : 14,
      suggestions: true,
      blink: !calm(),
      screenReader: false,
      set: (change) => set(change),
    }),
    { name: "terminal-settings", version: 1 }
  )
);
