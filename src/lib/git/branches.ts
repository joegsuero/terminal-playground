/** Making branches, and saying what each follows. */
import { Failed, Fatal } from "./errors";
import { shortRef, validName } from "./refs";
import { fetchSpecs, mapRef, remoteNames } from "./remotes";
import type { Repo } from "./repo";
import { branchNamed, refNamed, tryCommit } from "./revision";

/** The remote and the branch there that a ref of ours stands for. */
export const followed = (repo: Repo, ref: string): { remote: string; merge: string } | null => {
  if (ref.startsWith("refs/heads/")) return { remote: ".", merge: ref };
  for (const remote of remoteNames(repo)) {
    for (const spec of fetchSpecs(repo, remote)) {
      const merge = mapRef(spec, ref, true);
      if (merge) return { remote, merge };
    }
  }
  return null;
};

/** Make a branch follow a ref. Returns what git says about it. */
export const follow = (repo: Repo, branch: string, ref: string): string => {
  const what = followed(repo, ref);
  if (!what) throw new Fatal(`cannot set up tracking information; starting point '${shortRef(ref)}' is not a branch`);
  if (what.remote === "." && what.merge === `refs/heads/${branch}`) return `warning: not setting branch '${branch}' as its own upstream\n`;
  repo.config.set(`branch.${branch}.remote`, what.remote);
  repo.config.set(`branch.${branch}.merge`, what.merge);
  const rebase = repo.config.get("branch.autosetuprebase");
  const always = rebase === "always" || (rebase === "remote" && what.remote !== ".") || (rebase === "local" && what.remote === ".");
  if (always) repo.config.set(`branch.${branch}.rebase`, "true");
  return `branch '${branch}' set up to track '${shortRef(ref)}'${always ? " by rebasing" : ""}.\n`;
};

export interface NewBranch {
  force?: boolean;
  /** true: follow the start; false: do not; undefined: only when it is a remote's branch. */
  track?: boolean;
  /** For the log: "Created from" uses the word the user typed. */
  quiet?: boolean;
}

/** Create a branch, or move one with `force`. Returns its commit and what to say. */
export const createBranch = (repo: Repo, name: string, start: string, o: NewBranch = {}): { oid: string; said: string } => {
  if (!validName(name) || name === "HEAD") throw new Fatal(`'${name}' is not a valid branch name`);
  const ref = `refs/heads/${name}`;
  const existed = repo.refs.get(ref) !== null;
  if (existed && !o.force) throw new Fatal(`a branch named '${name}' already exists`);
  const oid = tryCommit(repo, start);
  if (!oid) throw new Fatal(`not a valid object name: '${start === "HEAD" ? repo.branch ?? "HEAD" : start}'`);
  if (existed) repo.refs.update(ref, oid, `branch: Reset to ${start}`);
  else repo.refs.update(ref, oid, `branch: Created from ${start}`);
  const from = refNamed(repo, start);
  const auto = repo.config.get("branch.autosetupmerge") ?? "true";
  const tracks = o.track ?? (from !== null && ((from.startsWith("refs/remotes/") && auto !== "false" && followed(repo, from) !== null) || (auto === "always" && from.startsWith("refs/heads/"))));
  if (o.track && !from) throw new Fatal(`cannot set up tracking information; starting point '${start}' is not a branch`);
  return { oid, said: tracks && from ? follow(repo, name, from) : "" };
};

/** The remote branch a short name can only mean, when there is no such branch here. */
export const onlyRemoteBranch = (repo: Repo, name: string): string | null => {
  const found = remoteNames(repo).map((r) => `refs/remotes/${r}/${name}`).filter((ref) => repo.refs.get(ref) !== null);
  if (found.length > 1) {
    const chosen = repo.config.get("checkout.defaultremote");
    if (chosen && found.includes(`refs/remotes/${chosen}/${name}`)) return `refs/remotes/${chosen}/${name}`;
    throw new Failed(`hint: If you meant to check out a remote tracking branch on, e.g. 'origin',\nhint: you can do so by fully qualifying the name with the --track option:\nhint: \nhint:     git checkout --track origin/<name>\nhint: \nhint: If you'd like to always have checkouts of an ambiguous <name> prefer\nhint: one remote, e.g. the 'origin' remote, consider setting\nhint: checkout.defaultRemote=origin in your config.\nfatal: '${name}' matched multiple (${found.length}) remote tracking branches\n`, 128);
  }
  return found[0] ?? null;
};

/** The branch a word names, "-" and @{-1} included, or null when it is not one. */
export const localBranch = (repo: Repo, word: string): string | null => {
  const name = branchNamed(repo, word).replace(/^refs\/heads\//, "");
  return repo.refs.get(`refs/heads/${name}`) !== null ? name : null;
};

/** Forget what a branch had in the settings. */
export const forgetBranch = (repo: Repo, name: string): void => {
  repo.config.editSection(`branch.${name}`, null);
};
