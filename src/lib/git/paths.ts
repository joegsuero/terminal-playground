/** Which files a command is about: patterns on its line, and .gitignore. */
import { globRegex, globSource, hasGlob } from "../glob";
import { Fatal } from "./errors";
import type { Repo } from "./repo";

/** A pattern of .gitignore as a regular expression: * and ? stop at a slash, ** does not. */
const wildSource = (pattern: string): string => {
  let out = "";
  for (let i = 0; i < pattern.length; ) {
    const rest = pattern.slice(i);
    const deep = rest.match(/^\*\*\/+/);
    if (deep && (i === 0 || pattern[i - 1] === "/")) {
      out += "(?:.*/)?";
      i += deep[0].length;
    } else if (rest === "**" && pattern[i - 1] === "/") {
      out += ".+";
      i += 2;
    } else if (rest[0] === "*") {
      out += "[^/]*";
      i += rest.match(/^\*+/)![0].length;
    } else if (rest[0] === "?") {
      out += "[^/]";
      i++;
    } else {
      const one = rest.match(/^\[[!^]?\]?(?:\[:\w+:\]|\\.|[^\]])*\]|^\\.|^[^]/)![0];
      out += (one[0] === "[" && one.length > 1 ? "(?!/)" : "") + globSource(one);
      i += one.length;
    }
  }
  return out;
};

export interface IgnoreRule {
  /** As written. */
  pattern: string;
  source: string;
  line: number;
  /** "!": what it matches is not ignored after all. */
  keep: boolean;
  onlyDirs: boolean;
  regex: RegExp;
}

/** @param dir the directory the file is in, "" or "src/" */
export const parseIgnore = (text: string, source: string, dir = ""): IgnoreRule[] =>
  text.split("\n").flatMap((raw, i) => {
    const line = raw.replace(/\r$/, "").replace(/(^|[^\\]) +$/, "$1");
    if (line === "" || line.startsWith("#")) return [];
    const keep = line.startsWith("!");
    let body = keep ? line.slice(1) : line;
    const onlyDirs = body.endsWith("/");
    if (onlyDirs) body = body.slice(0, -1);
    // A slash ties it to this directory. Without one, it is about names anywhere below.
    const tied = body.includes("/");
    if (body === "") return [];
    const start = dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return [{ pattern: line, source, line: i + 1, keep, onlyDirs, regex: new RegExp(`^${start}${tied ? "" : "(?:.*/)?"}${wildSource(body.replace(/^\//, ""))}$`) }];
  });

export class Ignore {
  private rules = new Map<string, IgnoreRule[]>();
  private base: IgnoreRule[][];

  /**
   * @param more patterns given on the command line
   * @param only whether to look at nothing else
   */
  constructor(
    private repo: Repo,
    more: string[] = [],
    private only = false
  ) {
    const { files, config, session, commonDir } = repo;
    const global = config.get("core.excludesfile");
    const path = global ? session.resolvePath(global) : `${session.envVars.XDG_CONFIG_HOME ?? `${session.envVars.HOME}/.config`}/git/ignore`;
    this.base = [parseIgnore(files.read(path) ?? "", global ?? path), parseIgnore(files.read(`${commonDir}/info/exclude`) ?? "", ".git/info/exclude")];
    const given = parseIgnore(more.join("\n"), "");
    this.base = only ? [given] : [...this.base, given];
  }

  private rulesIn(dir: string): IgnoreRule[] {
    if (this.only) return [];
    let rules = this.rules.get(dir);
    if (!rules) {
      rules = parseIgnore(this.repo.files.read(this.repo.abs(`${dir}.gitignore`)) ?? "", `${dir}.gitignore`, dir);
      this.rules.set(dir, rules);
    }
    return rules;
  }

  /** The last rule about exactly this path. */
  private ruleOf(path: string, isDir: boolean): IgnoreRule | null {
    const dirs = path.split("/").slice(0, -1).map((_, i, parts) => `${parts.slice(0, i + 1).join("/")}/`);
    for (const rules of [...["", ...dirs].map((d) => this.rulesIn(d)).reverse(), ...[...this.base].reverse()]) {
      const rule = [...rules].reverse().find((r) => (isDir || !r.onlyDirs) && r.regex.test(path));
      if (rule) return rule;
    }
    return null;
  }

  /** The rule that decides about a path: its own, or that of an ignored directory above it. */
  decide(path: string, isDir: boolean): IgnoreRule | null {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const rule = this.ruleOf(parts.slice(0, i).join("/"), true);
      if (rule && !rule.keep) return rule;
    }
    return this.ruleOf(path, isDir);
  }

  has(path: string, isDir: boolean): boolean {
    const rule = this.decide(path, isDir);
    return rule !== null && !rule.keep;
  }
}

// ---- Paths on the command line ----------------------------------------------------------

interface PathItem {
  /** As typed. */
  raw: string;
  path: string;
  exclude: boolean;
  matches: (path: string) => boolean;
}

/** The files the paths of a command stand for. With no paths, all of them. */
export class Pathspec {
  readonly items: PathItem[];

  constructor(repo: Repo, words: string[], prefix = repo.prefix) {
    this.items = words.map((raw) => {
      let word = raw;
      let [top, exclude, icase, literal] = [false, false, false, false];
      const long = word.match(/^:\(([\w,]*)\)/);
      const short = word.match(/^:([/!^]+):?/);
      if (long) {
        const magic = long[1].split(",");
        [top, exclude, icase, literal] = ["top", "exclude", "icase", "literal"].map((m) => magic.includes(m));
        word = word.slice(long[0].length);
      } else if (short) {
        [top, exclude] = [short[1].includes("/"), /[!^]/.test(short[1])];
        word = word.slice(short[0].length);
      } else if (word === ":") return { raw, path: "", exclude, matches: () => true };
      if (word === "" && !long && !short) throw new Fatal("empty string is not a valid pathspec. please use . instead if you meant to match all paths");
      const path = inRepo(repo, word, top ? "" : prefix, raw);
      const glob = !literal && hasGlob(path) ? globRegex(path, icase ? "i" : "") : null;
      const under = (p: string) => path === "" || p === path || p.startsWith(`${path}/`) || (icase && p.toLowerCase().startsWith(path.toLowerCase()));
      return { raw, path, exclude, matches: (p) => under(p) || (glob?.test(p) ?? false) };
    });
  }

  get all(): boolean {
    return this.items.length === 0;
  }

  matches(path: string): boolean {
    const wanted = this.items.filter((i) => !i.exclude);
    return (wanted.length === 0 || wanted.some((i) => i.matches(path))) && !this.items.some((i) => i.exclude && i.matches(path));
  }

  /** Whether something inside a directory could match. */
  reaches(dir: string): boolean {
    return this.all || this.matches(dir) || this.items.some((i) => !i.exclude && (i.path.startsWith(`${dir}/`) || hasGlob(i.path)));
  }

  /** The words that match none of these paths. */
  unmatched(paths: Iterable<string>): string[] {
    const list = [...paths];
    return this.items.filter((i) => !i.exclude && !list.some((p) => i.matches(p))).map((i) => i.raw);
  }
}

/** A path as typed, from where the shell is, as one of the repository. */
export const inRepo = (repo: Repo, word: string, prefix = repo.prefix, shown = word): string => {
  const top = repo.workTree ?? "/";
  const base = prefix ? `${top}/${prefix}` : top;
  const abs = repo.session.resolvePath(word.replace(/^~/, "./~") || ".", base);
  if (abs === top) return "";
  if (top !== "/" && !abs.startsWith(`${top}/`)) throw new Fatal(`${shown}: '${shown}' is outside repository at '${top}'`);
  return abs.slice(top === "/" ? 1 : top.length + 1);
};

/** A path of the repository as seen from a directory of it. */
export const fromPrefix = (path: string, prefix: string): string => {
  if (!prefix) return path;
  const here = prefix.slice(0, -1).split("/");
  const parts = path.split("/");
  let same = 0;
  while (same < here.length && same < parts.length && here[same] === parts[same]) same++;
  const out = "../".repeat(here.length - same) + parts.slice(same).join("/");
  return out || "./";
};

/** Files that are not in the index. Directories with nothing tracked inside come as "dir/", unless `each`. */
export const untracked = (repo: Repo, tracked: { has(path: string): boolean; hasUnder(dir: string): boolean }, options: { each?: boolean; ignored?: boolean; spec?: Pathspec; ignore?: Ignore } = {}): { files: string[]; ignored: string[] } => {
  const { each = false, spec } = options;
  const ignore = options.ignore ?? new Ignore(repo);
  const files: string[] = [];
  const ignored: string[] = [];
  const { workTree } = repo;
  const everyFile = (path: string): string[] => (repo.files.isDir(repo.abs(path)) ? repo.files.list(repo.abs(path)).flatMap((n) => everyFile(`${path}/${n}`)) : [path]);
  const walk = (dir: string, into: string[]): void => {
    for (const name of repo.files.list(dir ? repo.abs(dir.slice(0, -1)) : workTree!)) {
      const path = dir + name;
      if (name === ".git") continue;
      const isDir = repo.files.isDir(repo.abs(path));
      if (spec && !(isDir ? spec.reaches(path) : spec.matches(path))) continue;
      if (tracked.has(path)) continue;
      const known = isDir && tracked.hasUnder(path);
      if (!known && ignore.has(path, isDir)) {
        if (options.ignored) ignored.push(...(!isDir ? [path] : each ? everyFile(path) : [`${path}/`]));
        continue;
      }
      if (!isDir) into.push(path);
      else if (known || (spec && !spec.matches(path))) walk(`${path}/`, into);
      else if (repo.files.exists(`${repo.abs(path)}/.git`)) into.push(`${path}/`);
      else {
        const inside: string[] = [];
        const before = ignored.length;
        walk(`${path}/`, inside);
        // A directory with nothing but ignored files is one more of them.
        if (inside.length === 0 && ignored.length > before && !each) ignored.splice(before, ignored.length, `${path}/`);
        if (inside.length > 0 && !each) into.push(`${path}/`);
        else into.push(...inside);
      }
    }
  };
  walk("", files);
  return { files, ignored: ignored.sort() };
};
