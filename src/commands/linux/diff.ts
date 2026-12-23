import { Command } from "@/types/types";
import { badFlag, baseName, CommandFs, err, joinPath, lines, linesOf, parseFlags } from "./util";

/** A stretch of lines: kept, or `from` replaced by `to`. Indices are half-open. */
interface Hunk {
  a: [number, number];
  b: [number, number];
}

/** The smallest set of changes, by longest common subsequence. */
const changes = (a: string[], b: string[], same: (x: string, y: string) => boolean): Hunk[] => {
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) table[i][j] = same(a[i], b[j]) ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(a[i], b[j])) {
      i++;
      j++;
      continue;
    }
    const start: [number, number] = [i, j];
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && same(a[i], b[j]))) {
      if (j >= b.length || (i < a.length && table[i + 1][j] >= table[i][j + 1])) i++;
      else j++;
    }
    hunks.push({ a: [start[0], i], b: [start[1], j] });
  }
  return hunks;
};

const normal = (a: string[], b: string[], hunks: Hunk[]): string[] =>
  hunks.flatMap(({ a: [a1, a2], b: [b1, b2] }) => {
    const range = (from: number, to: number) => (to - from <= 1 ? String(to) : `${from + 1},${to}`);
    const kind = a1 === a2 ? "a" : b1 === b2 ? "d" : "c";
    return [
      range(a1, a2) + kind + range(b1, b2),
      ...a.slice(a1, a2).map((l) => `< ${l}`),
      ...(kind === "c" ? ["---"] : []),
      ...b.slice(b1, b2).map((l) => `> ${l}`),
    ];
  });

const unified = (a: string[], b: string[], hunks: Hunk[], context: number): string[] => {
  const groups: Hunk[][] = [];
  for (const h of hunks) {
    const last = groups[groups.length - 1];
    if (last && h.a[0] - last[last.length - 1].a[1] <= context * 2) last.push(h);
    else groups.push([h]);
  }
  return groups.flatMap((g) => {
    const from = Math.max(0, g[0].a[0] - context);
    const to = Math.min(a.length, g[g.length - 1].a[1] + context);
    const bFrom = g[0].b[0] - (g[0].a[0] - from);
    const bTo = g[g.length - 1].b[1] + (to - g[g.length - 1].a[1]);
    const range = (start: number, end: number) => (end - start === 1 ? String(end) : `${end === start ? start : start + 1},${end - start}`);
    const body: string[] = [];
    let at = from;
    for (const h of g) {
      body.push(...a.slice(at, h.a[0]).map((l) => ` ${l}`), ...a.slice(...h.a).map((l) => `-${l}`), ...b.slice(...h.b).map((l) => `+${l}`));
      at = h.a[1];
    }
    body.push(...a.slice(at, to).map((l) => ` ${l}`));
    return [`@@ -${range(from, to)} +${range(bFrom, bTo)} @@`, ...body];
  });
};

/** What `diff -u` prints about two texts, after the names of the files. */
export const diffLines = (one: string, two: string): string => {
  const [a, b] = [linesOf(one), linesOf(two)];
  return unified(a, b, changes(a, b, (x, y) => x === y), 3).map((l) => `${l}\n`).join("");
};

const stamp = (d: Date) => {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};

export const diff: Command = {
  name: "diff",
  description: "Show how two files differ",
  execute: (args, fs: CommandFs, _history, stdin) => {
    const f = parseFlags(args, { bool: "uqriwbBsN", value: "U", long: ["unified", "brief", "recursive", "ignore-case", "ignore-all-space", "color"] });
    const trouble = (message: string) => {
      fs.status = 2;
      return [err(message)];
    };
    if (f.unknown) return trouble(badFlag("diff", f.unknown).content);
    if (f.operands.length !== 2) return trouble(`diff: ${f.operands.length < 2 ? `missing operand${f.operands.length ? ` after '${f.operands[0]}'` : ""}` : `extra operand '${f.operands[2]}'`}\ndiff: Try 'diff --help' for more information.`);

    const same = (x: string, y: string) => {
      const clean = (s: string) => {
        if (f.has("w", "ignore-all-space")) s = s.replace(/\s+/g, "");
        else if (f.has("b")) s = s.replace(/\s+/g, " ").trimEnd();
        return f.has("i", "ignore-case") ? s.toLowerCase() : s;
      };
      return clean(x) === clean(y);
    };

    const problems: string[] = [];
    const compare = (one: string, two: string, title = false): string[] => {
      const read = (name: string) => {
        if (name === "-") return stdin ?? "";
        const file = fs.readForRedirect(name);
        if ("content" in file) return file.content;
        problems.push(`diff: ${name}: ${file.error}`);
        return null;
      };
      const [x, y] = [read(one), read(two)];
      if (x === null || y === null) return [];
      const [a, b] = [linesOf(x), linesOf(y)];
      const hunks = changes(a, b, same);
      if (hunks.length === 0) return f.has("s") ? [`Files ${one} and ${two} are identical`] : [];
      if (f.has("q", "brief")) return [`Files ${one} and ${two} differ`];
      const head = title ? [`diff ${args.filter((w) => w.startsWith("-")).join(" ")} ${one} ${two}`] : [];
      if (!f.has("u", "U", "unified")) return [...head, ...normal(a, b, hunks)];
      const when = (name: string) => `${name}\t${stamp(fs.getFile(name)?.modified ?? new Date())}`;
      return [...head, `--- ${when(one)}`, `+++ ${when(two)}`, ...unified(a, b, hunks, Number(f.get("U") ?? 3))];
    };

    const directories = (one: string, two: string): string[] => {
      const names = (dir: string) => fs.getDirectory(dir).map((i) => i.name);
      const [a, b] = [names(one), names(two)];
      return [...new Set([...a, ...b])].sort().flatMap((n) => {
        if (!b.includes(n)) return [`Only in ${one}: ${n}`];
        if (!a.includes(n)) return [`Only in ${two}: ${n}`];
        const [x, y] = [joinPath(one, n), joinPath(two, n)];
        const both = [fs.isDirectory(x), fs.isDirectory(y)];
        if (both[0] && both[1]) return f.has("r", "recursive") ? directories(x, y) : [`Common subdirectories: ${x} and ${y}`];
        return both[0] || both[1] ? [`File ${x} is a ${both[0] ? "directory" : "regular file"} while file ${y} is a ${both[1] ? "directory" : "regular file"}`] : compare(x, y, true);
      });
    };

    let [one, two] = f.operands;
    let result: string[];
    if (fs.isDirectory(one) && fs.isDirectory(two)) result = directories(one, two);
    else {
      if (fs.isDirectory(one)) one = joinPath(one, baseName(two));
      else if (fs.isDirectory(two)) two = joinPath(two, baseName(one));
      result = compare(one, two);
    }
    // 0: equal, 1: different, 2: trouble.
    fs.status = problems.length > 0 ? 2 : Number(result.some((l) => !/^(Common subdirectories|Files .* are identical)/.test(l)));
    return [...problems.map((p) => err(p)), ...lines(result)];
  },
};
