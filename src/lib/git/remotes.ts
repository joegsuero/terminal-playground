/** Other repositories this one knows: where they are, and what follows what. */
import type { Repo } from "./repo";

export interface Refspec {
  force: boolean;
  from: string;
  to: string;
}

export const parseRefspec = (text: string): Refspec => {
  const force = text.startsWith("+");
  const [from, to = ""] = (force ? text.slice(1) : text).split(":");
  return { force, from, to };
};

/** The name a refspec gives to a ref: refs/heads/x -> refs/remotes/origin/x. */
export const mapRef = (spec: Refspec, ref: string, back = false): string | null => {
  const [from, to] = back ? [spec.to, spec.from] : [spec.from, spec.to];
  if (!to) return null;
  const star = from.indexOf("*");
  if (star === -1) return ref === from ? to : null;
  const [before, after] = [from.slice(0, star), from.slice(star + 1)];
  if (!ref.startsWith(before) || !ref.endsWith(after) || ref.length < from.length - 1) return null;
  return to.replace("*", ref.slice(before.length, ref.length - after.length));
};

export const remoteNames = (repo: Repo): string[] => repo.config.sections("remote").sort();

export const fetchSpecs = (repo: Repo, remote: string): Refspec[] => repo.config.all(`remote.${remote}.fetch`).map(parseRefspec);

/** The ref here that follows one of a remote's. */
export const trackingRef = (repo: Repo, remote: string, ref: string): string | null => {
  if (remote === ".") return ref;
  for (const spec of fetchSpecs(repo, remote)) {
    const mapped = mapRef(spec, ref);
    if (mapped) return mapped;
  }
  return null;
};

export interface Upstream {
  remote: string;
  /** Its name in the remote: refs/heads/main. */
  merge: string;
  /** Where it is followed here: refs/remotes/origin/main. */
  ref: string | null;
}

/** What a branch follows. */
export const upstreamOf = (repo: Repo, branch: string): Upstream | null => {
  const remote = repo.config.get(`branch.${branch}.remote`);
  const merge = repo.config.get(`branch.${branch}.merge`);
  return remote && merge ? { remote, merge, ref: trackingRef(repo, remote, merge) } : null;
};

/** Where `git push` sends a branch. */
export const pushRemote = (repo: Repo, branch: string | null): string => {
  const { config } = repo;
  const only = remoteNames(repo);
  return (branch && (config.get(`branch.${branch}.pushremote`) ?? config.get("remote.pushdefault") ?? config.get(`branch.${branch}.remote`))) || config.get("remote.pushdefault") || (only.length === 1 ? only[0] : "origin");
};
