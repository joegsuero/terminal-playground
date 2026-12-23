/** Who wrote each line of a file: every line goes back to the commit that brought it. */
import { compareFiles, findRenames } from "./changes";
import type { Commit } from "./objects";
import type { Repo } from "./repo";
import { diffLines, DiffOptions, splitLines } from "./xdiff";

export interface Blamed {
  text: string;
  /** null: it is not committed yet. */
  commit: Commit | null;
  /** Its line there, from 1, and what the file was called. */
  line: number;
  path: string;
  /** The first commit there is: nobody knows what came before. */
  boundary: boolean;
}

interface Open {
  /** Index in the file as it is shown. */
  shown: number;
  line: number;
}

export const blameLines = (repo: Repo, path: string, start: string, text: string | null, options: DiffOptions = {}): Blamed[] => {
  const { objects } = repo;
  const read = (oid: string, name: string): string[] | null => {
    const entry = repo.filesOf(oid).get(name);
    return entry ? splitLines(objects.blob(entry.oid)) : null;
  };
  const lines = text === null ? read(start, path)! : splitLines(text);
  const result: Blamed[] = lines.map((l) => ({ text: l, commit: null, line: 0, path, boundary: false }));

  /** Lines still to place, by commit and name of the file. */
  const waiting = new Map<string, { oid: string; path: string; lines: Open[] }>();
  const wait = (oid: string, name: string, more: Open[]) => {
    if (more.length === 0) return;
    const key = `${oid} ${name}`;
    const known = waiting.get(key);
    if (known) known.lines.push(...more);
    else waiting.set(key, { oid, path: name, lines: more });
  };
  /** The lines the older text has too go to it; the others stay. */
  const pass = (old: string[], now: string[], open: Open[]): [passed: Open[], kept: Open[]] => {
    const changes = diffLines(old, now, options);
    const passed: Open[] = [];
    const kept: Open[] = [];
    for (const o of open) {
      let shift = 0;
      let mine = false;
      for (const c of changes) {
        if (o.line < c.b) break;
        if (o.line < c.b + c.bCount) mine = true;
        shift = c.a + c.aCount - (c.b + c.bCount);
      }
      if (mine) kept.push(o);
      else passed.push({ shown: o.shown, line: o.line + shift });
    }
    return [passed, kept];
  };

  const everything = lines.map((_, i) => ({ shown: i, line: i }));
  if (text === null) wait(start, path, everything);
  else {
    const [passed, kept] = pass(read(start, path) ?? [], lines, everything);
    for (const o of kept) result[o.shown].line = o.line + 1;
    wait(start, path, passed);
  }

  while (waiting.size > 0) {
    // The newest commit first, so that lines that come by two ways meet.
    let next: { key: string; time: number } | null = null;
    for (const [key, { oid }] of waiting) {
      const { time } = objects.commit(oid).committer;
      if (!next || time > next.time) next = { key, time };
    }
    const { oid, path: name, lines: open } = waiting.get(next!.key)!;
    waiting.delete(next!.key);
    const commit = objects.commit(oid);
    const now = read(oid, name)!;
    let left = open;
    for (const parent of commit.parents) {
      let from = name;
      let old = read(parent, name);
      if (!old) {
        const moved = findRenames(repo, compareFiles(repo.filesOf(parent), repo.filesOf(oid))).find((c) => c.status === "R" && c.new!.path === name);
        if (!moved) continue;
        from = moved.old!.path;
        old = read(parent, from)!;
      }
      const [passed, kept] = pass(old, now, left);
      wait(parent, from, passed);
      left = kept;
    }
    for (const o of left) Object.assign(result[o.shown], { commit, line: o.line + 1, path: name, boundary: commit.parents.length === 0 });
  }
  return result;
};
