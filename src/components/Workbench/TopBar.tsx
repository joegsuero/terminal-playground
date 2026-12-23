import React from "react";
import { useTheme } from "next-themes";
import { Check, ChevronDown, Github, Moon, PanelRight, Sun } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ENVIRONMENTS, ENVIRONMENTS_BY_ID, ReadyEnvironmentId } from "@/lib/environments";
import { useTerminalStore } from "@/store/terminalStore";
import { AboutDialog } from "./AboutDialog";
import { TerminalSettings } from "./TerminalSettings";
import { ResetDialog } from "./ResetDialog";
import { cn } from "@/lib/utils";
import { lessons as linuxLessons } from "@/data/linuxLessons";
import { dockerLessons } from "@/data/dockerLessons";

interface TopBarProps {
  env: ReadyEnvironmentId;
  onEnvChange: (env: ReadyEnvironmentId) => void;
  guideOpen: boolean;
  onToggleGuide: () => void;
  /** Put the open environment back to how it starts. */
  onReset: () => void;
}

const iconBtn =
  "inline-flex items-center justify-center h-8 w-8 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors";

const accentVar = (id: keyof typeof ENVIRONMENTS_BY_ID, mode: "light" | "dark") =>
  `hsl(${ENVIRONMENTS_BY_ID[id].accent[mode].hsl})`;

export const TopBar: React.FC<TopBarProps> = ({ env, onEnvChange, guideOpen, onToggleGuide, onReset }) => {
  const { resolvedTheme, setTheme } = useTheme();
  const mode = resolvedTheme === "light" ? "light" : "dark";
  const streak = useTerminalStore((s) => s.streak);
  const linuxDone = useTerminalStore((s) => s.linuxProgress.length);
  const dockerDone = useTerminalStore((s) => s.dockerProgress.length);
  const progress: Record<string, string> = {
    linux: `${linuxDone}/${linuxLessons.length}`,
    docker: `${dockerDone}/${dockerLessons.length}`,
  };

  return (
    <header className="h-12 shrink-0 flex items-center gap-2 sm:gap-4 pl-3 pr-2 sm:pl-4 border-b bg-card">
      <a href="./" className="flex items-center gap-2 font-mono text-sm font-semibold shrink-0">
        <span
          aria-hidden
          className="grid place-items-center h-6 w-6 rounded-md bg-primary text-primary-foreground text-[11px] font-extrabold"
        >
          &gt;_
        </span>
        <span className="hidden md:inline">
          terminal<span className="text-faint font-medium">-playground</span>
        </span>
      </a>

      {/* Environment tabs (wide screens) */}
      <nav aria-label="Environments" className="hidden sm:flex self-stretch items-stretch gap-0.5">
        {ENVIRONMENTS.map((e) => {
          const active = e.id === env;
          const soon = e.status === "soon";
          const tab = (
            <button
              key={e.id}
              type="button"
              disabled={soon}
              aria-current={active ? "page" : undefined}
              onClick={() => !soon && onEnvChange(e.id as ReadyEnvironmentId)}
              className={cn(
                "flex items-center gap-2 px-3 text-[13px] border-b-2 -mb-px transition-colors whitespace-nowrap",
                active
                  ? "text-foreground"
                  : soon
                    ? "text-faint cursor-default border-transparent"
                    : "text-muted-foreground hover:text-foreground border-transparent"
              )}
              style={active ? { borderBottomColor: accentVar(e.id, mode) } : undefined}
            >
              <span
                aria-hidden
                className={cn("h-[7px] w-[7px] rounded-full", soon && "border border-dashed border-faint")}
                style={soon ? undefined : { background: accentVar(e.id, mode) }}
              />
              {e.name}
              {soon && (
                <span className="font-mono text-[9.5px] uppercase tracking-wider text-faint border border-border-strong rounded px-1 py-px">
                  soon
                </span>
              )}
            </button>
          );
          return (
            <Tooltip key={e.id} delayDuration={400}>
              <TooltipTrigger asChild>{tab}</TooltipTrigger>
              <TooltipContent side="bottom">
                {e.tagline}
                {soon ? " — coming soon" : ""}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </nav>

      {/* Environment menu (phones) */}
      <DropdownMenu>
        <DropdownMenuTrigger className="sm:hidden inline-flex items-center gap-2 h-8 px-3 rounded-full bg-accent text-[13px]">
          <span aria-hidden className="h-[7px] w-[7px] rounded-full bg-primary" />
          {ENVIRONMENTS_BY_ID[env].name}
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72 p-1.5">
          {ENVIRONMENTS.map((e) => {
            const soon = e.status === "soon";
            return (
              <DropdownMenuItem
                key={e.id}
                disabled={soon}
                onSelect={() => !soon && onEnvChange(e.id as ReadyEnvironmentId)}
                className="flex items-center gap-3 py-2"
              >
                <span
                  aria-hidden
                  className={cn(
                    "grid place-items-center h-8 w-8 rounded-lg font-mono text-xs font-bold shrink-0",
                    soon ? "border border-dashed" : "text-background"
                  )}
                  style={
                    soon
                      ? { color: accentVar(e.id, mode), borderColor: accentVar(e.id, mode) }
                      : { background: accentVar(e.id, mode) }
                  }
                >
                  {e.name[0]}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{e.name}</span>
                  <span className="block text-xs text-muted-foreground truncate">{e.tagline}</span>
                </span>
                <span className="font-mono text-[11px] text-faint">
                  {soon ? "soon" : e.id === env ? <Check className="h-4 w-4 text-primary" /> : progress[e.id]}
                </span>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="flex-1" />

      <div className="flex items-center gap-1">
        {streak > 0 && (
          <span
            title={`${streak}-day streak`}
            className="font-mono text-xs font-semibold text-warning px-1.5 whitespace-nowrap"
          >
            🔥 {streak}
          </span>
        )}

        <button
          type="button"
          onClick={onToggleGuide}
          aria-pressed={guideOpen}
          aria-keyshortcuts="Alt+G"
          className={cn(
            "inline-flex items-center gap-2 h-8 px-2.5 rounded-md border text-[12.5px] font-medium transition-colors",
            guideOpen
              ? "bg-accent text-foreground border-border-strong"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <PanelRight className="h-4 w-4" />
          <span className="hidden sm:inline">Guide</span>
          <kbd className="hidden lg:inline font-mono text-[10.5px] text-faint border border-border-strong border-b-2 rounded px-1">
            Alt G
          </kbd>
        </button>

        <button
          type="button"
          onClick={() => setTheme(mode === "dark" ? "light" : "dark")}
          className={iconBtn}
          aria-label={mode === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        >
          {mode === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <TerminalSettings triggerClassName={iconBtn} />

        <ResetDialog name={ENVIRONMENTS_BY_ID[env].name} onReset={onReset} triggerClassName={iconBtn} />

        <AboutDialog triggerClassName={iconBtn} />

        <a
          href="https://github.com/joegsuero/terminal-playground"
          target="_blank"
          rel="noopener noreferrer"
          className={cn(iconBtn, "hidden sm:inline-flex")}
          aria-label="Source code on GitHub"
        >
          <Github className="h-4 w-4" />
        </a>
      </div>
    </header>
  );
};
