import React from "react";
import { HelpCircle } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { HEADLINE, POINTS, TAGLINE } from "./intro";

const SHORTCUTS = [
  ["Alt G", "Show or hide the guide"],
  ["Tab", "Complete a command or path"],
  ["↑ ↓", "Command history"],
  ["Ctrl R", "Search history"],
  ["Ctrl B  %", "Split the pane side by side"],
  ['Ctrl B  "', "Split the pane top and bottom"],
  ["Ctrl B  c / n", "New window / next window"],
] as const;

export const AboutDialog: React.FC<{ triggerClassName: string }> = ({ triggerClassName }) => (
  <Dialog>
    <DialogTrigger className={triggerClassName} aria-label="About and keyboard shortcuts">
      <HelpCircle className="h-4 w-4" />
    </DialogTrigger>
    <DialogContent className="max-w-lg bg-card">
      <DialogHeader>
        <DialogTitle className="text-lg">{HEADLINE}</DialogTitle>
        <DialogDescription>{TAGLINE}</DialogDescription>
      </DialogHeader>

      <ul className="grid gap-3 mt-1">
        {POINTS.map(([title, text]) => (
          <li key={title} className="text-sm">
            <span className="font-medium">{title}.</span>{" "}
            <span className="text-muted-foreground">{text}</span>
          </li>
        ))}
      </ul>

      <div className="mt-2">
        <h3 className="font-mono text-[11px] uppercase tracking-wider text-faint mb-2">
          Keyboard
        </h3>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          {SHORTCUTS.map(([keys, what]) => (
            <React.Fragment key={keys}>
              <dt>
                <kbd className="font-mono text-[11px] border border-border-strong border-b-2 rounded px-1.5 py-px bg-secondary">
                  {keys}
                </kbd>
              </dt>
              <dd className="text-muted-foreground">{what}</dd>
            </React.Fragment>
          ))}
        </dl>
      </div>
    </DialogContent>
  </Dialog>
);
