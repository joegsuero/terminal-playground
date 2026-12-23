/** __git_ps1, for PS1: the branch, and what is half done. It runs at every prompt, so it reads as little as it can. */
import { Files } from "@/lib/git/files";
import { discover, isTrusted, Repo, Where } from "@/lib/git/repo";
import { rebaseState, statusOf } from "@/lib/git/status";
import { rawText } from "@/lib/process";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";

const doing = (files: Files, where: Where, session: ShellSession): { branch?: string; text: string } => {
  const at = (name: string) => files.exists(`${where.gitDir}/${name}`);
  if (at("rebase-merge")) {
    const state = rebaseState(new Repo(session, where));
    if (!state) return { text: "|REBASE" };
    const all = state.done.length + state.todo.length;
    return { branch: state.branch ?? undefined, text: `|REBASE ${state.done.length}/${all}` };
  }
  if (at("MERGE_HEAD")) return { text: "|MERGING" };
  if (at("CHERRY_PICK_HEAD")) return { text: "|CHERRY-PICKING" };
  if (at("REVERT_HEAD")) return { text: "|REVERTING" };
  const next = files.read(`${where.gitDir}/sequencer/todo`)?.match(/^(pick|revert)/)?.[1];
  if (next) return { text: next === "pick" ? "|CHERRY-PICKING" : "|REVERTING" };
  return { text: at("BISECT_LOG") ? "|BISECTING" : "" };
};

/** What goes between the brackets, or null outside a repository. */
export const promptState = (session: ShellSession): string | null => {
  const files = new Files(session);
  const where = discover(files, session.cwd);
  const head = where && files.read(`${where.gitDir}/HEAD`)?.trim();
  if (!where || !head || !isTrusted(files, where)) return null;
  if (session.cwd === where.gitDir || session.cwd.startsWith(`${where.gitDir}/`)) {
    return where.gitDir.endsWith("/.git") ? "GIT_DIR!" : `BARE:${head.replace(/^ref: (refs\/heads\/)?/, "")}`;
  }
  const { branch, text } = doing(files, where, session);
  const repo = () => new Repo(session, where);
  let name = branch ?? head.replace(/^ref: (refs\/heads\/)?/, "");
  if (!branch && !head.startsWith("ref: ")) {
    const r = repo();
    const tag = r.refs.list("refs/tags/").find(([, oid]) => oid === head || r.objects.peel(oid) === head)?.[0];
    name = `(${tag ? tag.slice("refs/tags/".length) : `${r.short(head)}...`})`;
  }
  const { envVars, shellVars } = session;
  const wants = (what: string) => Boolean(envVars[`GIT_PS1_SHOW${what}`] ?? shellVars[`GIT_PS1_SHOW${what}`]);
  let marks = "";
  if (wants("DIRTYSTATE")) {
    const r = repo();
    const s = statusOf(r, { untracked: "no", renames: false });
    marks += (s.unstaged.length + s.conflicts.length > 0 ? "*" : "") + (s.staged.length + s.conflicts.length > 0 ? "+" : r.head ? "" : "#");
  }
  if (wants("STASHSTATE") && files.exists(`${where.gitDir}/refs/stash`)) marks += "$";
  if (wants("UNTRACKEDFILES") && statusOf(repo(), { renames: false }).untracked.length > 0) marks += "%";
  return name + (marks && ` ${marks}`) + text;
};

export const gitPrompt: Command = {
  name: "__git_ps1",
  description: "Print the branch, for the prompt",
  ownHelp: true,
  execute: (args, session: ShellSession) => {
    const state = promptState(session);
    return state === null ? [] : [rawText((args[0] ?? " (%s)").replace("%s", state.replace(/\$/g, "$$$$")))];
  },
};
