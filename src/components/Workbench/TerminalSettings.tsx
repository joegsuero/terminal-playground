import React from "react";
import { Minus, Plus, SlidersHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TEXT_SIZES, useTerminalSettings } from "@/store/terminalSettings";

const sizeBtn =
  "grid place-items-center h-7 w-7 rounded border border-border-strong hover:bg-accent disabled:opacity-40 disabled:hover:bg-transparent";

/** How the terminal looks and helps: text size, suggestions, screen readers. */
export const TerminalSettings: React.FC<{ triggerClassName: string }> = ({ triggerClassName }) => {
  const { fontSize, suggestions, screenReader, blink, set } = useTerminalSettings();
  const keepOpen = (e: Event) => e.preventDefault();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={triggerClassName} aria-label="Terminal settings">
        <SlidersHorizontal className="h-4 w-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>Terminal</DropdownMenuLabel>
        <div className="flex items-center gap-2 px-2 py-1.5 text-sm" role="group" aria-label="Text size">
          <span className="flex-1">Text size</span>
          <button type="button" className={sizeBtn} aria-label="Smaller text" disabled={fontSize <= TEXT_SIZES.min} onClick={() => set({ fontSize: fontSize - 1 })}>
            <Minus className="h-3.5 w-3.5" />
          </button>
          <span className="w-7 text-center font-mono text-xs" aria-live="polite">
            {fontSize}
          </span>
          <button type="button" className={sizeBtn} aria-label="Bigger text" disabled={fontSize >= TEXT_SIZES.max} onClick={() => set({ fontSize: fontSize + 1 })}>
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem checked={suggestions} onSelect={keepOpen} onCheckedChange={(on) => set({ suggestions: on })}>
          Suggest from history
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={blink} onSelect={keepOpen} onCheckedChange={(on) => set({ blink: on })}>
          Blinking cursor
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={screenReader} onSelect={keepOpen} onCheckedChange={(on) => set({ screenReader: on })}>
          Screen reader support
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
