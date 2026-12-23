/**
 * The differences between two texts, line by line: the algorithms git uses
 * (Myers, and histogram for merges), with the same choices where there are
 * several answers, so the hunks are the ones the real git prints.
 */

export interface DiffOptions {
  algorithm?: "myers" | "histogram";
  /** Slide a change to where the indentation says it belongs. */
  indentHeuristic?: boolean;
  /** -w, -b, --ignore-space-at-eol */
  space?: "all" | "change" | "eol";
  ignoreBlankLines?: boolean;
}

/** A stretch of lines that was replaced: from `a`, `aCount` lines, by `bCount` lines from `b`. */
export interface Change {
  a: number;
  aCount: number;
  b: number;
  bCount: number;
  /** Only blank lines, and those do not count: it shows if it is next to one that does. */
  ignored?: boolean;
}

/** Lines with their line breaks, so that a missing last one counts as a difference. */
export const splitLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

const clean = (line: string, space: DiffOptions["space"]): string => {
  switch (space) {
    case "all":
      return line.replace(/\s+/g, "");
    case "change":
      return line.replace(/\s+$/, "").replace(/\s+/g, " ");
    case "eol":
      return line.replace(/\s+$/, "");
    default:
      return line;
  }
};

/** One of the two files: a number per line, the same for equal lines, and which lines changed. */
interface Side {
  text: string[];
  ids: number[];
  changed: Uint8Array;
}

// ---- Myers -------------------------------------------------------------------

/** Where to cut a box in two: in the middle of its shortest edit script. */
const split = (a: number[], a0: number, a1: number, b: number[], b0: number, b1: number): [number, number] => {
  const min = a0 - b1;
  const max = a1 - b0;
  const forward = new Map<number, number>([[a0 - b0, a0]]);
  const backward = new Map<number, number>([[a1 - b1, a1]]);
  const middle = [a0 - b0, a1 - b1];
  const odd = ((middle[0] - middle[1]) & 1) !== 0;
  let [fmin, fmax, bmin, bmax] = [middle[0], middle[0], middle[1], middle[1]];
  for (;;) {
    if (fmin > min) forward.set(--fmin - 1, -1);
    else fmin++;
    if (fmax < max) forward.set(++fmax + 1, -1);
    else fmax--;
    for (let d = fmax; d >= fmin; d -= 2) {
      let i = forward.get(d - 1)! >= forward.get(d + 1)! ? forward.get(d - 1)! + 1 : forward.get(d + 1)!;
      while (i < a1 && i - d < b1 && a[i] === b[i - d]) i++;
      forward.set(d, i);
      if (odd && bmin <= d && d <= bmax && backward.get(d)! <= i) return [i, i - d];
    }
    if (bmin > min) backward.set(--bmin - 1, Infinity);
    else bmin++;
    if (bmax < max) backward.set(++bmax + 1, Infinity);
    else bmax--;
    for (let d = bmax; d >= bmin; d -= 2) {
      let i = backward.get(d - 1)! < backward.get(d + 1)! ? backward.get(d - 1)! : backward.get(d + 1)! - 1;
      while (i > a0 && i - d > b0 && a[i - 1] === b[i - d - 1]) i--;
      backward.set(d, i);
      if (!odd && fmin <= d && d <= fmax && i <= forward.get(d)!) return [i, i - d];
    }
  }
};

/** Lines that a file does not share with the other are left out before the search, and so are those that repeat too much. */
const candidates = (side: Side, start: number, end: number, seen: Map<number, number>): number[] => {
  let limit = 1;
  for (let n = side.ids.length; n > 0; n >>= 2) limit <<= 1;
  limit = Math.min(limit, 1024);
  const kind = side.ids.map((id) => {
    const n = seen.get(id) ?? 0;
    return n === 0 ? 0 : n >= limit ? 2 : 1;
  });
  const lonely = (i: number): boolean => {
    const count = (step: number, stop: number) => {
      let [unmatched, repeated] = [0, 1];
      for (let k = i + step; step < 0 ? k >= stop : k <= stop; k += step) {
        if (kind[k] === 0) unmatched++;
        else if (kind[k] === 2) repeated++;
        else break;
      }
      return [unmatched, repeated];
    };
    const [before, repeatedBefore] = count(-1, Math.max(start, i - 100));
    if (before === 0) return false;
    const [after, repeatedAfter] = count(1, Math.min(end, i + 100));
    if (after === 0) return false;
    const repeated = repeatedBefore + repeatedAfter;
    return repeated * 4 < repeated + before + after;
  };
  const kept: number[] = [];
  for (let i = start; i <= end; i++) {
    if (kind[i] === 1 || (kind[i] === 2 && !lonely(i))) kept.push(i);
    else side.changed[i] = 1;
  }
  return kept;
};

const counts = (ids: number[]) => {
  const n = new Map<number, number>();
  for (const id of ids) n.set(id, (n.get(id) ?? 0) + 1);
  return n;
};

const myers = (a: Side, b: Side): void => {
  let start = 0;
  const shortest = Math.min(a.ids.length, b.ids.length);
  while (start < shortest && a.ids[start] === b.ids[start]) start++;
  let tail = 0;
  while (tail < shortest - start && a.ids[a.ids.length - 1 - tail] === b.ids[b.ids.length - 1 - tail]) tail++;
  const keptA = candidates(a, start, a.ids.length - 1 - tail, counts(b.ids));
  const keptB = candidates(b, start, b.ids.length - 1 - tail, counts(a.ids));
  const [x, y] = [keptA.map((i) => a.ids[i]), keptB.map((i) => b.ids[i])];
  const compare = (a0: number, a1: number, b0: number, b1: number): void => {
    while (a0 < a1 && b0 < b1 && x[a0] === y[b0]) {
      a0++;
      b0++;
    }
    while (a0 < a1 && b0 < b1 && x[a1 - 1] === y[b1 - 1]) {
      a1--;
      b1--;
    }
    if (a0 === a1) for (; b0 < b1; b0++) b.changed[keptB[b0]] = 1;
    else if (b0 === b1) for (; a0 < a1; a0++) a.changed[keptA[a0]] = 1;
    else {
      const [i, j] = split(x, a0, a1, y, b0, b1);
      compare(a0, i, b0, j);
      compare(i, a1, j, b1);
    }
  };
  compare(0, x.length, 0, y.length);
};

// ---- Histogram ---------------------------------------------------------------

const MAX_CHAIN = 64;

/** Split on the common stretch whose lines repeat the least, then on both sides of it. Lines count from 0, ends included. */
const histogram = (a: Side, b: Side, a0: number, a1: number, b0: number, b1: number): void => {
  while (a0 <= a1 || b0 <= b1) {
    const markAll = () => {
      for (let i = a0; i <= a1; i++) a.changed[i] = 1;
      for (let i = b0; i <= b1; i++) b.changed[i] = 1;
    };
    if (a0 > a1 || b0 > b1) return markAll();

    const places = new Map<number, number[]>();
    for (let i = a0; i <= a1; i++) {
      const list = places.get(a.ids[i]);
      if (list) list.push(i);
      else places.set(a.ids[i], [i]);
    }
    const times = (i: number) => places.get(a.ids[i])!.length;
    let best: { a: [number, number]; b: [number, number] } | null = null;
    let least = MAX_CHAIN + 1;
    let common = false;
    for (let at = b0; at <= b1; ) {
      let next = at + 1;
      const list = places.get(b.ids[at]);
      if (list) common = true;
      if (list && list.length <= least) {
        for (let k = 0; k < list.length; ) {
          let [as, ae, bs, be, rare] = [list[k], list[k], at, at, list.length];
          while (a0 < as && b0 < bs && a.ids[as - 1] === b.ids[bs - 1]) {
            as--;
            bs--;
            rare = Math.min(rare, times(as));
          }
          while (ae < a1 && be < b1 && a.ids[ae + 1] === b.ids[be + 1]) {
            ae++;
            be++;
            rare = Math.min(rare, times(ae));
          }
          next = Math.max(next, be + 1);
          if (!best || best.a[1] - best.a[0] < ae - as || rare < least) {
            best = { a: [as, ae], b: [bs, be] };
            least = rare;
          }
          do k++;
          while (k < list.length && list[k] <= ae);
        }
      }
      at = next;
    }
    if (common && least > MAX_CHAIN) {
      // Everything repeats too much: the classic way, on this part alone.
      const part = (s: Side, from: number, to: number): Side => ({ text: s.text.slice(from, to + 1), ids: s.ids.slice(from, to + 1), changed: new Uint8Array(to - from + 1) });
      const [x, y] = [part(a, a0, a1), part(b, b0, b1)];
      myers(x, y);
      a.changed.set(x.changed, a0);
      b.changed.set(y.changed, b0);
      return;
    }
    if (!best) return markAll();
    histogram(a, b, a0, best.a[0] - 1, b0, best.b[0] - 1);
    a0 = best.a[1] + 1;
    b0 = best.b[1] + 1;
  }
};

// ---- Sliding changes to the best place -----------------------------------------

const indentOf = (line: string): number => {
  let n = 0;
  for (const c of line) {
    if (!/\s/.test(c)) return n;
    if (c === " ") n++;
    else if (c === "\t") n += 8 - (n % 8);
    if (n >= 200) return 200;
  }
  return -1;
};

interface Score {
  indent: number;
  penalty: number;
}

/** How bad it would look to start or end a change before line `at`. The weights are git's. */
const addSplit = (text: string[], at: number, score: Score): void => {
  const look = (step: number): [blanks: number, indent: number] => {
    for (let i = at + step, blanks = 0; i >= 0 && i < text.length; i += step) {
      const indent = indentOf(text[i]);
      if (indent !== -1) return [blanks, indent];
      if (++blanks === 20) return [blanks, 0];
    }
    const blanks = step < 0 ? at : Math.max(0, text.length - at - 1);
    return [blanks, -1];
  };
  const end = at >= text.length;
  const own = end ? -1 : indentOf(text[at]);
  const [blanksBefore, before] = look(-1);
  const [blanksAfter, after] = look(1);
  if (before === -1 && blanksBefore === 0) score.penalty += 1;
  if (end) score.penalty += 21;
  const following = own === -1 ? 1 + blanksAfter : 0;
  const blanks = blanksBefore + following;
  score.penalty += -30 * blanks + 6 * following;
  const indent = own !== -1 ? own : after;
  score.indent += indent;
  if (indent === -1 || before === -1 || indent === before) return;
  if (indent > before) score.penalty += blanks ? 10 : -4;
  else if (after !== -1 && after > indent) score.penalty += blanks ? 17 : 24;
  else score.penalty += blanks ? 17 : 23;
};

/** A run of changed lines; it may be empty. */
class Group {
  start = 0;
  end = 0;
  constructor(private side: Side) {
    while (this.side.changed[this.end]) this.end++;
  }
  next(): boolean {
    if (this.end === this.side.ids.length) return false;
    this.start = this.end = this.end + 1;
    while (this.side.changed[this.end]) this.end++;
    return true;
  }
  previous(): void {
    this.end = this.start = this.start - 1;
    while (this.start > 0 && this.side.changed[this.start - 1]) this.start--;
  }
  down(): boolean {
    const { ids, changed } = this.side;
    if (this.end >= ids.length || ids[this.start] !== ids[this.end]) return false;
    changed[this.start++] = 0;
    changed[this.end++] = 1;
    while (changed[this.end]) this.end++;
    return true;
  }
  up(): boolean {
    const { ids, changed } = this.side;
    if (this.start === 0 || ids[this.start - 1] !== ids[this.end - 1]) return false;
    changed[--this.start] = 1;
    changed[--this.end] = 0;
    while (this.start > 0 && changed[this.start - 1]) this.start--;
    return true;
  }
}

/** A change next to lines like its own could be in several places. Choose one. */
const compact = (side: Side, other: Side, byIndent: boolean): void => {
  const group = new Group(side);
  const facing = new Group(other);
  do {
    if (group.end !== group.start) {
      let size: number;
      let earliest: number;
      let matching: number;
      do {
        size = group.end - group.start;
        matching = -1;
        while (group.up()) facing.previous();
        earliest = group.end;
        if (facing.end > facing.start) matching = group.end;
        while (group.down()) {
          facing.next();
          if (facing.end > facing.start) matching = group.end;
        }
      } while (size !== group.end - group.start);

      const back = () => {
        group.up();
        facing.previous();
      };
      if (group.end !== earliest) {
        if (matching !== -1) while (facing.end === facing.start) back();
        else if (byIndent) {
          let best = -1;
          let bestScore: Score = { indent: 0, penalty: 0 };
          for (let at = Math.max(earliest, group.end - size - 1, group.end - 100); at <= group.end; at++) {
            const score: Score = { indent: 0, penalty: 0 };
            addSplit(side.text, at, score);
            addSplit(side.text, at - size, score);
            if (best === -1 || 60 * Math.sign(score.indent - bestScore.indent) + score.penalty - bestScore.penalty <= 0) {
              best = at;
              bestScore = score;
            }
          }
          while (group.end > best) back();
        }
      }
    }
    facing.next();
  } while (group.next());
};

// ---- Putting it together --------------------------------------------------------

export const diffLines = (a: string[], b: string[], options: DiffOptions = {}): Change[] => {
  const ids = new Map<string, number>();
  const sideOf = (text: string[]): Side => ({
    text,
    ids: text.map((l) => {
      const key = clean(l, options.space);
      let id = ids.get(key);
      if (id === undefined) ids.set(key, (id = ids.size));
      return id;
    }),
    changed: new Uint8Array(text.length + 1),
  });
  const [x, y] = [sideOf(a), sideOf(b)];
  if (options.algorithm === "histogram") histogram(x, y, 0, a.length - 1, 0, b.length - 1);
  else myers(x, y);
  compact(x, y, options.indentHeuristic ?? false);
  compact(y, x, options.indentHeuristic ?? false);

  const changes: Change[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length; i++, j++) {
    const change: Change = { a: i, aCount: 0, b: j, bCount: 0 };
    while (i < a.length && x.changed[i]) i++;
    while (j < b.length && y.changed[j]) j++;
    change.aCount = i - change.a;
    change.bCount = j - change.b;
    if (change.aCount || change.bCount) changes.push(change);
  }
  if (!options.ignoreBlankLines) return changes;
  const blank = (lines: string[]) => lines.every((l) => (options.space ? !/\S/.test(l) : l.length <= 1));
  return changes.map((c) => ({ ...c, ignored: blank(a.slice(c.a, c.a + c.aCount)) && blank(b.slice(c.b, c.b + c.bCount)) }));
};

export interface Hunk {
  a: [start: number, count: number];
  b: [start: number, count: number];
  changes: Change[];
  /** The line above that names the function or section it is in. */
  heading: string;
}

const HEADING = /^[A-Za-z_$]/;

const gapBetween = (before: Change, after: Change) => after.a - (before.a + before.aCount);

/** The next changes that share a hunk: those that are close. Ignored ones only count next to others. */
const nextGroup = (changes: Change[], start: number, context: number): { start: number; end: number } | null => {
  for (let i = start; changes[i]?.ignored; i++) if (!changes[i + 1] || gapBetween(changes[i], changes[i + 1]) >= context) start = i + 1;
  if (!changes[start]) return null;
  let last = start;
  let skipped = 0;
  for (let i = start + 1; i < changes.length; i++) {
    const change = changes[i];
    const gap = gapBetween(changes[i - 1], change);
    if (gap > context * 2) break;
    const near = gap < context;
    const far = last !== i - 1 && change.a + skipped - (changes[last].a + changes[last].aCount) > context * 2;
    if (!near && far) break;
    if (!change.ignored || (near && last === i - 1)) {
      last = i;
      skipped = 0;
    } else skipped += change.bCount;
  }
  return { start, end: last + 1 };
};

/** Changes with their context; those that are close share a hunk. */
export const hunksOf = (a: string[], b: string[], changes: Change[], context = 3): Hunk[] => {
  const groups: Change[][] = [];
  for (let group = nextGroup(changes, 0, context); group; group = nextGroup(changes, group.end, context)) groups.push(changes.slice(group.start, group.end));
  let heading = "";
  let searched = -1;
  return groups.map((group) => {
    const [first, last] = [group[0], group[group.length - 1]];
    const before = Math.min(context, first.a, first.b);
    const [a0, b0] = [first.a - before, first.b - before];
    const after = Math.min(context, a.length - last.a - last.aCount, b.length - last.b - last.bCount);
    for (let i = a0 - 1; i > searched; i--) {
      if (!HEADING.test(a[i])) continue;
      heading = a[i].slice(0, 80).trimEnd();
      break;
    }
    searched = a0 - 1;
    return { a: [a0, last.a + last.aCount + after - a0], b: [b0, last.b + last.bCount + after - b0], changes: group, heading };
  });
};
