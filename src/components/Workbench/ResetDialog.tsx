import React from "react";
import { RotateCcw } from "lucide-react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { focusTerminal } from "@/components/Terminal/focusTerminal";

const WHAT: Record<string, string> = {
  Linux: "files, users and settings",
  Docker: "containers, images, volumes and networks",
  Git: "files, repositories and settings",
  Kubernetes: "files, and everything you put in the cluster",
  SQL: "files, and every database",
};

const button = "inline-flex items-center justify-center h-9 touch:h-11 px-4 rounded-md text-sm font-medium transition-colors";

/** Puts one environment back to how it was on the first visit, after asking. */
export const ResetDialog: React.FC<{
  name: string;
  onReset: () => void;
  /** Left out where a menu opens it. */
  triggerClassName?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}> = ({ name, onReset, triggerClassName, open, onOpenChange }) => {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {triggerClassName && (
        <DialogTrigger className={triggerClassName} aria-label={`Start ${name} over`} title={`Start ${name} over`}>
          <RotateCcw className="h-4 w-4" />
        </DialogTrigger>
      )}
      <DialogContent
        className="max-w-md bg-card"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          focusTerminal();
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-lg">Start {name} over?</DialogTitle>
          <DialogDescription>
            Your {WHAT[name] ?? "changes"} here will be deleted and the terminal goes back to how it was on your first
            visit. Your lessons and achievements stay.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-2">
          <DialogClose className={`${button} border hover:bg-accent`}>Cancel</DialogClose>
          <button
            type="button"
            className={`${button} bg-destructive text-destructive-foreground hover:bg-destructive/90`}
            onClick={() => {
              onReset();
              onOpenChange(false);
            }}
          >
            Start over
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
