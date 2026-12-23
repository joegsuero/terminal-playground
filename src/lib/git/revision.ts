/** Names for commits: HEAD~2, main^{tree}, @{upstream}, v1.0, abc1234. */
import { approxDate } from "./dates";
import { Fatal } from "./errors";
import { inRepo } from "./paths";
import { upstreamOf } from "./remotes";
import type { Repo } from "./repo";
import { shortRef } from "./refs";
import { byNewest, walkFrom } from "./walk";

/** Branches HEAD was on, the last one first: what "-" and @{-1} mean. */
export const previousBranch = (repo: Repo, n = 1): string | null => {
  for (const { message } of repo.refs.history("HEAD")) {
    const from = message.match(/^checkout: moving from (\S+) to /)?.[1];
    if (from && --n === 0) return from;
  }
  return null;
};

/** The branch a name stands for, when it is one of the shorthands. */
export const branchNamed = (repo: Repo, name: string): string => {
  const back = name === "-" ? "1" : name.match(/^@\{-(\d+)\}$/)?.[1];
  if (back) {
    const found = previousBranch(repo, Number(back));
    if (found) return found;
  }
  return name === "@" ? "HEAD" : name;
};

/** Every object whose id starts like this. */
export const withPrefix = (repo: Repo, prefix: string): string[] => {
  if (!/^[0-9a-f]{4,40}$/.test(prefix)) return [];
  if (prefix.length === 40) return [prefix];
  const loose = repo.files.list(`${repo.objects.dir}/${prefix.slice(0, 2)}`).map((n) => prefix.slice(0, 2) + n);
  return [...new Set([...loose, ...repo.objects.packs().flatMap((p) => [...p.index.keys()])])].filter((o) => o.startsWith(prefix)).sort();
};

const upstreamRef = (repo: Repo, name: string): string => {
  const branch = name === "" || name === "HEAD" || name === "@" ? repo.branch : name;
  if (!branch) throw new Fatal("HEAD does not point to a branch");
  const up = upstreamOf(repo, branch);
  if (!up) {
    if (!repo.refs.get(`refs/heads/${branch}`)) throw new Fatal(`no such branch: '${branch}'`);
    throw new Fatal(`no upstream configured for branch '${branch}'`);
  }
  if (!up.ref || !repo.refs.get(up.ref)) throw new Fatal(`upstream branch '${up.merge}' not stored as a remote-tracking branch`);
  return up.ref;
};

/** The full name of the ref a word stands for, or null: @{u} and @{-1} included. */
export const refNamed = (repo: Repo, word: string): string | null => {
  const up = word.match(/^(.*)@\{(u|upstream|push)\}$/i);
  if (up) return upstreamRef(repo, up[1]);
  return repo.refs.expand(branchNamed(repo, word));
};

/** What a ref was some time ago: main@{2}, HEAD@{yesterday}. */
const past = (repo: Repo, name: string, when: string): string => {
  const ref = name ? refNamed(repo, name) : `refs/heads/${repo.branch}`;
  if (!ref) throw new Fatal(`ambiguous argument '${name}@{${when}}': unknown revision or path not in the working tree.\n${SEPARATE}`);
  const log = repo.refs.history(name === "" && !repo.branch ? "HEAD" : ref);
  const shown = name || shortRef(ref);
  if (/^\d+$/.test(when)) {
    const n = Number(when);
    if (log.length === 0 && n === 0) return repo.refs.get(ref)!;
    if (n < log.length) return log[n].oid;
    if (n === log.length && log.length > 0 && !/^0+$/.test(log[n - 1].old)) return log[n - 1].old;
    throw new Fatal(log.length === 0 ? `log for '${shown}' is empty` : `log for '${shown}' only has ${log.length} entries`);
  }
  const time = approxDate(when, repo.session.envVars.TZ);
  return (log.find((e) => e.who.time <= time) ?? log[log.length - 1])?.oid ?? repo.refs.get(ref)!;
};

const SEPARATE = "Use '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'";
export const ambiguous = (word: string) => new Fatal(`ambiguous argument '${word}': unknown revision or path not in the working tree.\n${SEPARATE}`);

/** The id a word stands for, or null when it is not a revision. */
export const tryRevision = (repo: Repo, word: string): string | null => {
  const { objects, refs } = repo;
  // REV:PATH and :PATH, a file as it was.
  const file = word.match(/^((?:[^:{]|\{[^}]*\})*):(.*)$/s);
  if (file && word !== ":") {
    const [, rev, rest] = file;
    if (rev === "" && rest.startsWith("/")) return bySubject(repo, rest.slice(1), refs.list().map(([, oid]) => oid).concat(repo.head ?? []));
    const stage = rev === "" ? rest.match(/^([0-3]):(.*)/) : null;
    const typed = stage ? stage[2] : rest;
    const path = /^\.\.?(\/|$)/.test(typed) ? inRepo(repo, typed) : typed.replace(/\/$/, "");
    if (rev === "") {
      const found = repo.stage().get(path, Number(stage?.[1] ?? 0));
      if (!found) {
        const there = repo.workTree && repo.files.exists(repo.abs(path));
        throw new Fatal(repo.stage().has(path) ? `path '${path}' is in the index, but not at stage ${stage?.[1] ?? 0}\nhint: Did you mean ':${repo.stage().list().find((e) => e.path === path)!.stage}:${path}'?` : there ? `path '${path}' exists on disk, but not in the index` : `path '${path}' does not exist (neither on disk nor in the index)`);
      }
      return found.oid;
    }
    const start = tryRevision(repo, rev);
    if (!start) throw new Fatal(`invalid object name '${rev}'.`);
    let at = toTree(repo, start);
    for (const part of path.split("/").filter(Boolean)) {
      const next = objects.get(at).type === "tree" ? objects.tree(at).find((e) => e.name === part) : undefined;
      if (!next) throw new Fatal(repo.workTree && repo.files.exists(repo.abs(path)) ? `path '${path}' exists on disk, but not in '${rev}'` : `path '${path}' does not exist in '${rev}'`);
      at = next.oid;
    }
    return at;
  }

  // What comes after a name: ^, ^2, ~3, ^{commit}.
  const tail = word.match(/^(.+?)(\^\{[^}]*\}|\^\d*|~\d*)$/s);
  if (tail) {
    const start = tryRevision(repo, tail[1]);
    if (!start) return null;
    const [, , op] = tail;
    if (op.startsWith("^{")) return peelTo(repo, start, op.slice(2, -1), word);
    const commit = objects.commitOf(start);
    if (!commit) return null;
    const n = op.length > 1 ? Number(op.slice(1)) : 1;
    if (op[0] === "^") return n === 0 ? commit : objects.commit(commit).parents[n - 1] ?? null;
    let at: string | undefined = commit;
    for (let i = 0; i < n && at; i++) at = objects.commit(at).parents[0];
    return at ?? null;
  }

  const special = word.match(/^(.*)@\{([^}]+)\}$/s);
  if (special) {
    const [, name, inner] = special;
    if (/^(u|upstream|push)$/i.test(inner)) return refs.get(upstreamRef(repo, name));
    if (/^-\d+$/.test(inner) && name === "") {
      const branch = previousBranch(repo, Number(inner.slice(1)));
      return branch && tryRevision(repo, branch);
    }
    return past(repo, name, inner);
  }
  if (word === "@") return refs.get("HEAD");

  const ref = refs.expand(word);
  if (ref) return refs.get(ref);
  const found = withPrefix(repo, word.match(/^.+-\d+-g([0-9a-f]{4,40})$/)?.[1] ?? word);
  if (found.length === 1) return found[0];
  const commits = found.filter((o) => ["commit", "tag"].includes(objects.find(o)?.type ?? ""));
  if (commits.length === 1) return commits[0];
  if (found.length > 1) throw new Fatal(`ambiguous argument '${word}': unknown revision or path not in the working tree.\n${SEPARATE}`);
  return null;
};

const bySubject = (repo: Repo, pattern: string, from: string[]): string | null => {
  const regex = new RegExp(pattern);
  return [...walkFrom(repo, from.filter((o) => repo.objects.commitOf(o)).map((o) => repo.objects.commitOf(o)!))].sort(byNewest(repo)).find((o) => regex.test(repo.objects.commit(o).message)) ?? null;
};

const toTree = (repo: Repo, oid: string): string => {
  const at = repo.objects.peel(oid);
  return repo.objects.get(at).type === "commit" ? repo.objects.commit(at).tree : at;
};

const peelTo = (repo: Repo, oid: string, kind: string, word: string): string | null => {
  if (kind === "") return repo.objects.peel(oid);
  if (kind === "object") return oid;
  if (kind.startsWith("/")) return bySubject(repo, kind.slice(1), [oid]);
  if (kind === "tree") return toTree(repo, oid);
  if (kind === "commit") return repo.objects.commitOf(oid);
  if (repo.objects.get(oid).type === kind) return oid;
  if (["tag", "blob"].includes(kind)) return null;
  throw new Fatal(`Not a valid object name ${word}`);
};

/** The id a word stands for. */
export const revision = (repo: Repo, word: string): string => {
  const oid = tryRevision(repo, word);
  if (!oid || !repo.objects.has(oid)) throw oid && /^[0-9a-f]{40}$/.test(word) ? new Fatal(`bad object ${word}`) : ambiguous(word);
  return oid;
};

/** The commit a word stands for, or null. */
export const tryCommit = (repo: Repo, word: string): string | null => {
  const oid = tryRevision(repo, word);
  return oid && repo.objects.has(oid) ? repo.objects.commitOf(oid) : null;
};
