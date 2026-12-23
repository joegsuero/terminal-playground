/**
 * Shared contract between the xterm readline/tmux UI and a backend "session".
 * Both the Linux ShellSession and the DockerSession implement ReplSession, so
 * the terminal emulator, line editor and multiplexer are backend-agnostic.
 */
import { TerminalLine } from "@/types/types";
import type { Frame } from "./screen/frame";

/** A question for the user: the prompt to show, and whether to hide the answer. */
export interface Question {
  prompt: string;
  secret?: boolean;
  /** It is answered as soon as this many characters are typed, without Enter. */
  chars?: number;
}

/** Where a running command stands after a step. */
export interface LiveStep {
  lines: TerminalLine[];
  /** Milliseconds until the next step; null when finished or waiting for the user. */
  next: number | null;
  /** It waits for a line: pass it to `tick`, or null for Ctrl+D. */
  ask?: Question;
  /** It draws the whole pane and waits for a key: pass it to `tick`. */
  frame?: Frame;
  /** It waits for this: go on when it settles. */
  until?: Promise<unknown>;
  exit?: boolean;
  /** Nothing left to run. `code` is the exit status. */
  done?: boolean;
  code?: number;
  /** As in ExecResult, when only the end could tell. */
  source?: string;
  more?: boolean;
}

/** A command line that is still running. */
export interface LiveRun {
  /** Milliseconds to the first tick; null when it waits for a line, a key or a promise. */
  delay: number | null;
  tick(answer?: string | null): LiveStep;
  /** Ctrl+C: stops everything and returns the last lines to print. */
  interrupt(): TerminalLine[];
  /** Ctrl+C for a program that may have something to do first, and even go on. Null when it takes no notice. */
  signal?(): LiveStep | null;
  /** Ctrl+Z: leave it as a stopped job, for `fg` and `bg`. */
  suspend?(): TerminalLine[];
}

export interface ExecResult {
  lines: TerminalLine[];
  clear?: boolean;
  exit?: boolean;
  /** The line stopped to draw the whole pane. */
  frame?: Frame;
  /** When the input was rewritten (e.g. history expansion), the echoed line. */
  echo?: string;
  /** The line is not finished: it waits, keeps printing, or asks. */
  stream?: LiveRun;
  /** The line stopped to ask before doing anything else. */
  ask?: Question;
  /** The line waits for a promise. How it went is known at the end. */
  until?: Promise<unknown>;
  /** The command as it is kept in the history, when it took several lines. */
  source?: string;
  /** The input is incomplete (an open quote, a loop without `done`): ask for more. */
  more?: boolean;
  /** Exit status, when the line finished. */
  code?: number;
}

export interface CompletionResult {
  /** The token under the cursor that will be replaced. */
  word: string;
  /** Full replacements for `word` (may end in "/" to denote a directory). */
  options: string[];
  /** What to add after the only option, instead of a space. */
  suffix?: string;
}

/** Shared by a shell and those it opens. Empty when nobody is watching. */
export interface PaneSize {
  columns?: number;
  rows?: number;
}

/** A program that takes the lines of the pane until it is left. */
export interface Attachable extends ReplSession {
  /** Ctrl+C at its prompt. */
  cancel(): void;
}

export interface ReplSession {
  /** Raw command history, newest last. The line editor reads/writes this. */
  commandHistory: string[];
  /** Current working directory, for backends that have one. */
  readonly currentPath?: string;
  /** Run a line and return its rendered output / control signals. */
  execute(input: string): ExecResult;
  /** ANSI-coloured prompt string. */
  prompt(): string;
  /**
   * ANSI welcome banner shown once when the pane starts ("" for none). Narrow:
   * the pane is that of a phone, with no room for more than the essentials.
   */
  welcome(narrow?: boolean): string;
  /** What is typed now, when it is not the shell's language. */
  readonly language?: "sql";
  /** What Ctrl+D types on an empty line, if it is not `exit`. */
  readonly farewell?: string;
  /** A line that runs by itself when the pane opens. */
  startWith?: string;
  /** Size of the pane in characters, kept up to date by the line editor. */
  size?: PaneSize;
  /** Set by the line editor: go on now, something ended the command from outside. */
  wake?: () => void;
  /** Where output goes that comes while the prompt is waiting (background jobs). */
  onOutput?: (lines: TerminalLine[]) => void;
  /** The pane closed: stop whatever is still running. */
  close?(): void;
  /** Forget a half-typed command (Ctrl+C at the "> " prompt). */
  cancel?(): void;
  /** Tab-completion candidates for the text before the cursor. */
  complete(before: string): CompletionResult;
  /** Short text for the tmux status bar (cwd, container counts, ...). */
  getStatus(): string;
}
