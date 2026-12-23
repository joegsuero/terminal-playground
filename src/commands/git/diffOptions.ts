/** The options diff, log and show share, and the output they ask for. */
import { compareFiles, FileChange, findRenames, MAX_SCORE, pathOf, textOf } from "@/lib/git/changes";
import { Fatal, quotePath } from "@/lib/git/errors";
import type { Pathspec } from "@/lib/git/paths";
import { countChanges, nameStatus, numstat, patch, PatchOptions, raw, shortStat, stat, summary } from "@/lib/git/patch";
import type { Repo } from "@/lib/git/repo";
import type { FileMap } from "@/lib/git/stage";
import { splitLines } from "@/lib/git/xdiff";
import { escapeRegex, posixSource } from "@/lib/regex";
import type { Git } from "./context";
import type { Args, Row } from "./options";

export const DIFF_OPTIONS: Row[] = [
  ["Diff output format options"],
  ["-p, --patch", "generate patch"],
  ["-u", "generate patch"],
  ["-s, --no-patch", "suppress diff output"],
  ["-U, --unified <n>", "generate diffs with <n> lines context"],
  ["--raw", "generate the diff in raw format"],
  ["--patch-with-stat", "synonym for '-p --stat'"],
  ["--numstat", "machine friendly --stat"],
  ["--shortstat", "output only the last line of --stat"],
  ["--summary", "condensed summary such as creations, renames and mode changes"],
  ["--name-only", "show only names of changed files"],
  ["--name-status", "show only names and status of changed files"],
  ["--stat[=<width>[,<name-width>[,<count>]]]", "generate diffstat"],
  ["--check", "warn if changes introduce conflict markers or whitespace errors"],
  ["--full-index", 'show full pre- and post-image object names on the "index" lines'],
  ["--[no-]color[=<when>]", "show colored diff"],
  ["--no-prefix", "do not show any source or destination prefix"],
  ["--src-prefix <prefix>", 'show the given source prefix instead of "a/"'],
  ["--dst-prefix <prefix>", 'show the given destination prefix instead of "b/"'],
  [],
  ["Diff rename options"],
  ["-M, --find-renames[=<n>]", "detect renames"],
  ["-C, --find-copies[=<n>]", "detect copies"],
  ["--find-copies-harder", "use unmodified files as source to find copies"],
  ["--no-renames", "disable rename detection"],
  [],
  ["Diff algorithm options"],
  ["-w, --ignore-all-space", "ignore whitespace when comparing lines"],
  ["-b, --ignore-space-change", "ignore changes in amount of whitespace"],
  ["--ignore-space-at-eol", "ignore changes in whitespace at EOL"],
  ["--ignore-blank-lines", "ignore changes whose lines are all blank"],
  ["--minimal", "produce the smallest possible diff"],
  ["--histogram", 'generate diff using the "histogram diff" algorithm'],
  ["--diff-algorithm <algorithm>", "choose a diff algorithm"],
  ["--word-diff[=<mode>]", "show word diff, using <mode> to delimit changed words"],
  ["--word-diff-regex <regex>", "use <regex> to decide what a word is"],
  ["--color-words[=<regex>]", "equivalent to --word-diff=color --word-diff-regex=<regex>"],
  [],
  ["Other diff options"],
  ["-a, --text", "treat all files as text"],
  ["-R", "swap two inputs, reverse the diff"],
  ["--relative[=<prefix>]", "when run from subdir, exclude changes outside and show relative paths"],
  ["--exit-code", "exit with 1 if there were differences, 0 otherwise"],
  ["--quiet", "disable all output of the program"],
  ["-S <string>", "look for differences that change the number of occurrences of the specified string"],
  ["-G <regex>", "look for differences that change the number of occurrences of the specified regex"],
  ["--pickaxe-regex", "treat <string> in -S as extended POSIX regular expression"],
  ["--pickaxe-all", "show all changes in the changeset with -S or -G"],
  ["--diff-filter <types>", "select files by diff type"],
];

type Kind = "patch" | "stat" | "numstat" | "shortstat" | "summary" | "raw" | "name-only" | "name-status" | "check";

export interface DiffView extends PatchOptions {
  kinds: Set<Kind>;
  /** --relative: the directory names start from. */
  relative?: string;
  /** -s: nothing, even where a patch is the usual thing. */
  none: boolean;
  renames: boolean;
  minimum: number;
  copies: boolean;
  harder: boolean;
  statCount?: number;
  filter?: string;
  pick?: { regex: RegExp; lines: boolean; all: boolean };
}

const score = (given: string | undefined): number => {
  if (!given) return MAX_SCORE / 2;
  const m = given.match(/^(\d*)(?:\.(\d+))?(%?)$/);
  if (!m) throw new Fatal(`invalid argument to find-renames`);
  if (m[3] || m[2]) return Math.min(MAX_SCORE, Math.round((Number(`${m[1] || 0}.${m[2] ?? 0}`) * MAX_SCORE) / 100));
  // "-M9" is 90%: digits after a point that is not there.
  return Math.min(MAX_SCORE, Math.round(Number(`0.${m[1]}`) * MAX_SCORE));
};

export const diffView = (git: Git, a: Args, usual: Kind | null = "patch"): DiffView => {
  const { config } = git;
  git.colour(a.no("color") ? false : a.has("color") ? a.text("color") ?? "always" : a.has("color-words") || a.text("word-diff") === "color" ? true : undefined);
  const kinds = new Set<Kind>();
  if (a.has("patch", "u", "unified", "patch-with-stat")) kinds.add("patch");
  if (a.has("stat", "patch-with-stat")) kinds.add("stat");
  for (const kind of ["numstat", "shortstat", "summary", "raw", "name-only", "name-status", "check"] as const) if (a.has(kind)) kinds.add(kind);
  if (a.has("word-diff", "color-words", "word-diff-regex") && kinds.size === 0) kinds.add("patch");
  const none = a.latest("no-patch", "patch", "stat", "u", "name-only", "name-status", "numstat", "shortstat", "raw", "unified") === "no-patch";
  if (none) kinds.clear();
  else if (kinds.size === 0 && usual) kinds.add(usual);
  const [width, nameWidth, statCount] = (a.text("stat") ?? "").split(",").map((n) => (n ? Number(n) : undefined));
  const algorithm = a.has("histogram") ? "histogram" : a.text("diff-algorithm") ?? config.get("diff.algorithm");
  const wordMode = a.has("color-words") ? "color" : a.has("word-diff", "word-diff-regex") ? a.text("word-diff") ?? "plain" : undefined;
  const set = config.get("diff.renames");
  const pickText = a.text("S") ?? a.text("G");
  return {
    kinds,
    none,
    relative: a.has("relative") ? (a.text("relative")?.replace(/\/?$/, "/") ?? git.repo.prefix) || undefined : undefined,
    paint: git.paint,
    context: a.number("unified") ?? (config.get("diff.context") ? Number(config.get("diff.context")) : 3),
    fullIndex: a.has("full-index"),
    prefixes: a.has("no-prefix") ? ["", ""] : a.has("src-prefix", "dst-prefix") ? [a.text("src-prefix") ?? "a/", a.text("dst-prefix") ?? "b/"] : undefined,
    space: a.has("ignore-all-space") ? "all" : a.has("ignore-space-change") ? "change" : a.has("ignore-space-at-eol") ? "eol" : undefined,
    ignoreBlankLines: a.has("ignore-blank-lines"),
    algorithm: algorithm === "histogram" || algorithm === "patience" ? "histogram" : "myers",
    words: wordMode === "none" ? undefined : (wordMode as DiffView["words"]),
    wordRegex: a.text("color-words") ?? a.text("word-diff-regex") ?? config.get("diff.wordregex"),
    width: width ?? git.columns,
    nameWidth,
    statCount,
    reverse: a.has("R"),
    text: a.has("text"),
    renames: !a.has("no-renames") && (a.has("find-renames", "find-copies") || !/^(false|no|0)$/.test(set ?? "true")),
    copies: a.has("find-copies", "find-copies-harder") || /^cop/.test(set ?? ""),
    harder: a.has("find-copies-harder") || a.given.filter(([n]) => n === "find-copies").length > 1,
    minimum: score(a.text("find-renames") ?? a.text("find-copies")),
    filter: a.text("diff-filter"),
    pick: pickText === undefined ? undefined : { regex: new RegExp(a.text("G") !== undefined || a.has("pickaxe-regex") ? posixSource(pickText, true) : escapeRegex(pickText), "g"), lines: a.text("G") !== undefined, all: a.has("pickaxe-all") },
  };
};

/** Only what is under a directory, with the names as they are from there. */
const under = (changes: FileChange[], dir: string): FileChange[] => {
  const cut = (side: FileChange["old"]) => side && { ...side, path: side.path.slice(dir.length) };
  return changes.filter((c) => pathOf(c).startsWith(dir)).map((c) => ({ ...c, old: cut(c.old), new: cut(c.new) }));
};

/** Renames found, and only the changes that --diff-filter, -S and -G ask for. */
export const refine = (repo: Repo, changes: FileChange[], view: DiffView, from?: FileMap): FileChange[] => {
  let list = view.renames || view.copies ? findRenames(repo, changes, { copies: view.copies, minimum: view.minimum, unchanged: view.harder ? from : undefined }) : changes;
  const { filter, pick } = view;
  if (filter) {
    const wanted = filter.replace(/[a-z*]/g, "");
    const unwanted = filter.replace(/[^a-z]/g, "").toUpperCase();
    list = list.filter((c) => (wanted === "" || wanted.includes(c.status)) && !unwanted.includes(c.status));
  }
  if (pick) {
    const count = (text: string) => (text.match(pick.regex) ?? []).length;
    const hit = (c: FileChange) => {
      const [x, y] = [textOf(repo, c.old), textOf(repo, c.new)];
      if (!pick.lines) return count(x) !== count(y);
      return patch(repo, [c], { paint: (_, t) => t, context: 0 }).split("\n").some((l) => /^[-+](?!\+\+ |-- )/.test(l) && new RegExp(pick.regex.source).test(l.slice(1)));
    };
    const hits = list.filter(hit);
    list = pick.all && hits.length > 0 ? list : hits;
  }
  return view.relative ? under(list, view.relative) : list;
};

/** What changed between two sets of files, as the options want it. */
export const changesBetween = (repo: Repo, from: FileMap, to: FileMap, view: DiffView, spec?: Pathspec): FileChange[] => refine(repo, compareFiles(from, to, { spec }), view, from);

/** Problems --check looks for in added lines. */
const check = (repo: Repo, changes: FileChange[], view: DiffView): string => {
  let out = "";
  for (const c of changes) {
    if (!c.new) continue;
    let line = 0;
    for (const l of patch(repo, [c], { ...view, words: undefined, paint: (_, t) => t, context: 0 }).split("\n")) {
      const at = l.match(/^@@ -\S+ \+(\d+)/);
      if (at) line = Number(at[1]) - 1;
      else if (line >= 0 && l.startsWith("+") && !l.startsWith("+++ ")) {
        line++;
        const text = l.slice(1);
        const wrong = [/[ \t]+$/.test(text) && "trailing whitespace", /^ *\t* +\t/.test(text) && "space before tab in indent"].filter(Boolean).join(", ");
        const marker = /^(<{7}|={7}|>{7}|\|{7})( |$)/.test(text);
        if (marker) out += `${quotePath(pathOf(c))}:${line}: leftover conflict marker\n`;
        if (wrong) out += `${quotePath(pathOf(c))}:${line}: ${wrong}.\n${view.paint("diff.new", "+")}${view.paint("diff.new", text.trimEnd())}${view.paint("diff.whitespace", text.slice(text.trimEnd().length))}\n`;
      }
    }
    const text = textOf(repo, c.new);
    if (/\n\n+$/.test(text) && !/\n\n+$/.test(textOf(repo, c.old))) out += `${quotePath(pathOf(c))}:${splitLines(text.replace(/\n+$/, "\n")).length + 1}: new blank line at EOF.\n`;
  }
  return out;
};

/** The changes in every format asked for, in the order git prints them. */
export const drawChanges = (repo: Repo, changes: FileChange[], view: DiffView): string => {
  const { kinds } = view;
  let out = "";
  if (changes.length === 0) return out;
  if (kinds.has("raw")) out += raw(repo, changes);
  if (kinds.has("name-only")) out += changes.map((c) => `${quotePath(pathOf(c))}\n`).join("");
  if (kinds.has("name-status")) out += nameStatus(changes);
  if (kinds.has("check")) out += check(repo, changes, view);
  if (kinds.has("numstat")) out += numstat(repo, changes, view);
  if (kinds.has("stat") || kinds.has("shortstat")) {
    const counts = countChanges(repo, changes, view);
    if (kinds.has("stat")) {
      const shown = view.statCount && counts.length > view.statCount ? counts.slice(0, view.statCount) : counts;
      const text = stat(shown, view);
      out += shown === counts ? text : `${text.slice(0, text.lastIndexOf("\n", text.length - 2) + 1)} ...\n${shortStat(counts)}`;
    }
    if (kinds.has("shortstat") && counts.length > 0) out += shortStat(counts);
  }
  if (kinds.has("summary")) out += summary(changes);
  if (kinds.has("patch")) {
    const text = patch(repo, changes, view);
    if (text && out) out += "\n";
    out += text;
  }
  return out;
};

