/** The prompt: PS1 with its \u, \w and \$, and whatever $(...) it runs. */
import { prettyCwd } from "./ansi";
import { Interpreter } from "./interpreter";
import { nowhere } from "./process";
import type { ShellSession } from "./ShellSession";
import { makeWord, SyntaxFailure } from "./syntax";

export const DEFAULT_PS1 = "\\[\\e[01;92m\\]\\u@\\h\\[\\e[0m\\]:\\[\\e[01;94m\\]\\w\\[\\e[0m\\]\\$ ";

/** The prompt of the Git terminal: the usual one, with the branch in yellow. */
export const GIT_PS1 = "\\[\\e[01;92m\\]\\u@\\h\\[\\e[0m\\]:\\[\\e[01;94m\\]\\w\\[\\e[0;33m\\]$(__git_ps1)\\[\\e[0m\\]\\$ ";

const two = (n: number) => String(n).padStart(2, "0");

/** The value of one escape, or undefined for one bash does not know. */
const escape = (sh: ShellSession, c: string): string | undefined => {
  const now = new Date();
  const host = sh.envVars.HOSTNAME ?? "linux-playground";
  switch (c) {
    case "u":
      return sh.user.name;
    case "h":
      return host.split(".")[0];
    case "H":
      return host;
    case "w":
      return prettyCwd(sh.cwd, sh.envVars.HOME ?? sh.user.home);
    case "W":
      return prettyCwd(sh.cwd, sh.envVars.HOME ?? sh.user.home).split("/").pop() || "/";
    case "$":
      return sh.user.uid === 0 ? "#" : "$";
    case "t":
      return [now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join(":");
    case "T":
      return [now.getHours() % 12 || 12, now.getMinutes(), now.getSeconds()].map(two).join(":");
    case "A":
      return [now.getHours(), now.getMinutes()].map(two).join(":");
    case "@":
      return `${two(now.getHours() % 12 || 12)}:${two(now.getMinutes())} ${now.getHours() < 12 ? "AM" : "PM"}`;
    case "d":
      return now.toDateString().slice(0, 10);
    case "j":
      return String(sh.jobs.all().length);
    case "!":
    case "#":
      return String(sh.commandHistory.length + 1);
    case "s":
      return sh.shellName;
    case "v":
      return "5.2";
    case "n":
      return "\n";
    case "e":
      return "\x1b";
    case "a":
    case "[":
    case "]":
      return "";
    case "\\":
      return "\\";
  }
};

/** Expand a prompt. What cannot be read shows as it is, as bash does. */
export const expandPrompt = (sh: ShellSession, ps: string): string => {
  const escaped: string[] = [];
  // Escapes come first, and what they give is not expanded again.
  const marked = ps.replace(/\\([0-7]{3}|[^])/g, (all, c: string) => {
    escaped.push(/^\d{3}$/.test(c) ? String.fromCharCode(parseInt(c, 8)) : escape(sh, c) ?? all);
    return `\ue000${escaped.length - 1}\ue001`;
  });
  let text = marked;
  if (/[$`]/.test(marked)) {
    const status = sh.lastExit;
    const { interactive } = sh;
    sh.interactive = false;
    try {
      const running = new Interpreter(sh, nowhere).text(makeWord(`"${marked.replace(/"/g, '\\"')}"`), { in: null, out: nowhere, err: nowhere });
      const { done, value } = running.next();
      if (done) text = value as string;
      else running.return("");
    } catch (e) {
      if (!(e instanceof SyntaxFailure)) throw e;
    } finally {
      sh.interactive = interactive;
      sh.lastExit = status;
    }
  }
  return text.replace(/\ue000(\d+)\ue001/g, (_, i) => escaped[Number(i)]);
};
