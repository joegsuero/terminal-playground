/**
 * The diff of a merge against all its parents at once ("diff --cc"): what a
 * file in conflict shows, and what `git show` says of a merge. A line of the
 * result has one column per parent. The steps are those of git's combine-diff.c.
 */
import { compareFiles, textOf, Version } from "./changes";
import { quotePath } from "./errors";
import { ZERO } from "./objects";
import { isBinary, PatchOptions } from "./patch";
import type { Repo } from "./repo";
import type { FileMap } from "./stage";
import { diffLines, splitLines } from "./xdiff";

interface CombinedOptions extends PatchOptions {
  /** Leave out hunks where the result is what one of the parents had (--cc). The usual thing. */
  dense?: boolean;
}

interface Lost {
  text: string;
  /** A bit for each parent that had it. */
  from: number;
}

interface Row {
  text: string;
  /** A bit for each parent that did not have the line. */
  added: number;
  /** Lines that were here in some parents. */
  lost: Lost[];
  shown: boolean;
  /** Context before a hunk: what was removed there belongs to another. */
  quiet?: boolean;
  /** The line number in each parent. */
  at: number[];
}

/** Join what this parent lost with what the others did: equal lines in the same order are one. */
const joinLost = (known: Lost[], lines: string[], bit: number): Lost[] => {
  if (known.length === 0) return lines.map((text) => ({ text, from: bit }));
  const joined: Lost[] = [];
  let i = 0;
  const same = diffLines(known.map((l) => l.text), lines);
  let k = 0;
  for (const c of [...same, { a: known.length, aCount: 0, b: lines.length, bCount: 0 }]) {
    for (; i < c.a; i++, k++) joined.push({ text: known[i].text, from: known[i].from | bit });
    for (; i < c.a + c.aCount; i++) joined.push(known[i]);
    for (; k < c.b + c.bCount; k++) joined.push({ text: lines[k], from: bit });
  }
  return joined;
};

const rowsOf = (parents: string[], result: string, o: PatchOptions): Row[] => {
  const now = splitLines(result);
  const rows: Row[] = [...now, ""].map((text) => ({ text, added: 0, lost: [], shown: false, at: [] }));
  parents.forEach((parent, n) => {
    const bit = 1 << n;
    const old = splitLines(parent);
    for (const c of diffLines(old, now, { indentHeuristic: true, ...o })) {
      if (c.aCount > 0) rows[c.b].lost = joinLost(rows[c.b].lost, old.slice(c.a, c.a + c.aCount), bit);
      for (let i = c.b; i < c.b + c.bCount; i++) rows[i].added |= bit;
    }
    let at = 1;
    rows.forEach((r, i) => {
      r.at[n] = at;
      at += r.lost.filter((l) => l.from & bit).length + (i < now.length && !(r.added & bit) ? 1 : 0);
    });
    // One more, for hunks that reach the end.
    rows[rows.length - 1].at[n + parents.length] = at;
  });
  return rows;
};

/** The first row from `from` that is shown, or is not; one past the last if there is none. */
const next = (rows: Row[], from: number, shown: boolean): number => {
  const at = rows.findIndex((r, i) => i >= from && r.shown === shown);
  return at === -1 ? rows.length : at;
};
const tail = (rows: Row[], begin: number, i: number) => (begin + 1 <= i && rows[i - 1].added === 0 ? i - 1 : i);

/** Decide which lines show: hunks where the result is not simply one of the parents. */
const markHunks = (rows: Row[], parents: number, context: number, dense: boolean): boolean => {
  const everyone = (1 << parents) - 1;
  for (const r of rows) r.shown = r.added !== 0 || r.lost.length > 0;
  for (let begin = dense ? next(rows, 0, true) : rows.length; begin < rows.length; ) {
    let end = begin + 1;
    for (; end < rows.length; end++) {
      if (rows[end].shown) continue;
      const limit = Math.min(tail(rows, begin, end) + context, rows.length);
      let ahead = -1;
      for (let i = limit - 1; i >= end && ahead < 0; i--) if (rows[i].shown) ahead = i;
      if (ahead < 0) break;
      end = ahead;
    }
    const who = new Set(rows.slice(begin, end).flatMap((r) => [...(r.added ? [r.added] : []), ...r.lost.map((l) => l.from)]));
    if (who.size === 1 && !who.has(everyone)) for (let i = begin; i < end; i++) rows[i].shown = false;
    begin = next(rows, end, true);
  }
  // Lines around them.
  let i = next(rows, 0, true);
  if (i >= rows.length) return false;
  while (i < rows.length) {
    for (let j = Math.max(0, i - context); j < i; j++) {
      if (!rows[j].shown) rows[j].quiet = true;
      rows[j].shown = true;
    }
    for (;;) {
      let j = next(rows, i, false);
      if (j >= rows.length) return true;
      const k = next(rows, j, true);
      j = tail(rows, i, j);
      if (k < j + context) {
        for (; j < k; j++) rows[j].shown = true;
        i = k;
        continue;
      }
      i = k;
      for (const to = Math.min(j + context, rows.length); j < to; j++) rows[j].shown = true;
      break;
    }
  }
  return true;
};

const heading = (rows: Row[], from: number, to: number): string => {
  const line = rows.slice(from, to).reverse().find((r) => /^[A-Za-z_$]/.test(r.text))?.text;
  // Git leaves out the last letter here, and so do we.
  const name = line?.replace(/\n$/, "").slice(0, 40).trimEnd().slice(0, -1);
  return name ? ` ${name}` : "";
};

const draw = (rows: Row[], parents: number, { paint }: PatchOptions): string => {
  let text = "";
  let before = 0;
  const last = rows.length - 1;
  const write = (slot: string, line: string) => {
    const ended = line.endsWith("\n");
    text += `${paint(slot, ended ? line.slice(0, -1) : line)}\n${ended ? "" : `${paint("diff.context", " ".repeat(parents) + "\\ No newline at end of file").trimStart()}\n`}`;
  };
  for (let i = next(rows, 0, true); i < rows.length; i = next(rows, i, true)) {
    const end = next(rows, i, false);
    const at = "@".repeat(parents + 1);
    const from = (n: number, row: number) => (row > last ? rows[last].at[n + parents] : rows[row].at[n]);
    const ranges = Array.from({ length: parents }, (_, n) => ` -${from(n, i)},${from(n, end) - from(n, i)}`).join("");
    text += `${paint("diff.frag", `${at}${ranges} +${i + 1},${Math.min(end, last) - i} ${at}`)}${heading(rows, before, i)}\n`;
    for (; i < end; i++) {
      const row = rows[i];
      const signs = (bits: number, sign: string) => Array.from({ length: parents }, (_, n) => (bits & (1 << n) ? sign : " ")).join("");
      if (!row.quiet) for (const l of row.lost) write("diff.old", signs(l.from, "-") + l.text);
      if (i < last) write(row.added ? "diff.new" : "diff.context", signs(row.added, "+") + row.text);
    }
    before = end;
  }
  return text;
};

/** One file against its versions in each parent. */
export const combinedFile = (repo: Repo, path: string, parents: (Version | undefined)[], result: Version | undefined, o: CombinedOptions): string => {
  const texts = parents.map((p) => textOf(repo, p));
  const now = textOf(repo, result);
  const binary = [...texts, now].some(isBinary);
  const rows = binary ? [] : rowsOf(texts, now, o);
  const shown = !binary && markHunks(rows, parents.length, o.context ?? 3, o.dense ?? true);
  const modes = new Set([...parents, result].map((v) => v?.mode));
  if (!shown && !binary && modes.size === 1) return "";
  const id = (v?: Version) => (o.fullIndex ? v?.oid ?? ZERO : v && !v.work ? repo.short(v.oid) : ZERO.slice(0, repo.abbrev));
  const head = [`diff --${o.dense === false ? "combined" : "cc"} ${quotePath(path)}`, `index ${parents.map(id).join(",")}..${id(result)}`];
  if (!result) head.push(`deleted file mode ${parents.map((p) => p?.mode ?? "000000").join(",")}`);
  else if (parents.every((p) => !p)) head.push(`new file mode ${result.mode}`);
  else if (modes.size > 1) head.push(`mode ${parents.map((p) => p?.mode ?? "000000").join(",")}..${result.mode}`);
  if (binary) return `${head.map((h) => `${o.paint("diff.meta", h)}\n`).join("")}Binary files differ\n`;
  const [p, q] = o.prefixes ?? ["a/", "b/"];
  head.push(`--- ${parents.every((v) => !v) ? "/dev/null" : quotePath(path, p)}`, `+++ ${result ? quotePath(path, q) : "/dev/null"}`);
  return head.map((h) => `${o.paint("diff.meta", h)}\n`).join("") + draw(rows, parents.length, o);
};

/** A merge commit: the files it left unlike every one of its parents. */
export const combinedPatch = (repo: Repo, parents: FileMap[], result: FileMap, o: CombinedOptions, wanted: (path: string) => boolean = () => true): string => {
  const [first, ...others] = parents.map((p) => new Set(compareFiles(p, result).map((c) => (c.new ?? c.old)!.path)));
  return [...first]
    .filter((path) => wanted(path) && others.every((o) => o.has(path)))
    .map((path) => {
      const version = (files: FileMap): Version | undefined => files.get(path) && { ...files.get(path)!, path };
      return combinedFile(repo, path, parents.map(version), version(result), o);
    })
    .join("");
};
