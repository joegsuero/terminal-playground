import React, { useRef } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { BookOpen, Keyboard, MonitorSmartphone, ShieldCheck } from "lucide-react";
import { HEADLINE, POINTS, TAGLINE } from "./intro";

/** The three points that answer "what is this?", "can I break it?", "how do I start?". */
const ICONS = [MonitorSmartphone, ShieldCheck, Keyboard];
const WELCOME_POINTS = POINTS.slice(0, 3);

export type WelcomeChoice = "type" | "lesson";

interface WelcomeDialogProps {
  open: boolean;
  /** Closing by Esc or by clicking outside counts as "type". */
  onChoose: (choice: WelcomeChoice) => void;
  /** Runs after the close animation, when focus can safely move. */
  onClosed: (choice: WelcomeChoice) => void;
}

/**
 * First-visit welcome. Small on purpose: the terminal stays visible behind a
 * light blur, there is one screen, and Enter goes straight to typing. On
 * phones it docks to the bottom like the guide sheet.
 */
export const WelcomeDialog: React.FC<WelcomeDialogProps> = ({ open, onChoose, onClosed }) => {
  const primaryRef = useRef<HTMLButtonElement>(null);
  const choice = useRef<WelcomeChoice>("type");

  const choose = (c: WelcomeChoice) => {
    choice.current = c;
    onChoose(c);
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && choose("type")}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-background/35 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            primaryRef.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            // Radix would return focus to the opener; there is none.
            e.preventDefault();
            onClosed(choice.current);
          }}
          className={[
            "fixed z-50 bg-card border-border-strong shadow-2xl outline-none overflow-y-auto overscroll-contain max-h-[calc(100dvh-1.5rem)]",
            "duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
            // Phones: a sheet docked to the bottom.
            "inset-x-0 bottom-0 rounded-t-2xl border-t px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]",
            "data-[state=open]:slide-in-from-bottom-8",
            // Larger screens: a compact card in the middle.
            "sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2",
            "sm:w-[min(480px,calc(100vw-2rem))] sm:rounded-xl sm:border sm:p-7 short:!p-5",
            "sm:data-[state=open]:slide-in-from-bottom-0 sm:data-[state=open]:zoom-in-95 sm:data-[state=closed]:zoom-out-95",
          ].join(" ")}
        >
          <div className="flex items-center gap-2 font-mono text-xs text-faint">
            <span
              aria-hidden
              className="grid place-items-center h-5 w-5 rounded bg-primary text-primary-foreground text-[10px] font-extrabold"
            >
              &gt;_
            </span>
            terminal-playground
          </div>

          <DialogPrimitive.Title className="mt-4 text-[22px] leading-tight font-semibold tracking-tight">
            {HEADLINE}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description
            className="mt-2 text-[14px] text-muted-foreground"
          >
            {TAGLINE}
          </DialogPrimitive.Description>

          <ul className="mt-5 short:mt-4 space-y-3.5 short:space-y-2.5">
            {WELCOME_POINTS.map(([title, text], i) => {
              const Icon = ICONS[i];
              return (
                <li key={title} className="flex gap-3">
                  <span className="grid place-items-center h-8 w-8 shrink-0 rounded-lg bg-secondary border text-primary">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="text-[13.5px] leading-snug">
                    <span className="block font-medium">{title}</span>
                    <span className="block text-muted-foreground">{text}</span>
                  </span>
                </li>
              );
            })}
          </ul>

          <div className="mt-6 short:mt-4 flex flex-col-reverse sm:flex-row sm:items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => choose("lesson")}
              className="inline-flex items-center justify-center gap-2 h-10 touch:h-11 px-3 rounded-lg text-[13.5px] text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
            >
              <BookOpen className="h-4 w-4" />
              Follow the first lesson
            </button>
            <div className="hidden sm:block flex-1" />
            <button
              ref={primaryRef}
              type="button"
              onClick={() => choose("type")}
              className="inline-flex items-center justify-center gap-2.5 h-10 touch:h-12 sm:touch:h-11 px-4 rounded-lg bg-primary text-primary-foreground text-[13.5px] font-semibold hover:brightness-110 transition"
            >
              Start typing
              <kbd className="touch:hidden font-mono text-[11px] font-medium rounded px-1.5 py-px bg-primary-foreground/15">
                ↵
              </kbd>
            </button>
          </div>

          <p className="mt-4 short:mt-2 text-center sm:text-left text-xs text-faint">
            You can read this again from the <span className="font-mono">?</span> button.
          </p>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};
