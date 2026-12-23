/** Joins two versions of a text that come from the same one, with git's conflict markers where they disagree. */
import { Change, DiffOptions, diffLines, splitLines } from "./xdiff";

export interface MergeOptions {
  /** What goes after <<<<<<<, ||||||| and >>>>>>>. */
  labels: { ours: string; base?: string; theirs: string };
  style?: "merge" | "diff3" | "zdiff3";
  /** Whose side wins a conflict. */
  favor?: "ours" | "theirs" | "union";
  markerSize?: number;
  /** Merges of branches use histogram. */
  algorithm?: DiffOptions["algorithm"];
}

/** Lines of the base, ours and theirs that go together, and which side to take. */
interface Region {
  take: "conflict" | "ours" | "theirs" | "same";
  base: [number, number];
  ours: [number, number];
  theirs: [number, number];
}

/** Where the two sides changed, as xdiff works it out. */
const regionsOf = (one: Change[], two: Change[], ours: string[], theirs: string[], lengths: [base: number, ours: number, theirs: number], eager: boolean): Region[] => {
  const found: Region[] = [];
  const add = (take: Region["take"], base: number, bCount: number, o: number, oCount: number, t: number, tCount: number) => {
    const last = found[found.length - 1];
    if (last && (o <= last.ours[0] + last.ours[1] || t <= last.theirs[0] + last.theirs[1])) {
      if (last.take !== take) last.take = "conflict";
      last.base[1] = base + bCount - last.base[0];
      last.ours[1] = o + oCount - last.ours[0];
      last.theirs[1] = t + tCount - last.theirs[0];
    } else found.push({ take, base: [base, bCount], ours: [o, oCount], theirs: [t, tCount] });
  };
  const onlyOurs = (x: Change, shift: number) => add("ours", x.a, x.aCount, x.b, x.bCount, x.a + shift, x.aCount);
  const onlyTheirs = (y: Change, shift: number) => add("theirs", y.a, y.aCount, y.a + shift, y.aCount, y.b, y.bCount);
  let [i, j] = [0, 0];
  while (i < one.length && j < two.length) {
    const [x, y] = [one[i], two[j]];
    if (x.a + x.aCount < y.a) {
      onlyOurs(x, y.b - y.a);
      i++;
      continue;
    }
    if (y.a + y.aCount < x.a) {
      onlyTheirs(y, x.b - x.a);
      j++;
      continue;
    }
    const same = eager && x.a === y.a && x.aCount === y.aCount && x.bCount === y.bCount && ours.slice(x.b, x.b + x.bCount).every((l, k) => l === theirs[y.b + k]);
    if (!same) {
      const off = x.a - y.a;
      const after = off + x.aCount - y.aCount;
      const [b, o, t] = off > 0 ? [x.a - off, x.b - off, y.b] : [x.a, x.b, y.b + off];
      const grow = Math.max(0, -after);
      add("conflict", b, x.a + x.aCount - b + grow, o, x.b + x.bCount - o + grow, t, y.b + y.bCount - t + Math.max(0, after));
    }
    const [endX, endY] = [x.a + x.aCount, y.a + y.aCount];
    if (endX >= endY) j++;
    if (endY >= endX) i++;
  }
  for (; i < one.length; i++) onlyOurs(one[i], lengths[2] - lengths[0]);
  for (; j < two.length; j++) onlyTheirs(two[j], lengths[1] - lengths[0]);
  return found;
};

/** Leave out of a conflict the lines both sides have. */
const refine = (regions: Region[], ours: string[], theirs: string[], diff: DiffOptions): Region[] =>
  regions.flatMap((r) => {
    if (r.take !== "conflict" || r.ours[1] === 0 || r.theirs[1] === 0) return [r];
    const inner = diffLines(ours.slice(r.ours[0], r.ours[0] + r.ours[1]), theirs.slice(r.theirs[0], r.theirs[0] + r.theirs[1]), diff);
    if (inner.length === 0) return [{ ...r, take: "same" as const }];
    return inner.map((c): Region => ({ take: "conflict", base: r.base, ours: [r.ours[0] + c.a, c.aCount], theirs: [r.theirs[0] + c.b, c.bCount] }));
  });

/** zdiff3: only the lines both sides share at the start and the end of a conflict go out. */
const trim = (regions: Region[], ours: string[], theirs: string[]): Region[] =>
  regions.map((r) => {
    if (r.take !== "conflict") return r;
    let [o, oCount] = r.ours;
    let [t, tCount] = r.theirs;
    while (oCount && tCount && ours[o] === theirs[t]) [o, oCount, t, tCount] = [o + 1, oCount - 1, t + 1, tCount - 1];
    while (oCount && tCount && ours[o + oCount - 1] === theirs[t + tCount - 1]) [oCount, tCount] = [oCount - 1, tCount - 1];
    return { ...r, ours: [o, oCount], theirs: [t, tCount] };
  });

/** Conflicts with three lines or fewer between them read better as one. */
const joinClose = (regions: Region[]): Region[] => {
  const joined: Region[] = [];
  for (const r of regions) {
    const last = joined[joined.length - 1];
    if (last?.take === "conflict" && r.take === "conflict" && r.ours[0] - (last.ours[0] + last.ours[1]) <= 3) {
      last.ours = [last.ours[0], r.ours[0] + r.ours[1] - last.ours[0]];
      last.theirs = [last.theirs[0], r.theirs[0] + r.theirs[1] - last.theirs[0]];
    } else joined.push({ ...r });
  }
  return joined;
};

export const merge3 = (base: string, ours: string, theirs: string, options: MergeOptions): { text: string; conflicts: number } => {
  const [b, o, t] = [base, ours, theirs].map(splitLines);
  const diff: DiffOptions = { algorithm: options.algorithm ?? "histogram" };
  const one = diffLines(b, o, diff);
  const two = diffLines(b, t, diff);
  if (one.length === 0) return { text: theirs, conflicts: 0 };
  if (two.length === 0) return { text: ours, conflicts: 0 };
  const { style = "merge", favor, labels, markerSize = 7 } = options;
  let regions = regionsOf(one, two, o, t, [b.length, o.length, t.length], true);
  if (style === "zdiff3") regions = trim(regions, o, t);
  else if (style === "merge") regions = joinClose(refine(regions, o, t, diff));

  const mark = (c: string, label?: string) => c.repeat(markerSize) + (label ? ` ${label}` : "") + "\n";
  const part = (lines: string[], [from, count]: [number, number], close = true) => {
    const text = lines.slice(from, from + count).join("");
    return close && text && !text.endsWith("\n") ? `${text}\n` : text;
  };
  let text = "";
  let at = 0;
  let conflicts = 0;
  for (const r of regions) {
    if (r.take === "same") continue;
    const take = r.take === "conflict" ? favor ?? "conflict" : r.take;
    text += part(o, [at, r.ours[0] - at], false);
    if (take === "conflict") {
      conflicts++;
      text += mark("<", labels.ours) + part(o, r.ours);
      if (style !== "merge") text += mark("|", labels.base) + part(b, r.base);
      text += mark("=") + part(t, r.theirs) + mark(">", labels.theirs);
    } else {
      if (take !== "theirs") text += part(o, r.ours, take === "union");
      if (take !== "ours") text += part(t, r.theirs, false);
    }
    at = r.ours[0] + r.ours[1];
  }
  return { text: text + part(o, [at, o.length - at], false), conflicts };
};
