/**
 * git is more than a third of the shell, and most visits do not use it: its code
 * arrives the first time someone does. The Git tab asks for it before it opens.
 */
import type { Command } from "@/types/types";
import type { Completer } from "@/lib/complete";
import { ProcessIO, Running, settled } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import { err } from "../linux/util";

type Whole = typeof import("./all");

let whole: Whole | undefined;

export const loadGit = async (): Promise<Whole> => (whole ??= await import("./all"));

/** Wait for git inside a command. null when it did not arrive, after saying so. */
export function* gitCode(io: ProcessIO): Running<Whole | null> {
  if (whole) return whole;
  try {
    return yield* settled(loadGit());
  } catch (e) {
    if (!(e instanceof Error)) throw e;
    io.write([err("git: this page could not download git. Check your connection and try again.")]);
    return null;
  }
}

export const git: Command = {
  name: "git",
  description: "Keep the history of your files, and share it",
  ownHelp: true,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const code = yield* gitCode(io);
    return code ? yield* code.git.run!(args, session, io) : 128;
  },
};

/** The prompt cannot wait: until git is here there is no repository to tell about. */
export const gitPrompt: Command = {
  name: "__git_ps1",
  description: "Print the branch, for the prompt",
  ownHelp: true,
  execute: (args, session, history) => whole?.gitPrompt.execute(args, session, history) ?? [],
};

/** Tab does not wait either: the first one asks for git, and the next one has it. */
const ready = (): Whole | undefined => {
  if (!whole) loadGit().catch(() => {});
  return whole;
};
export const completeGit: Completer = (line, session) => ready()?.completeGit(line, session) ?? "files";
export const pageNames = (): string[] => ready()?.pageNames() ?? [];
