import React from "react";
import { ChevronRight, HelpCircle } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { EDITING_KEYS, PANE_KEYS, TOUCH_KEYS } from "@/components/Terminal/keys";
import { useTouch } from "@/hooks/useMediaQuery";
import { cn } from "@/lib/utils";
import { HEADLINE, POINTS, TAGLINE } from "./intro";

const SHORTCUTS: [string, string][] = [
  ["Alt G", "Show or hide the guide"],
  ...EDITING_KEYS,
  ...PANE_KEYS.map(([keys, what]): [string, string] => [`Ctrl B  ${keys}`, what]),
];

const heading = "font-mono text-[11px] uppercase tracking-wider text-faint";

const Keys: React.FC<{ rows: [string, string][]; className?: string }> = ({ rows, className }) => (
  <dl className={cn("grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm", className)}>
    {rows.map(([keys, what]) => (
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
);

interface AboutDialogProps {
  /** With no trigger of its own, `open` says when it shows. */
  triggerClassName?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export const AboutDialog: React.FC<AboutDialogProps> = ({ triggerClassName, open, onOpenChange }) => {
  const touch = useTouch();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {triggerClassName && (
        <DialogTrigger className={triggerClassName} aria-label="About and keyboard shortcuts">
          <HelpCircle className="h-4 w-4" />
        </DialogTrigger>
      )}
      <DialogContent className="max-w-lg bg-card">
        <DialogHeader>
          <DialogTitle className="text-lg leading-tight">{HEADLINE}</DialogTitle>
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

        {touch ? (
          <div className="mt-2">
            <h3 className={cn(heading, "mb-2")}>On a touch screen</h3>
            <p className="text-sm text-muted-foreground mb-3">
              Tap the terminal to open the keyboard. The keys it lacks are in the row under the terminal; slide it for more.
            </p>
            <Keys rows={TOUCH_KEYS} />
            {/* The list is long and only of use with a keyboard. */}
            <details className="group mt-3 border-t">
              <summary className="flex items-center gap-1.5 h-11 text-sm text-muted-foreground cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                <ChevronRight className="h-4 w-4 transition-transform group-open:rotate-90" />
                Shortcuts for a real keyboard
              </summary>
              <Keys rows={SHORTCUTS} />
            </details>
          </div>
        ) : (
          <div className="mt-2">
            <h3 className={cn(heading, "mb-2")}>Keyboard</h3>
            <Keys rows={SHORTCUTS} className="max-h-[38dvh] overflow-y-auto scroll-quiet" />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
