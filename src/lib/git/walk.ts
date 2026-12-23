/** Going through the history: which commits, and in what order. */
import { Commit } from "./objects";
import { compareFiles } from "./changes";
import type { Pathspec } from "./paths";
import type { Repo } from "./repo";
import { readTree } from "./stage";

/** Every commit reachable from some, themselves included. */
export const walkFrom = (repo: Repo, from: string[], firstParent = false): Set<string> => {
  const seen = new Set<string>();
  const open = [...from];
  while (open.length > 0) {
    const oid = open.pop()!;
    if (seen.has(oid)) continue;
    seen.add(oid);
    const { parents } = repo.objects.commit(oid);
    open.push(...(firstParent ? parents.slice(0, 1) : parents));
  }
  return seen;
};

export const byNewest = (repo: Repo) => (a: string, b: string) => repo.objects.commit(b).committer.time - repo.objects.commit(a).committer.time;

export const isAncestor = (repo: Repo, old: string, of: string): boolean => old === of || walkFrom(repo, [of]).has(old);

/** The best common ancestors of two commits: none of them is behind another. */
export const mergeBases = (repo: Repo, a: string, b: string): string[] => {
  if (a === b) return [a];
  const theirs = walkFrom(repo, [b]);
  const common = [...walkFrom(repo, [a])].filter((o) => theirs.has(o));
  const behind = walkFrom(repo, common.flatMap((o) => repo.objects.commit(o).parents));
  return common.filter((o) => !behind.has(o)).sort(byNewest(repo));
};

/** Commits only one of the two has: ahead and behind. */
export const aheadBehind = (repo: Repo, mine: string, theirs: string): [ahead: number, behind: number] => {
  const [a, b] = [walkFrom(repo, [mine]), walkFrom(repo, [theirs])];
  return [[...a].filter((o) => !b.has(o)).length, [...b].filter((o) => !a.has(o)).length];
};

export interface WalkOptions {
  include: string[];
  exclude?: string[];
  order?: "date" | "topo" | "date-topo";
  firstParent?: boolean;
  spec?: Pathspec;
  /** Keep the commits that did not change the paths where history splits. */
  fullHistory?: boolean;
  /** Give each commit the parents that are shown: the graph needs them. */
  rewrite?: boolean;
}

export interface Walked {
  commit: Commit;
  /** Its parents as the walk sees them. */
  parents: string[];
}

/** A list in order of date, first come first served among equals. */
class Queue {
  private items: Commit[] = [];
  put(c: Commit): void {
    let at = this.items.findIndex((i) => i.committer.time < c.committer.time);
    if (at === -1) at = this.items.length;
    this.items.splice(at, 0, c);
  }
  take(): Commit | undefined {
    return this.items.shift();
  }
}

export const walk = (repo: Repo, o: WalkOptions): Walked[] => {
  const { objects } = repo;
  const hidden = walkFrom(repo, o.exclude ?? []);
  const changed = (tree: string | null, other: string | null) => compareFiles(readTree(objects, other), readTree(objects, tree), { spec: o.spec }).length > 0;

  const queue = new Queue();
  const seen = new Set<string>();
  const add = (oid: string) => {
    if (seen.has(oid) || hidden.has(oid)) return;
    seen.add(oid);
    queue.put(objects.commit(oid));
  };
  o.include.forEach(add);

  let list: Walked[] = [];
  /** Commits that did not change the paths, and where they lead. */
  const same = new Map<string, string[]>();
  for (let c = queue.take(); c; c = queue.take()) {
    let parents = o.firstParent ? c.parents.slice(0, 1) : c.parents;
    if (o.spec && !o.spec.all) {
      const equal = parents.find((p) => !changed(c!.tree, objects.commit(p).tree));
      const isSame = parents.length === 0 ? !changed(c.tree, null) : equal !== undefined;
      if (isSame && !o.fullHistory && equal) parents = [equal];
      if (isSame && !(o.fullHistory && o.rewrite && parents.length > 1)) same.set(c.oid, parents);
      else list.push({ commit: c, parents });
    } else list.push({ commit: c, parents });
    parents.forEach(add);
  }

  if (same.size > 0 && o.rewrite) {
    const shownBy = (oid: string): string | null => {
      while (same.has(oid)) {
        const next = same.get(oid)![0];
        if (!next) return null;
        oid = next;
      }
      return oid;
    };
    list = list.map(({ commit, parents }) => ({ commit, parents: [...new Set(parents.map(shownBy).filter((p): p is string => p !== null))] }));
  }
  return o.order === "topo" || o.order === "date-topo" ? sortTopo(list, o.order === "topo") : list;
};

/** No parent before all of its children; with `lines`, one line of history at a time. */
const sortTopo = (list: Walked[], lines: boolean): Walked[] => {
  const items = new Map(list.map((w) => [w.commit.oid, w]));
  const children = new Map(list.map((w) => [w.commit.oid, 0]));
  for (const { parents } of list) for (const p of parents) if (items.has(p)) children.set(p, children.get(p)! + 1);
  const ready = list.filter((w) => children.get(w.commit.oid) === 0);
  if (lines) ready.reverse();
  const sorted: Walked[] = [];
  while (ready.length > 0) {
    let at = lines ? ready.length - 1 : 0;
    if (!lines) ready.forEach((w, i) => (w.commit.committer.time > ready[at].commit.committer.time ? (at = i) : 0));
    const [next] = ready.splice(at, 1);
    sorted.push(next);
    for (const p of next.parents) {
      if (!items.has(p)) continue;
      children.set(p, children.get(p)! - 1);
      if (children.get(p) === 0) ready.push(items.get(p)!);
    }
  }
  return sorted;
};
