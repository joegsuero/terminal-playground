/** Shows changes: as a patch, as words, as a bar for each file, or only the names. */
import { FileChange, MAX_SCORE, pathOf, percent, textOf, Version } from "./changes";
import { plural, quotePath } from "./errors";
import { MODE } from "./files";
import { ZERO } from "./objects";
import type { Repo } from "./repo";
import { byteLength } from "./sha1";
import { DiffOptions, diffLines, Hunk, hunksOf, splitLines } from "./xdiff";

export type Paint = (slot: string, text: string) => string;

const COLOURS: Record<string, string> = {
  "diff.meta": "1", "diff.frag": "36", "diff.old": "31", "diff.new": "32", "diff.commit": "33", "diff.whitespace": "41",
  "decorate.branch": "1;32", "decorate.remote": "1;31", "decorate.tag": "1;33", "decorate.stash": "1;35", "decorate.head": "1;36", "decorate.grafted": "1;34",
  "status.added": "32", "status.changed": "31", "status.untracked": "31", "status.unmerged": "31", "status.nobranch": "31", "status.localbranch": "32", "status.remotebranch": "31",
  "branch.current": "32", "branch.remote": "31", "branch.upstream": "34", "branch.worktree": "36",
  "grep.filename": "35", "grep.linenumber": "32", "grep.separator": "36", "grep.match": "1;31",
  "advice.hint": "33", "interactive.header": "1", "interactive.prompt": "1;34", "interactive.help": "1;31",
};
const NAMES: Record<string, string> = { bold: "1", dim: "2", ul: "4", reverse: "7", black: "30", red: "31", green: "32", yellow: "33", blue: "34", magenta: "35", cyan: "36", white: "37", normal: "", reset: "" };

/** What `%C(yellow bold)` and color.* settings turn into. */
export const colourCode = (words: string): string => {
  let first = true;
  const codes = words.trim().split(/\s+/).map((w) => {
    const bright = w.startsWith("bright") ? NAMES[w.slice(6)] : undefined;
    const code = bright ? String(Number(bright) + 60) : /^\d+$/.test(w) ? `38;5;${w}` : NAMES[w] ?? "";
    const isColour = bright !== undefined || /^\d+$/.test(w) || /^3\d$/.test(NAMES[w] ?? "") || w === "normal";
    if (!isColour) return code;
    const out = first ? code : code.replace(/^3/, "4");
    first = false;
    return out;
  });
  // Attributes come before colours, whatever the order they were written in.
  const attributes = codes.filter((c) => /^[1-7]$/.test(c));
  return [...attributes, ...codes.filter((c) => c && !/^[1-7]$/.test(c))].join(";");
};

export const painter = (repo: Repo | null, on: boolean): Paint => {
  if (!on) return (_, text) => text;
  return (slot, text) => {
    const set = repo?.config.get(`color.${slot}`);
    const code = set === undefined ? COLOURS[slot] : colourCode(set);
    // Lines of context have no colour, but git ends them as if they had.
    if (slot === "diff.context" && !code) return `${text}\x1b[m`;
    return code && text ? `\x1b[${code}m${text}\x1b[m` : text;
  };
};

export interface PatchOptions extends DiffOptions {
  paint: Paint;
  context?: number;
  /** Shorten ids in the "index" line; --full-index does not. */
  fullIndex?: boolean;
  prefixes?: [string, string];
  /** --word-diff */
  words?: "plain" | "color" | "porcelain";
  wordRegex?: string;
  /** --stat: columns there are for it. */
  width?: number;
  nameWidth?: number;
  graphWidth?: number;
  /** -R */
  reverse?: boolean;
  /** Keep binary files as text (-a). */
  text?: boolean;
}

export const isBinary = (text: string): boolean => text.slice(0, 8000).includes("\0");

const range = ([start, count]: [number, number]) => (count === 1 ? String(start + 1) : `${count === 0 ? start : start + 1},${count}`);
export const hunkHeader = (h: Hunk) => `@@ -${range(h.a)} +${range(h.b)} @@`;
const headerLine = (h: Hunk, { paint }: PatchOptions) => `${paint("diff.frag", hunkHeader(h))}${h.heading ? `${paint("diff.context", " ")}${paint("diff.context", h.heading)}` : ""}\n`;
const NO_NEWLINE = "\\ No newline at end of file\n";

/** One line of a hunk, coloured, with the spaces nobody sees marked. */
const drawLine = (sign: string, line: string, { paint }: PatchOptions): string => {
  const ended = line.endsWith("\n");
  const body = ended ? line.slice(0, -1) : line;
  const end = ended ? "\n" : `\n${paint("diff.context", NO_NEWLINE.trimEnd())}\n`;
  if (sign === " ") return paint("diff.context", ` ${body}`) + end;
  if (sign === "-") return paint("diff.old", `-${body}`) + end;
  const trailing = body.match(/[ \t\r]+$/)?.[0] ?? "";
  const all = body.slice(0, body.length - trailing.length);
  // Tabs that indent have no colour, unless there are spaces before them.
  const indent = all.match(/^[ \t]*\t/)?.[0] ?? "";
  const kept = all.slice(indent.length);
  return paint("diff.new", "+") + indent.replace(/ +(?=\t)/g, (s) => paint("diff.whitespace", s)) + (kept && paint("diff.new", kept)) + paint("diff.whitespace", trailing) + end;
};

export const drawHunk = (h: Hunk, a: string[], b: string[], o: PatchOptions): string => {
  let text = headerLine(h, o);
  // The lines that stay come from the new file, which matters when spaces are ignored.
  let at = h.b[0];
  const keep = (to: number) => {
    for (; at < to; at++) text += drawLine(" ", b[at], o);
  };
  for (const c of h.changes) {
    keep(c.b);
    for (let i = c.a; i < c.a + c.aCount; i++) text += drawLine("-", a[i], o);
    for (let i = c.b; i < c.b + c.bCount; i++) text += drawLine("+", b[i], o);
    at = c.b + c.bCount;
  }
  keep(h.b[0] + h.b[1]);
  return text;
};

// ---- Words -----------------------------------------------------------------------------

const drawWords = (h: Hunk, a: string[], b: string[], o: PatchOptions): string => {
  const { paint, words: style } = o;
  const signs = style === "plain" ? { "-": ["[-", "-]"], "+": ["{+", "+}"], " ": ["", ""] } : { "-": ["", ""], "+": ["", ""], " ": ["", ""] };
  const slots = { "-": "diff.old", "+": "diff.new" };
  /** Write text a line at a time: the marks do not cross line breaks. */
  const write = (sign: "-" | "+" | " ", text: string): string => {
    const pieces = text.split("\n");
    return pieces.map((p, i) => {
      const end = i === pieces.length - 1 ? "" : style === "porcelain" ? "~\n" : "\n";
      if (p === "") return end;
      const mark = (shown: string) => (sign === " " ? shown : paint(slots[sign], shown));
      return style === "porcelain" ? `${mark(sign + p)}\n${end}` : mark(signs[sign][0] + p + signs[sign][1]) + end;
    }).join("");
  };
  const wordRegex = o.wordRegex ? new RegExp(o.wordRegex, "gu") : /\S+/g;
  const wordsIn = (text: string) => [...text.matchAll(wordRegex)].filter((m) => m[0]).map((m) => ({ from: m.index!, to: m.index! + m[0].length, word: m[0] }));
  const compare = (old: string, now: string): string => {
    if (now === "") return write("-", old);
    const [x, y] = [wordsIn(old), wordsIn(now)];
    let text = "";
    let at = 0;
    for (const c of diffLines(x.map((w) => w.word), y.map((w) => w.word), o)) {
      const gone: [number, number] = c.aCount ? [x[c.a].from, x[c.a + c.aCount - 1].to] : [0, 0];
      const end = c.b === 0 ? 0 : y[c.b - 1].to;
      const added: [number, number] = c.bCount ? [y[c.b].from, y[c.b + c.bCount - 1].to] : [end, end];
      if (at !== added[0]) text += write(" ", now.slice(at, added[0]));
      if (gone[0] !== gone[1]) text += write("-", old.slice(...gone));
      if (added[0] !== added[1]) text += write("+", now.slice(...added));
      at = added[1];
    }
    return text + (at < now.length ? write(" ", now.slice(at)) : "");
  };

  let text = headerLine(h, o);
  let at = h.b[0];
  const line = (l: string) => (style === "porcelain" ? ` ${l.replace(/\n$/, "")}\n~\n` : `${l === "\n" ? "" : paint("diff.context", l.replace(/\n$/, ""))}\n`);
  for (const c of h.changes) {
    for (; at < c.b; at++) text += line(b[at]);
    text += compare(a.slice(c.a, c.a + c.aCount).join(""), b.slice(c.b, c.b + c.bCount).join(""));
    if (text && !text.endsWith("\n")) text += "\n";
    at = c.b + c.bCount;
  }
  for (; at < h.b[0] + h.b[1]; at++) text += line(b[at]);
  return text;
};

// ---- Patches -----------------------------------------------------------------------------

/** The two sides of a change, as lines and what differs. */
export const linesOfChange = (repo: Repo, c: FileChange, o: DiffOptions & { context?: number }) => {
  const [a, b] = [textOf(repo, c.old), textOf(repo, c.new)].map(splitLines);
  const changes = diffLines(a, b, { indentHeuristic: repo.config.bool("diff.indentheuristic", true), ...o });
  return { a, b, changes, hunks: hunksOf(a, b, changes, o.context ?? 3) };
};

const shortId = (repo: Repo, v: Version | undefined, o: PatchOptions) => (o.fullIndex ? v?.oid ?? ZERO : v ? repo.short(v.oid) : ZERO.slice(0, repo.abbrev));

const reversed = (c: FileChange): FileChange => ({ status: c.status === "A" ? "D" : c.status === "D" ? "A" : c.status, old: c.new, new: c.old, score: c.score });

/** a/ and b/, or what the user wants instead. Reversed, they change places. */
const prefixesOf = (repo: Repo, o: PatchOptions): [string, string] => {
  const [a, b] = o.prefixes ?? (repo.config.bool("diff.noprefix") ? ["", ""] : ["a/", "b/"]);
  return o.reverse ? [b, a] : [a, b];
};

/** The lines above the hunks: names, modes, ids. */
export const patchHeader = (repo: Repo, c: FileChange, o: PatchOptions): { head: string; files: string } => {
  const [p, q] = prefixesOf(repo, o);
  const { old, new: now } = c;
  const [from, to] = [(old ?? now)!.path, (now ?? old)!.path];
  const rows = [`diff --git ${quotePath(from, p)} ${quotePath(to, q)}`];
  if (!old) rows.push(`new file mode ${now!.mode}`);
  else if (!now) rows.push(`deleted file mode ${old.mode}`);
  else if (old.mode !== now.mode) rows.push(`old mode ${old.mode}`, `new mode ${now.mode}`);
  if (c.status === "R" || c.status === "C") {
    const verb = c.status === "R" ? "rename" : "copy";
    rows.push(`similarity index ${percent(c)}%`, `${verb} from ${quotePath(from)}`, `${verb} to ${quotePath(to)}`);
  }
  if (old?.oid !== now?.oid) rows.push(`index ${shortId(repo, old, o)}..${shortId(repo, now, o)}${old && now && old.mode === now.mode ? ` ${old.mode}` : ""}`);
  const tab = (path: string) => (/\s/.test(path) ? "\t" : "");
  const files = [`--- ${old ? quotePath(from, p) + tab(from) : "/dev/null"}`, `+++ ${now ? quotePath(to, q) + tab(to) : "/dev/null"}`];
  const draw = (list: string[]) => list.map((r) => `${o.paint("diff.meta", r)}\n`).join("");
  return { head: draw(rows), files: draw(files) };
};

const patchOf = (repo: Repo, given: FileChange, o: PatchOptions): string => {
  const c = o.reverse ? reversed(given) : given;
  if (c.status === "U") return `* Unmerged path ${pathOf(c)}\n`;
  if (c.status === "T") return patchOf(repo, { status: "D", old: c.old }, o) + patchOf(repo, { status: "A", new: c.new }, o);
  const { head, files } = patchHeader(repo, c, o);
  if (c.old?.oid === c.new?.oid) return head;
  if (!o.text && (isBinary(textOf(repo, c.old)) || isBinary(textOf(repo, c.new)))) {
    const [p, q] = prefixesOf(repo, o);
    return `${head}Binary files ${c.old ? quotePath(c.old.path, p) : "/dev/null"} and ${c.new ? quotePath(c.new.path, q) : "/dev/null"} differ\n`;
  }
  const { a, b, hunks } = linesOfChange(repo, c, o);
  // When only ignored spaces changed there is nothing to say, unless the file itself did.
  if (hunks.length === 0) return (o.space || o.ignoreBlankLines) && c.status === "M" && c.old!.mode === c.new!.mode ? "" : head;
  return head + files + hunks.map((h) => (o.words ? drawWords(h, a, b, o) : drawHunk(h, a, b, o))).join("");
};

export const patch = (repo: Repo, changes: FileChange[], o: PatchOptions): string => changes.map((c) => patchOf(repo, c, o)).join("");

// ---- Counts ------------------------------------------------------------------------------

export interface FileCount {
  name: string;
  added: number;
  deleted: number;
  binary?: [before: number, after: number];
  unmerged?: boolean;
}

/** "src/{old => new}/file.ts" */
export const movedName = (from: string, to: string): string => {
  if (from.includes('"') || to.includes('"')) return `${from} => ${to}`;
  let start = 0;
  for (let i = 0; i < from.length && i < to.length && from[i] === to[i]; i++) if (from[i] === "/") start = i + 1;
  let end = 0;
  const floor = start === 0 ? 0 : start - 1;
  for (let i = 1; from.length - i >= floor && to.length - i >= floor && from[from.length - i] === to[to.length - i]; i++) if (from[from.length - i] === "/") end = i;
  const middle = (s: string) => s.slice(start, Math.max(start, s.length - end));
  const [x, y] = [middle(from), middle(to)];
  return start + end === 0 ? `${from} => ${to}` : `${from.slice(0, start)}{${x} => ${y}}${end ? from.slice(from.length - end) : ""}`;
};

export const countChanges = (repo: Repo, changes: FileChange[], o: PatchOptions): FileCount[] =>
  changes.map((given): FileCount => {
    const c = o.reverse ? reversed(given) : given;
    const moved = c.status === "R" || c.status === "C";
    const name = moved ? movedName(quotePath(c.old!.path), quotePath(c.new!.path)) : quotePath(pathOf(c));
    if (c.status === "U") return { name, added: 0, deleted: 0, unmerged: true };
    const [x, y] = [textOf(repo, c.old), textOf(repo, c.new)];
    if (isBinary(x) || isBinary(y)) return { name, added: 0, deleted: 0, binary: [byteLength(x), byteLength(y)] };
    const counted = c.old?.oid === c.new?.oid ? [] : linesOfChange(repo, c, o).hunks.flatMap((h) => h.changes);
    return { name, added: counted.reduce((n, d) => n + d.bCount, 0), deleted: counted.reduce((n, d) => n + d.aCount, 0) };
  }).filter((c, i) => !((o.space || o.ignoreBlankLines) && c.added + c.deleted === 0 && !c.binary && !c.unmerged && changes[i].status === "M"));

export const shortStat = (counts: FileCount[]): string => {
  const files = counts.filter((c) => !c.unmerged).length;
  const sum = (key: "added" | "deleted") => counts.reduce((n, c) => n + c[key], 0);
  const [added, deleted] = [sum("added"), sum("deleted")];
  if (files === 0) return " 0 files changed\n";
  return ` ${files} ${plural(files, "file")} changed${added || !deleted ? `, ${added} ${plural(added, "insertion")}(+)` : ""}${deleted || !added ? `, ${deleted} ${plural(deleted, "deletion")}(-)` : ""}\n`;
};

export const stat = (counts: FileCount[], o: PatchOptions): string => {
  if (counts.length === 0) return "";
  const most = Math.max(...counts.map((c) => c.added + c.deleted));
  const binWidth = Math.max(0, ...counts.map((c) => (c.unmerged ? 8 : c.binary ? 14 + String(c.binary[0]).length + String(c.binary[1]).length : 0)));
  let nameWidth = Math.max(...counts.map((c) => Array.from(c.name).length));
  if (o.nameWidth) nameWidth = Math.min(nameWidth, o.nameWidth);
  const numberWidth = Math.max(String(most).length, binWidth && counts.some((c) => c.binary) ? 3 : 0);
  const width = Math.max(o.width ?? 80, 22 + numberWidth);
  let graph = most + 4 > binWidth ? most : binWidth - 4;
  if (o.graphWidth) graph = Math.min(graph, o.graphWidth);
  if (nameWidth + numberWidth + 6 + graph > width) {
    const share = Math.floor((width * 3) / 8) - numberWidth - 6;
    if (graph > share) graph = Math.max(6, share);
    if (nameWidth > width - numberWidth - 6 - graph) nameWidth = width - numberWidth - 6 - graph;
    else graph = width - numberWidth - 6 - nameWidth;
  }
  const scale = (n: number) => (n ? 1 + Math.floor((n * (graph - 1)) / most) : 0);
  return counts.map((c) => {
    let name = Array.from(c.name);
    let before = "";
    if (name.length > nameWidth) {
      before = "...";
      name = name.slice(name.length - (nameWidth - 3));
      const slash = name.indexOf("/");
      if (slash !== -1) name = name.slice(slash);
    }
    const label = ` ${before}${name.join("").padEnd(nameWidth - before.length)} | `;
    if (c.unmerged) return `${label}Unmerged\n`;
    if (c.binary) return `${label}${"Bin".padStart(numberWidth)}${c.binary[0] === c.binary[1] && c.binary[0] === 0 ? "" : ` ${o.paint("diff.old", String(c.binary[0]))} -> ${o.paint("diff.new", String(c.binary[1]))} bytes`}\n`;
    let [added, deleted] = [c.added, c.deleted];
    if (graph <= most) {
      let total = scale(added + deleted);
      if (total < 2 && added && deleted) total = 2;
      if (added < deleted) {
        added = scale(added);
        deleted = total - added;
      } else {
        deleted = scale(deleted);
        added = total - deleted;
      }
    }
    const total = c.added + c.deleted;
    return `${label}${String(total).padStart(numberWidth)}${total ? " " : ""}${o.paint("diff.new", "+".repeat(added))}${o.paint("diff.old", "-".repeat(deleted))}\n`;
  }).join("") + shortStat(counts);
};

export const numstat = (repo: Repo, changes: FileChange[], o: PatchOptions): string =>
  countChanges(repo, changes, o).map((c) => (c.binary ? `-\t-\t${c.name}\n` : `${c.added}\t${c.deleted}\t${c.name}\n`)).join("");

/** create mode, delete mode, rename: what `git commit` and `git merge` say after the counts. */
export const summary = (changes: FileChange[]): string =>
  changes.map((c) => {
    if (c.status === "A") return ` create mode ${c.new!.mode} ${quotePath(c.new!.path)}\n`;
    if (c.status === "D") return ` delete mode ${c.old!.mode} ${quotePath(c.old!.path)}\n`;
    const mode = c.old && c.new && c.old.mode !== c.new.mode ? ` mode change ${c.old.mode} => ${c.new.mode}` : "";
    if (c.status === "R" || c.status === "C") return ` ${c.status === "R" ? "rename" : "copy"} ${movedName(quotePath(c.old!.path), quotePath(c.new!.path))} (${percent(c)}%)\n${mode && `${mode}\n`}`;
    return mode && `${mode} ${quotePath(pathOf(c))}\n`;
  }).join("");

/** The letter of a change, with how alike the two files are when it moved. */
export const statusLetter = (c: FileChange) => (c.status === "R" || c.status === "C" ? c.status + String(Math.floor(((c.score ?? 0) * 100) / MAX_SCORE)).padStart(3, "0") : c.status);

export const nameStatus = (changes: FileChange[]): string =>
  changes.map((c) => `${statusLetter(c)}\t${c.status === "R" || c.status === "C" ? `${quotePath(c.old!.path)}\t` : ""}${quotePath(pathOf(c))}\n`).join("");

/** ":100644 100644 abc1234 def5678 M\tfile": --raw. */
export const raw = (repo: Repo, changes: FileChange[]): string =>
  changes.map((c) => {
    // What is only in the working tree has no id yet.
    const id = (v?: Version) => (v && !v.work ? repo.short(v.oid) : ZERO.slice(0, 7));
    const mode = (v?: Version) => v?.mode.padStart(6, "0") ?? "000000";
    return `:${mode(c.old)} ${mode(c.new)} ${id(c.old)} ${id(c.new)} ${nameStatus([c])}`;
  }).join("");
