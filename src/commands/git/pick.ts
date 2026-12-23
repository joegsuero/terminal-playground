/** Choosing hunks one by one, as `git add -p` does. `reset -p`, `restore -p` and `stash -p` ask in the same way. */
import { FileChange, pathOf, textOf } from "@/lib/git/changes";
import { drawHunk, isBinary, linesOfChange, patchHeader } from "@/lib/git/patch";
import { splitLines } from "@/lib/git/xdiff";
import type { Running } from "@/lib/process";
import type { Git } from "./context";

/** What each command calls its question, and what choosing means. */
export const PICK = {
  add: { hunk: "Stage this hunk", mode: "Stage mode change", deletion: "Stage deletion", addition: "Stage addition", verb: "stage" },
  stash: { hunk: "Stash this hunk", mode: "Stash mode change", deletion: "Stash deletion", addition: "Stash addition", verb: "stash" },
  reset: { hunk: "Unstage this hunk", mode: "Unstage mode change", deletion: "Unstage deletion", addition: "Unstage addition", verb: "unstage" },
  discard: { hunk: "Discard this hunk from worktree", mode: "Discard mode change from worktree", deletion: "Discard deletion from worktree", addition: "Discard addition from worktree", verb: "discard" },
} as const;

interface Piece {
  kind: "mode" | "hunk" | "whole";
  /** Lines of the old file it covers, from 0. */
  from: number;
  /** Each with its sign: " same", "-gone", "+new". */
  lines: string[];
  /** How far the new file has moved at this point, if every hunk before is taken. */
  shift: number;
  chosen?: boolean;
}

export interface Picked {
  change: FileChange;
  /** The old file with the chosen hunks; or without them, when they are to be undone. */
  text: string;
  mode: string;
  /** What was chosen leaves no file. */
  gone: boolean;
}

const count = (lines: string[], sign: string) => lines.filter((l) => l[0] === " " || l[0] === sign).length;
const headerOf = (p: Piece) => {
  const [a, b] = [count(p.lines, "-"), count(p.lines, "+")];
  const part = (start: number, n: number) => (n === 1 ? String(start) : `${n === 0 ? start - 1 : start},${n}`);
  return `-${part(p.from + 1, a)} +${part(p.from + p.shift + 1, b)}`;
};

/** The parts of a hunk between which nothing changes. */
const split = (p: Piece): Piece[] => {
  const groups: { start: number; end: number }[] = [];
  p.lines.forEach((l, i) => {
    if (l[0] === " " || l[0] === "\\") return;
    const last = groups[groups.length - 1];
    if (last && last.end === i) last.end = i + 1;
    else groups.push({ start: i, end: i + 1 });
  });
  if (groups.length < 2) return [p];
  return groups.map((g, n) => {
    // The lines between two groups belong to both.
    const [start, end] = [n === 0 ? 0 : groups[n - 1].end, n === groups.length - 1 ? p.lines.length : groups[n + 1].start];
    const before = p.lines.slice(0, start);
    return { kind: "hunk", from: p.from + count(before, "-"), lines: p.lines.slice(start, end), shift: p.shift + count(before, "+") - count(before, "-") };
  });
};

/** The old text with some hunks applied. Hunks that share lines were split from the same one. */
const apply = (old: string[], pieces: Piece[]): string => {
  let at = 0;
  let out = "";
  for (const p of pieces) {
    let row = p.from;
    for (const l of p.lines) {
      if (l[0] === "\\") continue;
      if (l[0] === "+") {
        for (; at < row; at++) out += old[at];
        out += l.slice(1);
        continue;
      }
      if (l[0] === "-") {
        for (; at < row; at++) out += old[at];
        at = row + 1;
      }
      row++;
    }
  }
  return out + old.slice(at).join("");
};

const HELP: [key: string, text: string][] = [
  ["j", "leave this hunk undecided, see next undecided hunk"], ["J", "leave this hunk undecided, see next hunk"],
  ["k", "leave this hunk undecided, see previous undecided hunk"], ["K", "leave this hunk undecided, see previous hunk"],
  ["g", "select a hunk to go to"], ["/", "search for a hunk matching the given regex"],
  ["s", "split the current hunk into smaller hunks"], ["e", "manually edit the current hunk"], ["?", "print help"],
];

/** Ask about every hunk of these changes. */
export function* pick(git: Git, changes: FileChange[], what: keyof typeof PICK): Running<Picked[]> {
  const { repo, paint } = git;
  const words = PICK[what];
  const picked: Picked[] = [];
  const say = function* (prompt: string): Running<string | null> {
    const shown = paint("interactive.prompt", `${prompt} `).replace(/ (\x1b\[m)?$/, "$1 "); // eslint-disable-line no-control-regex
    if (git.io.in || !git.live) git.out(shown);
    return yield* git.ask(shown);
  };

  for (const change of changes) {
    const { old, new: now } = change;
    if (isBinary(textOf(repo, old)) || isBinary(textOf(repo, now))) continue;
    const { a, b, hunks } = linesOfChange(repo, change, {});
    let shift = 0;
    const pieces: Piece[] = hunks.map((h) => {
      const lines = drawHunk(h, a, b, { paint: (_, t) => t }).split(/(?<=\n)/).slice(1);
      const piece: Piece = { kind: "hunk", from: h.a[0], lines, shift };
      shift += count(lines, "+") - count(lines, "-");
      return piece;
    });
    const { head, files } = patchHeader(repo, change, { paint });
    const top = head.split(/(?<=\n)/);
    const modes = old && now && old.mode !== now.mode ? top.filter((l) => /(old|new) mode/.test(l)).join("") : "";
    if (modes) pieces.unshift({ kind: "mode", from: 0, lines: [], shift: 0 });
    if (pieces.length === 0 && (!old || !now)) pieces.push({ kind: "whole", from: 0, lines: [], shift: 0 });
    if (pieces.length === 0) continue;
    git.out(top.filter((l) => !modes.includes(l)).join("") + (hunks.length > 0 ? files : ""));

    const draw = (p: Piece) => (p.kind === "mode" ? modes : p.kind === "whole" ? "" : `${paint("diff.frag", `@@ ${headerOf(p)} @@`)}${headingOf(p)}\n${p.lines.map((l) => { const text = l.replace(/\n$/, ""); const slot = l[0] === "+" ? "diff.new" : l[0] === "-" ? "diff.old" : "diff.context"; return `${paint(slot, text)}\n`; }).join("")}`);
    const headings = new Map(hunks.map((h) => [h.a[0], h.heading]));
    const headingOf = (p: Piece) => (headings.get(p.from) ? ` ${headings.get(p.from)}` : "");

    let i = 0;
    let show = true;
    let quit = false;
    // Once a key has been offered, git takes it in every hunk of the file.
    const allowed = new Set<string>();
    while (pieces.some((p) => p.chosen === undefined)) {
      const p = pieces[i];
      const open = (from: number, step: number) => {
        for (let k = from; k >= 0 && k < pieces.length; k += step) if (pieces[k].chosen === undefined) return k;
        return -1;
      };
      const [next, before] = [open(i + 1, 1), open(i - 1, -1)];
      const parts = p.kind === "hunk" ? split(p) : [p];
      const keys = [before >= 0 && "k", i > 0 && "K", next >= 0 && "j", i + 1 < pieces.length && "J", pieces.length > 1 && "g,/", parts.length > 1 && "s", p.kind === "hunk" && "e"].filter(Boolean) as string[];
      if (show) git.out(draw(p));
      show = true;
      const question = p.kind === "mode" ? words.mode : !now ? words.deletion : !old ? words.addition : words.hunk;
      const answer = yield* say(`(${i + 1}/${pieces.length}) ${question} [y,n,q,a,d${keys.map((k) => `,${k}`).join("")},?]?`);
      if (answer === null) {
        quit = true;
        break;
      }
      const key = answer.trim()[0] ?? "";
      const rest = answer.trim().slice(1).trim();
      const settle = (chosen: boolean, all = false) => {
        for (const q of all ? pieces.slice(i) : [p]) if (!all || q.chosen === undefined || q === p) q.chosen = chosen;
        i = Math.max(0, open(i + 1, 1));
      };
      keys.join(",").split(",").forEach((k) => allowed.add(k));
      const has = (k: string) => allowed.has(k);
      if (key === "y" || key === "Y") settle(true);
      else if (key === "n" || key === "N") settle(false);
      else if (key === "a" || key === "A") settle(true, true);
      else if (key === "d" || key === "D") settle(false, true);
      else if (key === "q" || key === "Q") {
        for (const q of pieces) q.chosen ??= false;
        quit = true;
      } else if (key === "") show = false;
      else if (key === "j" || key === "J") {
        if (has(key)) i = key === "j" ? Math.max(0, next) : (i + 1) % pieces.length;
        else git.err("No next hunk\n");
      } else if (key === "k" || key === "K") {
        if (has(key)) i = Math.max(0, key === "k" ? before : i - 1);
        else git.err("No previous hunk\n");
      } else if (key === "g" && has("g")) {
        let number = rest;
        if (!number) {
          git.out(pieces.map((q, k) => `${k === i ? "+" : q.chosen === true ? "+" : q.chosen === false ? "-" : " "}${String(k + 1).padStart(2)}: ${` ${headerOf(q)}`.padEnd(20)}${(q.lines.find((l) => /^[-+]/.test(l)) ?? "").replace(/\n$/, "")}\n`).join(""));
          number = (yield* say("go to which hunk?"))?.trim() ?? "";
        }
        if (!/^\d+$/.test(number)) git.err(`Invalid number: '${number}'\n`);
        else if (Number(number) < 1 || Number(number) > pieces.length) git.err(`Sorry, only ${pieces.length} hunk${pieces.length === 1 ? "" : "s"} available.\n`);
        else i = Number(number) - 1;
      } else if (key === "/" && has("/")) {
        const pattern = rest || ((yield* say("search for regex?")) ?? "");
        const found = pieces.findIndex((_, k) => new RegExp(pattern, "m").test(draw(pieces[(i + k) % pieces.length])));
        if (found < 0) git.err("No hunk matches the given pattern\n");
        else i = (i + found) % pieces.length;
      } else if (key === "s") {
        if (parts.length > 1) {
          pieces.splice(i, 1, ...parts);
          git.out(`${paint("interactive.header", `Split into ${parts.length} hunks.`)}\n`);
        } else git.err("Sorry, cannot split this hunk\n");
      } else if (key === "e" && has("e")) {
        const edited = yield* edit(git, p, words.verb);
        if (edited) {
          p.lines = edited;
          settle(true);
        }
      } else {
        const known = HELP.filter(([k]) => keys.join(",").includes(k) || k === "?");
        git.out([[`y`, `${words.verb} this hunk`], ["n", `do not ${words.verb} this hunk`], ["q", `quit; do not ${words.verb} this hunk or any of the remaining ones`], ["a", `${words.verb} this hunk and all later hunks in the file`], ["d", `do not ${words.verb} this hunk or any of the later hunks in the file`], ...known].map(([k, t]) => `${paint("interactive.help", `${k} - ${t}`)}\n`).join(""));
      }
    }
    git.out("\n");
    if (pieces.some((q) => q.chosen)) {
      // To undo a hunk is to leave it out: the old file gets the others.
      const undo = what === "reset" || what === "discard";
      const wanted = pieces.filter((q) => Boolean(q.chosen) !== undo);
      const mode = pieces.find((q) => q.kind === "mode");
      const file = undo ? old : now;
      picked.push({ change, gone: !file && pieces.every((q) => q.chosen), text: apply(a, wanted.filter((q) => q.kind === "hunk")), mode: (mode && !wanted.includes(mode) ? old : now ?? old)!.mode });
    }
    if (quit) break;
  }
  return picked;
}

function* edit(git: Git, p: Piece, verb: string): Running<string[] | null> {
  const file = `${git.repo.gitDir}/addp-hunk-edit.diff`;
  git.repo.files.write(file, `# Manual hunk edit mode -- see bottom for a quick guide.\n@@ ${headerOf(p)} @@\n${p.lines.join("")}# ---\n# To remove '-' lines, make them ' ' lines (context).\n# To remove '+' lines, delete them.\n# Lines starting with # will be removed.\n# If the patch applies cleanly, the edited hunk will immediately be marked for ${verb === "stage" ? "staging" : `${verb.replace(/e$/, "")}ing`}.\n# If it does not apply cleanly, you will be given an opportunity to\n# edit again.  If all lines of the hunk are removed, then the edit is\n# aborted and the hunk is left unchanged.\n`);
  yield* git.edit(file);
  const lines = splitLines(git.repo.files.read(file) ?? "").filter((l) => !/^(#|@@)/.test(l)).map((l) => (l === "\n" ? " \n" : l));
  git.repo.files.remove(file);
  if (lines.length === 0) return null;
  const old = (list: string[]) => list.filter((l) => l[0] === " " || l[0] === "-").map((l) => l.slice(1)).join("");
  if (old(lines) !== old(p.lines) || lines.some((l) => !/^[-+ \\]/.test(l))) {
    git.err("error: patch failed\nYour edited hunk does not apply.\n");
    return null;
  }
  return lines;
}

/** Put what was picked in the index, over what is there. */
export const stagePicked = (git: Git, picked: Picked[]): void => {
  const { repo } = git;
  const stage = repo.stage();
  for (const { change, text, mode, gone } of picked) {
    const path = pathOf(change);
    if (gone) stage.remove(path);
    else stage.add(path, { mode, oid: repo.objects.write("blob", text) });
  }
  repo.saveStage(stage);
};

