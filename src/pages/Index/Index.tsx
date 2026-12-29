import React, { Suspense, useCallback, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { useTheme } from "next-themes";
import { TopBar } from "@/components/Workbench/TopBar";
import { FirstRunHint } from "@/components/Workbench/FirstRunHint";
import { FirstRunCard } from "@/components/Workbench/FirstRunCard";
import { WelcomeDialog, WelcomeChoice } from "@/components/Workbench/WelcomeDialog";
import { focusTerminal } from "@/components/Terminal/focusTerminal";
import { GuidePanel } from "@/components/Guide/GuidePanel";
import { MobileCoach } from "@/components/Guide/MobileCoach";
import { TERMINALS } from "@/components/Terminal/terminals";
import { TerminalBoundary } from "@/components/Terminal/TerminalBoundary";
import { clearSaved, STORAGE_KEYS } from "@/components/Terminal/storage";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ENVIRONMENTS_BY_ID, ReadyEnvironmentId, isReady } from "@/lib/environments";
import { useLessonRunner } from "@/hooks/useLessonRunner";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useVisibleHeight } from "@/hooks/useVisibleHeight";
import { LESSONS } from "@/data/lessons";
import { useTerminalStore } from "@/store/terminalStore";

const ENV_KEY = "tp-environment";

const initialEnv = (): ReadyEnvironmentId => {
  const stored = typeof localStorage !== "undefined" ? localStorage.getItem(ENV_KEY) : null;
  return stored && isReady(stored) ? stored : "linux";
};

/**
 * The workbench: environment tabs on top, the terminal filling the screen, and
 * the guide beside it (a panel on wide screens, a sheet on narrow ones). There
 * is no page scroll; the terminal is the first thing that takes the keyboard.
 */
const Index = () => {
  const [env, setEnv] = useState<ReadyEnvironmentId>(initialEnv);
  const { resolvedTheme } = useTheme();
  const themeMode = resolvedTheme === "light" ? "light" : "dark";
  const accent = ENVIRONMENTS_BY_ID[env].accent[themeMode];

  const updateStreak = useTerminalStore((s) => s.updateStreak);
  useEffect(() => updateStreak(), [updateStreak]);

  // The active environment's accent drives --primary / --ring everywhere,
  // including portals (sheets, dialogs, toasts), so it is set on <html>.
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--primary", accent.hsl);
    root.style.setProperty("--ring", accent.hsl);
    root.dataset.env = env;
  }, [accent.hsl, env]);

  const changeEnv = useCallback((next: ReadyEnvironmentId) => {
    setEnv(next);
    try {
      localStorage.setItem(ENV_KEY, next);
    } catch {
      /* private mode */
    }
  }, []);

  // Starting over forgets what was saved and mounts a new terminal.
  const [generation, setGeneration] = useState(0);
  const resetEnv = useCallback(() => {
    clearSaved(STORAGE_KEYS[env]);
    setGeneration((n) => n + 1);
  }, [env]);

  // ---- Guide visibility ----------------------------------------------------
  const wide = useMediaQuery("(min-width: 1024px)");
  const guidePref = useTerminalStore((s) => s.guideOpen);
  const setGuidePref = useTerminalStore((s) => s.setGuideOpen);
  const commandsRun = useTerminalStore((s) => s.stats.commandsExecuted);
  // First visit: the terminal alone. Later visits: the guide open by default.
  // Decided once on load, so the panel never jumps in while someone types.
  const [returning] = useState(() => commandsRun > 0);
  const guideOpenWide = guidePref ?? returning;
  const [sheetOpen, setSheetOpen] = useState(false);
  const guideVisible = wide ? guideOpenWide : sheetOpen;

  const toggleGuide = useCallback(() => {
    if (wide) setGuidePref(!guideOpenWide);
    else setSheetOpen((o) => !o);
  }, [wide, guideOpenWide, setGuidePref]);

  // Alt+G toggles the guide. Captured before xterm sees it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyG") {
        e.preventDefault();
        e.stopPropagation();
        toggleGuide();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [toggleGuide]);

  // ---- First visit: welcome, then the hint ---------------------------------
  const introSeen = useTerminalStore((s) => s.introSeen);
  const setIntroSeen = useTerminalStore((s) => s.setIntroSeen);
  // Only for people who have never run a command: returning users from before
  // the welcome existed already know what this is.
  const [welcomeOpen, setWelcomeOpen] = useState(() => !introSeen && commandsRun === 0);

  const chooseWelcome = useCallback(
    (choice: WelcomeChoice) => {
      setWelcomeOpen(false);
      setIntroSeen();
      if (choice === "lesson") {
        if (wide) setGuidePref(true);
        else setSheetOpen(true);
      }
    },
    [wide, setGuidePref, setIntroSeen]
  );

  const welcomeClosed = useCallback(
    (choice: WelcomeChoice) => {
      // On phones the lesson path opens the guide sheet; leave the keyboard down.
      if (choice === "type" || wide) focusTerminal();
    },
    [wide]
  );

  const [typed, setTyped] = useState(false);
  const onInput = useCallback(() => setTyped(true), []);
  // Wide screens: it floats over the terminal until the first key. Narrow ones
  // have no room for that, and show it under the terminal instead.
  const showHint = wide && !typed && commandsRun === 0 && !welcomeOpen && !guideVisible;
  const showCard = !wide && commandsRun === 0;
  const firstCommand = ENVIRONMENTS_BY_ID[env].firstCommand ?? "help";

  const runner = useLessonRunner(env, LESSONS[env]);
  const Terminal = TERMINALS[env];

  // ---- A phone's screen ------------------------------------------------------
  const { typing, tight, height } = useVisibleHeight();
  const short = useMediaQuery("(max-height: 480px)");
  const compact = typing || short;

  // The keyboard of a phone opens only for a focus set while the tap lasts, so
  // the sheet has to let go of it first.
  const typeInTerminal = useCallback(() => {
    flushSync(() => setSheetOpen(false));
    focusTerminal();
  }, []);

  const guide = <GuidePanel runner={runner} onType={wide ? undefined : typeInTerminal} />;

  return (
    <div
      data-typing={typing || undefined}
      style={{ height }}
      className="h-[100dvh] flex flex-col overflow-hidden pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
    >
      {!tight && (
        <TopBar
          env={env}
          onEnvChange={changeEnv}
          guideOpen={guideVisible}
          onToggleGuide={toggleGuide}
          onReset={resetEnv}
        />
      )}

      <main className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 flex flex-col sm:p-3 sm:gap-2 pb-[env(safe-area-inset-bottom)] typing:!p-0 typing:!gap-0 short:sm:p-1.5 short:sm:gap-1.5">
          <div className="relative flex-1 min-h-0">
            {/* Remount per environment: each has its own engine and panes. */}
            <TerminalBoundary key={`${env}-${generation}`}>
              <Suspense fallback={<div className="h-full rounded-lg border bg-terminal" />}>
                <Terminal themeMode={themeMode} accentHex={accent.hex} onInput={onInput} />
              </Suspense>
            </TerminalBoundary>
            {showHint && (
              <FirstRunHint
                command={firstCommand}
                onOpenGuide={toggleGuide}
              />
            )}
          </div>
          {showCard && !tight && (
            <FirstRunCard command={firstCommand} onOpenGuide={() => setSheetOpen(true)} compact={compact} />
          )}
          {!wide && !showCard && !tight && (
            <MobileCoach runner={runner} onOpen={() => setSheetOpen(true)} compact={compact} />
          )}
        </div>

        {wide && guideOpenWide && (
          <aside
            aria-label="Guide"
            className="w-[380px] xl:w-[400px] shrink-0 border-l bg-card flex flex-col min-h-0"
          >
            {guide}
          </aside>
        )}
      </main>

      <WelcomeDialog open={welcomeOpen} onChoose={chooseWelcome} onClosed={welcomeClosed} />

      {!wide && (
        <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
          <SheetContent
            side="bottom"
            className="h-[85dvh] short:h-[calc(100dvh-1.5rem)] p-0 flex flex-col gap-0 rounded-t-xl bg-card"
            aria-describedby={undefined}
          >
            <SheetTitle className="sr-only">Guide</SheetTitle>
            {guide}
          </SheetContent>
        </Sheet>
      )}
    </div>
  );
};

export default Index;
