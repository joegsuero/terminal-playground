/** The names shown beside a commit: (HEAD -> main, tag: v1.0, origin/main). */
import type { Paint } from "./patch";
import type { Repo } from "./repo";

export interface Name {
  ref: string;
  kind: "head" | "branch" | "remote" | "tag" | "stash" | "grafted";
}

/** Names by commit, in the order git shows them. */
export const namesByCommit = (repo: Repo): Map<string, Name[]> => {
  const names = new Map<string, Name[]>();
  const add = (oid: string | null, name: Name) => {
    if (oid) names.set(oid, [name, ...(names.get(oid) ?? [])]);
  };
  for (const [ref, oid] of repo.refs.list()) {
    const kind = ref.startsWith("refs/heads/") ? "branch" : ref.startsWith("refs/remotes/") ? "remote" : ref.startsWith("refs/tags/") ? "tag" : ref === "refs/stash" ? "stash" : null;
    if (kind && repo.objects.has(oid)) add(repo.objects.commitOf(oid), { ref, kind });
  }
  add(repo.head, { ref: "HEAD", kind: "head" });
  for (const oid of repo.objects.shallow) add(oid, { ref: "grafted", kind: "grafted" });
  return names;
};

/** The names of a commit, with no parentheses. Empty when it has none. */
export const decoration = (repo: Repo, names: Name[] | undefined, paint: Paint, style: "short" | "full" = "short"): string => {
  if (!names) return "";
  const current = repo.refs.symbolic("HEAD");
  const short = (n: Name) => (style === "full" ? n.ref : n.kind === "stash" ? "refs/stash" : n.ref.replace(/^refs\/(heads|remotes|tags)\//, ""));
  const hasHead = names.some((n) => n.kind === "head");
  const on = hasHead && names.find((n) => n.ref === current);
  return names
    .filter((n) => n !== on)
    .map((n) => {
      if (n.kind === "head") return on ? paint("decorate.head", "HEAD") + paint("diff.commit", " -> ") + paint("decorate.branch", short(on)) : paint("decorate.head", "HEAD");
      if (n.kind === "tag") return paint("decorate.tag", `tag: `) + paint("decorate.tag", short(n));
      return paint(`decorate.${n.kind}`, short(n));
    })
    .join(paint("diff.commit", ", "));
};
