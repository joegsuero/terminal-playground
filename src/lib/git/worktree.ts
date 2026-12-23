/** Moving the working tree and the index from one set of files to another, without losing what is not committed. */
import { Failed } from "./errors";
import { MODE } from "./files";
import { Ignore } from "./paths";
import type { Repo } from "./repo";
import type { FileMap, Staged } from "./stage";

const same = (a?: Staged, b?: Staged) => a?.oid === b?.oid && a?.mode === b?.mode;

export interface MoveOptions {
  /** Throw away what is not committed. */
  force?: boolean;
  /** What the user was doing, for the messages. */
  action: "checkout" | "merge" | "reset" | "cherry-pick" | "revert" | "rebase";
}

const list = (paths: string[]) => paths.map((p) => `\t${p}\n`).join("");

/** Why the move cannot be made, in git's words, or "" when it can. */
const complaints = (repo: Repo, local: string[], untracked: string[], removed: string[], dirs: string[], action: MoveOptions["action"]): string => {
  const verb = action === "rebase" ? "merge" : action;
  const next = verb === "checkout" ? "switch branches" : verb === "merge" ? "merge" : verb;
  let text = "";
  if (local.length > 0) text += `error: Your local changes to the following files would be overwritten by ${verb}:\n${list(local)}Please commit your changes or stash them before you ${next}.\n`;
  if (untracked.length > 0) text += `error: The following untracked working tree files would be overwritten by ${verb}:\n${list(untracked)}Please move or remove them before you ${next}.\n`;
  if (removed.length > 0) text += `error: The following untracked working tree files would be removed by ${verb}:\n${list(removed)}Please move or remove them before you ${next}.\n`;
  if (dirs.length > 0) text += `error: Updating the following directories would lose untracked files in them:\n${list(dirs)}\n`;
  return text && `${text}Aborting\n`;
};

/** Write a file of the repository in the working tree. */
export const writeWork = (repo: Repo, path: string, entry: Staged, content?: string): void => {
  const abs = repo.abs(path);
  // A file where a directory has to be, or the other way round.
  for (let at = path.indexOf("/"); at !== -1; at = path.indexOf("/", at + 1)) {
    const above = repo.abs(path.slice(0, at));
    if (repo.files.exists(above) && !repo.files.isDir(above)) repo.files.remove(above);
  }
  if (repo.files.isDir(abs)) repo.files.remove(abs);
  if (entry.mode === MODE.commit) return repo.files.mkdir(abs);
  repo.files.write(abs, content ?? repo.objects.blob(entry.oid), entry.mode);
};
export const removeWork = (repo: Repo, path: string): void => {
  // A repository inside this one stays where it is.
  if (!repo.files.isDir(repo.abs(path))) repo.files.removeUp(repo.abs(path), repo.workTree!);
};

/** What each file of the index becomes, or the reason to stop. */
const plan = (repo: Repo, from: FileMap, to: FileMap): { changes: string[]; stop: (action: MoveOptions["action"]) => string } => {
  const stage = repo.stage();
  const ignore = new Ignore(repo);
  const [changes, local, untracked, dirs]: string[][] = [[], [], [], []];
  const inWay = (path: string) => {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const above = parts.slice(0, i).join("/");
      if (repo.workEntry(above) && !stage.has(above)) return above;
    }
    return repo.workEntry(path) && !ignore.has(path, false) ? path : null;
  };
  const paths = new Set([...from.keys(), ...to.keys(), ...stage.names()]);
  for (const path of [...paths].sort()) {
    const [old, next, index] = [from.get(path), to.get(path), stage.get(path)];
    if (stage.isConflicted(path)) {
      changes.push(path);
      continue;
    }
    if (same(old, next)) continue;
    if (!index) {
      if (!next) continue;
      if (old) local.push(path);
      else {
        const block = inWay(path);
        if (block) untracked.push(block);
        else if (repo.files.isDir(repo.abs(path)) && !stage.hasUnder(path)) dirs.push(path);
        else changes.push(path);
      }
      continue;
    }
    if (same(index, next)) continue;
    const now = repo.workFile(path);
    if (!same(index, old) || (now && !same(now, index))) local.push(path);
    else changes.push(path);
  }
  return { changes, stop: (action) => complaints(repo, local, [...new Set(untracked)], [], dirs, action) };
};

/** Whether the move could be made, without making it. */
export const canMove = (repo: Repo, from: FileMap, to: FileMap): boolean => plan(repo, from, to).stop("checkout") === "";

/** Take the working tree and the index from one set of files to another. */
export const moveTo = (repo: Repo, from: FileMap, to: FileMap, o: MoveOptions): void => {
  const stage = repo.stage();
  if (o.force) {
    const known = new Set([...stage.names(), ...from.keys()]);
    for (const path of known) if (!to.has(path)) removeWork(repo, path);
    for (const [path, entry] of to) if (!same(repo.workFile(path) ?? undefined, entry)) writeWork(repo, path, entry);
    stage.fill(to);
    repo.saveStage(stage);
    return;
  }
  const { changes, stop } = plan(repo, from, to);
  const reason = stop(o.action);
  if (reason) throw new Failed(reason);
  for (const path of changes) {
    const next = to.get(path);
    if (next) continue;
    removeWork(repo, path);
    stage.remove(path);
  }
  for (const path of changes) {
    const next = to.get(path);
    if (!next) continue;
    writeWork(repo, path, next);
    stage.add(path, next);
  }
  repo.saveStage(stage);
};
