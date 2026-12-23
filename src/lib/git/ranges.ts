/** Sets of commits, as log and its relatives take them: main..topic, ^v1.0, --all, and the paths after them. */
import { Fatal } from "./errors";
import { hasGlob, globRegex } from "../glob";
import { inRepo } from "./paths";
import type { Repo } from "./repo";
import { ambiguous, tryRevision } from "./revision";
import { mergeBases } from "./walk";

export interface Range {
  include: string[];
  exclude: string[];
  paths: string[];
  /** The words that named something, and what: for diff, which needs both ends. */
  named: { word: string; oid: string; hidden: boolean }[];
  /** A...B: the two sides, for --left-right. */
  sides?: [left: string, right: string];
  /** --all and the like were given, even if they found nothing. */
  wide: boolean;
}

const refsLike = (repo: Repo, prefix: string, pattern?: string) =>
  repo.refs.list(prefix).filter(([ref]) => !pattern || globRegex(hasGlob(pattern) ? prefix + pattern : `${prefix}${pattern}/*`).test(ref)).map(([, oid]) => repo.objects.commitOf(oid)).filter((o): o is string => o !== null);

/** Commits of `--all`, `--branches`...; null when the word is not one of those. */
const wideOf = (repo: Repo, word: string): string[] | null => {
  const [, name, pattern] = word.match(/^--(all|branches|tags|remotes|glob)(?:=(.*))?$/) ?? [];
  if (name === "all") return [...refsLike(repo, "refs/"), ...(repo.head ? [repo.head] : [])];
  if (name === "glob") return refsLike(repo, pattern?.startsWith("refs/") ? "" : "refs/", pattern);
  return name ? refsLike(repo, `refs/${name === "branches" ? "heads" : name}/`, pattern) : null;
};

const isPath = (repo: Repo, word: string) => {
  if (/^:[(/!^]/.test(word)) return true;
  if (!repo.workTree) return false;
  try {
    return repo.files.exists(repo.abs(inRepo(repo, word))) || hasGlob(word);
  } catch {
    return false;
  }
};

/**
 * @param words what came before "--", and @param after what came after it
 * @param otherwise the commit to use when there is none
 */
export const rangeOf = (repo: Repo, words: string[], after: string[] | null, otherwise: string | null = "HEAD"): Range => {
  const range: Range = { include: [], exclude: [], paths: [], named: [], wide: false };
  const commit = (oid: string) => repo.objects.commitOf(oid);
  let not = false;
  const put = (word: string, oid: string, hidden = false) => {
    hidden = hidden !== not;
    range.named.push({ word, oid, hidden });
    const c = commit(oid);
    if (c) (hidden ? range.exclude : range.include).push(c);
  };
  const find = (word: string) => {
    const oid = tryRevision(repo, word);
    return oid && repo.objects.has(oid) ? oid : null;
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const wide = wideOf(repo, word);
    if (wide) {
      range.wide = true;
      wide.forEach((oid) => (not ? range.exclude : range.include).push(oid));
      continue;
    }
    if (word === "--not") {
      not = !not;
      continue;
    }
    const dots = word.match(/^(.*?)(\.{2,3})(.*)$/);
    if (dots && word !== ".." && !/^\.\.\//.test(word)) {
      const [a, b] = [find(dots[1] || "HEAD"), find(dots[3] || "HEAD")];
      if (a && b) {
        if (dots[2] === "..") {
          put(dots[1] || "HEAD", a, true);
          put(dots[3] || "HEAD", b);
        } else {
          const [x, y] = [commit(a), commit(b)];
          if (!x || !y) throw new Fatal(`${word}: not a commit`);
          put(dots[1] || "HEAD", a);
          put(dots[3] || "HEAD", b);
          range.exclude.push(...mergeBases(repo, x, y));
          range.sides = [x, y];
        }
        continue;
      }
      if (!isPath(repo, word) || after) throw badRevision(word, after);
    }
    const parents = word.match(/^(.+)\^(@|!|-)$/);
    if (parents) {
      const oid = find(parents[1]);
      const c = oid && commit(oid);
      if (c) {
        if (parents[2] === "!") put(word, c);
        if (parents[2] === "-") put(word, c);
        repo.objects.commit(c).parents.slice(0, parents[2] === "-" ? 1 : undefined).forEach((p) => put(word, p, parents[2] !== "@"));
        continue;
      }
    }
    const hidden = word.startsWith("^");
    const oid = find(hidden ? word.slice(1) : word);
    if (oid) {
      if (!after && !hidden && isPath(repo, word) && !hasGlob(word)) throw new Fatal(`ambiguous argument '${word}': both revision and filename\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'`);
      put(word, oid, hidden);
      continue;
    }
    if (after || !isPath(repo, word)) throw badRevision(word, after);
    // From the first path on, everything is one.
    const wrong = words.slice(i).find((w) => !isPath(repo, w));
    if (wrong) throw new Fatal(find(wrong) ? `${wrong}: no such path in the working tree.\nUse 'git <command> -- <path>...' to specify paths that do not exist locally.` : ambiguous(wrong).message);
    range.paths.push(...words.slice(i));
    break;
  }
  range.paths.push(...(after ?? []));
  if (range.named.length === 0 && !range.wide && otherwise) {
    const oid = find(otherwise);
    if (oid) put(otherwise, oid);
  }
  return range;
};

const badRevision = (word: string, after: string[] | null) => (after ? new Fatal(`bad revision '${word}'`) : ambiguous(word));
