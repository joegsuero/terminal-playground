/** Questions about files and history: blame, describe, grep and bisect's relatives. */
import { blameLines } from "@/lib/git/blame";
import { formatDate, now } from "@/lib/git/dates";
import { Fatal, plural } from "@/lib/git/errors";
import { ZERO } from "@/lib/git/objects";
import { isBinary } from "@/lib/git/patch";
import { fromPrefix, inRepo, Pathspec, untracked } from "@/lib/git/paths";
import { subjectOf } from "@/lib/git/pretty";
import { rangeOf } from "@/lib/git/ranges";
import { shortRef } from "@/lib/git/refs";
import { tryCommit, tryRevision } from "@/lib/git/revision";
import { isClean, statusOf } from "@/lib/git/status";
import { readTree } from "@/lib/git/stage";
import { walkFrom } from "@/lib/git/walk";
import { splitLines } from "@/lib/git/xdiff";
import { globRegex } from "@/lib/glob";
import { escapeRegex, posixSource } from "@/lib/regex";
import type { Sub } from "./context";

// ---- blame --------------------------------------------------------------------------------

/** The lines "-L 10,20", "-L 10,+5" or "-L /start/,/end/" stand for, from 1. */
const lineRange = (text: string, lines: string[], file: string): [number, number] => {
  const m = text.match(/^(\/(?:[^/\\]|\\.)*\/|\d*)(?:,(\/(?:[^/\\]|\\.)*\/|[-+]?\d*))?$/);
  if (!m) throw new Fatal(`-L argument not 'start,end:file' or ':funcname:file': ${text}`);
  const find = (word: string, from: number): number => {
    const regex = new RegExp(word.slice(1, -1));
    const at = lines.findIndex((l, i) => i >= from && regex.test(l));
    if (at === -1) throw new Fatal(`-L parameter '${word.slice(1, -1)}' starting at line ${from + 1}: No match`);
    return at + 1;
  };
  let start = m[1].startsWith("/") ? find(m[1], 0) : Number(m[1] || 1);
  if (start > lines.length) throw new Fatal(`file ${file} has only ${lines.length} ${plural(lines.length, "line")}`);
  let end = lines.length;
  if (m[2]) end = m[2].startsWith("/") ? find(m[2], start) : m[2].startsWith("+") ? start + Number(m[2]) - 1 : m[2].startsWith("-") ? start + Number(m[2]) + 1 : Number(m[2]);
  if (end < start) [start, end] = [end, start];
  return [Math.max(1, start), Math.min(end, lines.length)];
};

export const blame: Sub = {
  name: "blame",
  about: "Show what revision and author last modified each line of a file",
  usage: ["git blame [<options>] [<rev-opts>] [<rev>] [--] <file>"],
  options: [["-L <range>", "process only line range <start>,<end> or function :<funcname>"], ["-s", "suppress author name and timestamp (Default: off)"], ["-e, --[no-]show-email", "show author email instead of name (Default: off)"], ["-l", "show long commit SHA1 (Default: off)"], ["-t", "show raw timestamp (Default: off)"], ["-f, --[no-]show-name", "show original filename (Default: auto)"], ["-n, --[no-]show-number", "show original linenumber (Default: off)"], ["-p, --porcelain", "show in a format designed for machine consumption"], ["--[no-]root", "do not treat root commits as boundaries (Default: off)"], ["-w", "ignore whitespace differences"], ["--[no-]abbrev[=<n>]", "use <n> digits to display object names"], ["--date <format>", "relative, short, iso, format:TEXT..."]],
  examples: [["git blame notes.md", "who wrote each line, and when"], ["git blame -L 10,20 app.js", "only some lines"], ["git blame -w -s app.js", "short, not counting changes of spaces"]],
  pages: true,
  run(a, git) {
    const { repo } = git;
    const words = [...a.rest, ...(a.after ?? [])];
    if (words.length === 0) throw new Fatal("no file given");
    // The file can come before or after the commit.
    let [word, rev]: (string | undefined)[] = [words[words.length - 1], words.length > 1 ? words[0] : undefined];
    if (!a.after && rev && !tryCommit(repo, rev) && tryCommit(repo, word)) [word, rev] = [rev, word];
    const path = inRepo(repo, word);
    const start = rev ? tryCommit(repo, rev) : repo.head;
    if (!start) throw new Fatal(rev ? `bad revision '${rev}'` : "no such ref: HEAD");
    if (!repo.filesOf(start).has(path)) throw new Fatal(`no such path '${path}' in ${rev ?? "HEAD"}`);
    const work = rev || !repo.workTree ? null : repo.workEntry(path)?.content ?? null;
    if (!rev && work === null && repo.workTree) throw new Fatal(`Cannot lstat '${path}': No such file or directory`);
    const all = blameLines(repo, path, start, work, a.has("w") ? { space: "all" } : {});
    const ranges = a.all("L").map((r) => lineRange(r, all.map((l) => l.text), path));
    const shown = all.map((l, i) => ({ ...l, final: i + 1 })).filter((l) => ranges.length === 0 || ranges.some(([from, to]) => l.final >= from && l.final <= to));
    const nobody = { name: "Not Committed Yet", email: "not.committed.yet", time: now(), zone: repo.who("author", false).zone };

    if (a.has("porcelain")) {
      const known = new Set<string>();
      let out = "";
      shown.forEach((l, i) => {
        const oid = l.commit?.oid ?? ZERO;
        const before = shown[i - 1];
        const starts = !before || (before.commit?.oid ?? ZERO) !== oid || before.line !== l.line - 1 || before.final !== l.final - 1;
        let n = 1;
        while (starts && shown[i + n] && (shown[i + n].commit?.oid ?? ZERO) === oid && shown[i + n].line === l.line + n && shown[i + n].final === l.final + n) n++;
        out += `${oid} ${l.line} ${l.final}${starts ? ` ${n}` : ""}\n`;
        if (!known.has(oid)) {
          known.add(oid);
          const people = [["author", l.commit?.author ?? nobody], ["committer", l.commit?.committer ?? nobody]] as const;
          out += people.map(([role, who]) => `${role} ${who.name}\n${role}-mail <${who.email}>\n${role}-time ${who.time}\n${role}-tz ${who.zone}\n`).join("");
          out += `summary ${l.commit ? subjectOf(l.commit.message) : `Version of ${path} from ${path}`}\n${l.boundary && !a.has("root") ? "boundary\n" : ""}filename ${l.path}\n`;
        }
        out += `\t${l.text.replace(/\n$/, "")}\n`;
      });
      git.out(out);
      return;
    }
    const length = a.has("l") ? 40 : (a.number("abbrev") ?? repo.abbrev) + 1;
    const names = a.has("show-name") || shown.some((l) => l.path !== path);
    const who = (l: (typeof shown)[number]) => (a.has("show-email") ? `<${(l.commit?.author ?? nobody).email}>` : (l.commit?.author ?? nobody).name);
    const width = (list: string[]) => Math.max(0, ...list.map((s) => Array.from(s).length));
    const pad = (text: string, n: number) => text + " ".repeat(Math.max(0, n - Array.from(text).length));
    const [people, files] = [width(shown.map(who)), width(shown.map((l) => l.path))];
    const digits = String(shown[shown.length - 1]?.final ?? 1).length;
    const original = String(Math.max(...shown.map((l) => l.line), 1)).length;
    git.out(shown.map((l) => {
      const oid = l.commit?.oid ?? ZERO;
      const id = l.boundary && !a.has("root") ? `^${oid.slice(0, length - 1)}` : oid.slice(0, length);
      const extra = `${names ? ` ${pad(l.path, files)}` : ""}${a.has("show-number") ? ` ${String(l.line).padStart(original)}` : ""}`;
      const date = a.has("t") ? `${(l.commit?.author ?? nobody).time} ${(l.commit?.author ?? nobody).zone}` : formatDate(l.commit?.author ?? nobody, a.text("date") ?? repo.config.get("blame.date") ?? "iso", git.env.TZ);
      const text = l.text.endsWith("\n") ? l.text : `${l.text}\n`;
      return a.has("s") ? `${id}${extra} ${String(l.final).padStart(digits)}) ${text}` : `${id}${extra} (${pad(who(l), people)} ${date} ${String(l.final).padStart(digits)}) ${text}`;
    }).join(""));
  },
};

// ---- describe --------------------------------------------------------------------------------

export const describe: Sub = {
  name: "describe",
  about: "Give an object a human readable name based on an available ref",
  usage: ["git describe [--all] [--tags] [--contains] [--abbrev=<n>] [<commit-ish>...]", "git describe [--all] [--tags] [--contains] [--abbrev=<n>] --dirty[=<mark>]"],
  options: [["--[no-]all", "use any ref"], ["--[no-]tags", "use any tag, even unannotated"], ["--[no-]long", "always use long format"], ["--[no-]first-parent", "only follow first parent"], ["--[no-]abbrev[=<n>]", "use <n> digits to display object names"], ["--[no-]exact-match", "only output exact matches"], ["--[no-]match <pattern>", "only consider tags matching <pattern>"], ["--[no-]exclude <pattern>", "do not consider tags matching <pattern>"], ["--[no-]always", "show abbreviated commit object as fallback"], ["--[no-]dirty[=<mark>]", 'append <mark> on dirty working tree (default: "-dirty")']],
  examples: [["git describe", "the last version, how many commits since, and the id"], ["git describe --tags --abbrev=0", "only the name of the last tag"]],
  run(a, git) {
    const { repo } = git;
    const { objects } = repo;
    if (a.has("dirty") && a.words.length > 0) throw new Fatal("option '--dirty' and commit-ishes cannot be used together");
    const glob = (n: string) => a.all(n).map((p) => globRegex(p));
    const [match, exclude] = [glob("match"), glob("exclude")];
    const names = new Map<string, { name: string; annotated: boolean; time: number }>();
    let light = false;
    for (const [ref, oid] of repo.refs.list(a.has("all") ? "refs/" : "refs/tags/")) {
      const short = shortRef(ref);
      if ((match.length > 0 && !match.some((r) => r.test(short))) || exclude.some((r) => r.test(short))) continue;
      const annotated = objects.get(oid).type === "tag";
      if (!annotated && !a.has("tags", "all")) {
        light = true;
        continue;
      }
      const commit = objects.commitOf(oid);
      const time = annotated ? objects.tag(oid).tagger?.time ?? 0 : 0;
      const known = commit && names.get(commit);
      if (commit && (!known || (annotated && !known.annotated) || (annotated === known.annotated && time > known.time))) names.set(commit, { name: a.has("all") ? ref.replace(/^refs\//, "") : short, annotated, time });
    }
    if (names.size === 0 && !light && !a.has("always")) throw new Fatal("No names found, cannot describe anything.");
    for (const word of a.words.length > 0 ? a.words : ["HEAD"]) {
      const oid = tryCommit(repo, word);
      if (!oid) throw new Fatal(`Not a valid object name ${word}`);
      const mark = a.has("dirty") && !isClean(statusOf(repo, { untracked: "no" })) ? a.text("dirty") ?? "-dirty" : "";
      const digits = a.no("abbrev") ? 0 : a.number("abbrev") ?? repo.abbrev;
      const mine = walkFrom(repo, [oid], a.has("first-parent"));
      const found = [...names].filter(([c]) => mine.has(c)).map(([c, n]) => ({ ...n, depth: [...mine].filter((o) => !walkFrom(repo, [c]).has(o)).length, at: objects.commit(c).committer.time })).sort((x, y) => x.depth - y.depth || y.at - x.at);
      const [best] = found;
      if (best && (!a.has("exact-match") || best.depth === 0)) {
        const short = (best.depth === 0 && !a.has("long")) || digits === 0;
        git.out(`${best.name}${short ? "" : `-${best.depth}-g${repo.short(oid, digits)}`}${mark}\n`);
        continue;
      }
      if (a.has("exact-match") && !a.has("always")) throw new Fatal(`no tag exactly matches '${oid}'`);
      if (!a.has("always")) throw new Fatal(light ? `No annotated tags can describe '${oid}'.\nHowever, there were unannotated tags: try --tags.` : `No tags can describe '${oid}'.\nTry --always, or create some tags.`);
      git.out(`${repo.short(oid, digits || undefined)}${mark}\n`);
    }
  },
};

// ---- grep --------------------------------------------------------------------------------------

export const grep: Sub = {
  name: "grep",
  about: "Print lines matching a pattern",
  usage: ["git grep [<options>] [-e] <pattern> [<rev>...] [[--] <path>...]"],
  options: [["--[no-]cached", "search in index instead of in the work tree"], ["--[no-]untracked", "search in both tracked and untracked files"], [], ["-v, --[no-]invert-match", "show non-matching lines"], ["-i, --[no-]ignore-case", "case insensitive matching"], ["-w, --[no-]word-regexp", "match patterns only at word boundaries"], ["-I", "don't match patterns in binary files"], ["-E, --[no-]extended-regexp", "use extended POSIX regular expressions"], ["-G, --[no-]basic-regexp", "use basic POSIX regular expressions (default)"], ["-F, --[no-]fixed-strings", "interpret patterns as fixed strings"], ["-P, --[no-]perl-regexp", "use Perl-compatible regular expressions"], [], ["-n, --[no-]line-number", "show line numbers"], ["-h", "don't show filenames"], ["-H", "show filenames"], ["-l, --[no-]files-with-matches", "show only filenames instead of matching lines"], ["-L, --[no-]files-without-match", "show only the names of files without match"], ["-o, --[no-]only-matching", "show only matching parts of a line"], ["-c, --[no-]count", "show the number of matches instead of matching lines"], ["--[no-]color[=<when>]", "highlight matches"], ["--[no-]break", "print empty line between matches from different files"], ["--[no-]heading", "show filename only once above matches from same file"], ["-C, --[no-]context <n>", "show <n> context lines before and after matches"], ["-B, --[no-]before-context <n>", "show <n> context lines before matches"], ["-A, --[no-]after-context <n>", "show <n> context lines after matches"], ["-e <pattern>", "match <pattern>"], ["-q, --[no-]quiet", "indicate hit with exit status without output"], ["--[no-]all-match", "show only matches from files that match all patterns"]],
  examples: [["git grep -n TODO", "every TODO, with its line"], ["git grep total v1.0", "in an older version"], ["git grep -l price -- '*.js'", "only the names of the files"]],
  pages: true,
  run(a, git) {
    const { repo } = git;
    git.colour(a.no("color") ? false : a.has("color") ? a.text("color") ?? "always" : undefined);
    const { paint } = git;
    const rest = [...a.rest];
    const patterns = a.all("e");
    if (patterns.length === 0) {
      const first = rest.shift() ?? a.after?.shift();
      if (first === undefined) throw new Fatal("no pattern given");
      patterns.push(first);
    }
    const style = a.latest("extended-regexp", "fixed-strings", "perl-regexp", "basic-regexp");
    const source = patterns.map((p) => (style === "fixed-strings" ? escapeRegex(p) : style === "perl-regexp" ? p : posixSource(p, style === "extended-regexp"))).map((p) => (a.has("word-regexp") ? `(?<!\\w)(?:${p})(?!\\w)` : `(?:${p})`)).join("|");
    const regex = new RegExp(source, a.has("ignore-case") ? "gi" : "g");
    const range = rangeOf(repo, rest, a.after, null);
    const spec = new Pathspec(repo, range.paths.length > 0 ? range.paths : repo.prefix ? ["."] : []);
    const cwd = repo.prefix;
    const sources: { name: string; text: string }[] = [];
    if (range.named.length > 0) {
      for (const { word, oid } of range.named) {
        const tree = tryRevision(repo, `${word}^{tree}`) ?? oid;
        for (const [path, e] of readTree(repo.objects, tree)) if (spec.matches(path)) sources.push({ name: `${word}:${fromPrefix(path, cwd)}`, text: repo.objects.blob(e.oid) });
      }
    } else {
      const stage = repo.stage();
      const more = a.has("untracked") ? untracked(repo, stage, { each: true }).files : [];
      for (const path of [...stage.names(), ...more].sort()) {
        if (!spec.matches(path)) continue;
        const text = a.has("cached") ? (stage.get(path) && repo.objects.blob(stage.get(path)!.oid)) : repo.workEntry(path)?.content;
        if (text !== undefined) sources.push({ name: fromPrefix(path, cwd), text });
      }
    }
    const [before, after] = ["before-context", "after-context"].map((n) => a.number(n) ?? a.number("context") ?? 0);
    const numbers = a.has("line-number") || repo.config.bool("grep.linenumber");
    const heading = a.has("heading");
    let out = "";
    let found = false;
    let printed = false;
    const sep = (c: string) => paint("grep.separator", c);
    for (const { name, text } of sources) {
      const lines = splitLines(text).map((l) => l.replace(/\n$/, ""));
      const hits = lines.map((l) => ((regex.lastIndex = 0), regex.test(l)) !== a.has("invert-match"));
      const n = hits.filter(Boolean).length;
      if (a.has("files-without-match")) {
        if (n === 0) out += `${paint("grep.filename", name)}\n`;
        if (n === 0) found = true;
        continue;
      }
      if (n === 0) continue;
      found = true;
      if (a.has("files-with-matches")) out += `${paint("grep.filename", name)}\n`;
      else if (a.has("count")) out += `${a.has("h") ? "" : `${paint("grep.filename", name)}${sep(":")}`}${n}\n`;
      else if (isBinary(text)) out += a.has("I") ? "" : `Binary file ${name} matches\n`;
      else {
        if (printed && a.has("break")) out += "\n";
        else if (printed && (before || after)) out += `${sep("--")}\n`;
        if (heading) out += `${paint("grep.filename", name)}\n`;
        let last = -1;
        lines.forEach((l, i) => {
          const near = hits.slice(Math.max(0, i - after), i + before + 1).some(Boolean);
          if (!near) return;
          if ((before || after) && last !== -1 && last !== i - 1) out += `${sep("--")}\n`;
          last = i;
          const c = hits[i] ? ":" : "-";
          const head = `${heading || a.has("h") ? "" : `${paint("grep.filename", name)}${sep(c)}`}${numbers ? `${paint("grep.linenumber", String(i + 1))}${sep(c)}` : ""}`;
          if (a.has("only-matching")) {
            if (hits[i]) for (const m of l.matchAll(new RegExp(regex))) if (m[0]) out += `${head}${paint("grep.match", m[0])}\n`;
          } else out += `${head}${hits[i] && !a.has("invert-match") ? l.replace(regex, (m) => paint("grep.match", m)) : l}\n`;
        });
        printed = true;
      }
    }
    if (!a.has("quiet")) git.out(out);
    return found ? 0 : 1;
  },
};
