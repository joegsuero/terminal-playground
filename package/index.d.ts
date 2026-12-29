/** What a command of your own can do while it runs. */
export interface CommandContext {
  /** Print a line. Escape codes for colours work. */
  print(text: string): void;
  /** Print text as it is, with no line break after it. */
  write(text: string): void;
  /** Print a line to standard error, in red. */
  error(text: string): void;
  /** Wait. Ctrl+C ends the command there. */
  sleep(milliseconds: number): Promise<void>;
  /** Ask for a line. `secret` does not show what is typed. null after Ctrl+D. */
  ask(prompt: string, options?: { secret?: boolean }): Promise<string | null>;
  /** What came through a pipe or from a file (`<`), or null. */
  readonly stdin: string | null;
  /** The folder the visitor is in, and their exported variables. */
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** The text of a file, or null when there is none. Paths start at `cwd`. */
  readFile(path: string): string | null;
  /** Returns false when the visitor may not write there. */
  writeFile(path: string, content: string): boolean;
}

/**
 * Runs with the words after the name: `acme deploy --prod` gets
 * `["deploy", "--prod"]`. Return text to print it, or a number as the exit
 * status. An error thrown is printed, with status 1.
 */
export type CommandHandler = (args: string[], context: CommandContext) => string | number | void | Promise<string | number | void>;

export interface CommandOptions {
  /** One line, for `help` and `man`. */
  description?: string;
}

/**
 * Add a command to every terminal that opens from now on. It counts as one more
 * program: it can be in a pipe, a script or a loop, and Tab completes its name.
 */
export declare function defineCommand(name: string, handler: CommandHandler, options?: CommandOptions): void;

export type Environment = "linux" | "docker" | "git" | "kubernetes";
export type Theme = "dark" | "light" | "auto";

/** `<terminal-playground env="git" run="git init"></terminal-playground>` */
export declare class TerminalPlaygroundElement extends HTMLElement {
  /** The terminal. Attribute `env`, "linux" by default. */
  env: Environment;
  /** What to run when it opens, one command on each line. Attribute `run`. */
  run: string;
  /** Attribute `theme`, "dark" by default. */
  theme: Theme;
  /** The files it starts with: name to content. As an attribute, the same in JSON. */
  files: Record<string, string>;
  /** Forget everything and begin again. */
  restart(): void;
}

declare global {
  interface HTMLElementTagNameMap {
    "terminal-playground": TerminalPlaygroundElement;
  }
}
