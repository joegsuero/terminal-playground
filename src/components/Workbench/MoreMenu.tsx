import React, { useRef } from "react";
import { EllipsisVertical, HelpCircle, Moon, RotateCcw, Sun } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TerminalSettingsItems } from "./TerminalSettings";

interface MoreMenuProps {
  name: string;
  mode: "light" | "dark";
  onToggleTheme: () => void;
  onReset: () => void;
  onAbout: () => void;
}

const item = "gap-3 py-2.5";

/** What the top bar shows as icons on wider screens, in one menu on a phone. */
export const MoreMenu: React.FC<MoreMenuProps> = ({ name, mode, onToggleTheme, onReset, onAbout }) => {
  // A dialog opens once the menu is gone, or both would fight for the focus.
  const next = useRef<(() => void) | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Settings and help"
        className="inline-flex items-center justify-center h-10 w-10 rounded-md text-muted-foreground"
      >
        <EllipsisVertical className="h-5 w-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-[min(18rem,calc(100vw-1rem))] p-1.5"
        onCloseAutoFocus={(e) => {
          const open = next.current;
          next.current = null;
          if (!open) return;
          e.preventDefault();
          open();
        }}
      >
        <TerminalSettingsItems />
        <DropdownMenuSeparator />
        <DropdownMenuItem className={item} onSelect={onToggleTheme}>
          {mode === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          {mode === "dark" ? "Light theme" : "Dark theme"}
        </DropdownMenuItem>
        <DropdownMenuItem className={item} onSelect={() => (next.current = onReset)}>
          <RotateCcw className="h-4 w-4" />
          Start {name} over
        </DropdownMenuItem>
        <DropdownMenuItem className={item} onSelect={() => (next.current = onAbout)}>
          <HelpCircle className="h-4 w-4" />
          About and help
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
