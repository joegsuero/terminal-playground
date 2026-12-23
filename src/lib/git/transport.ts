/** Reaching another repository: by its path here, or by an https or ssh address. */
import { Fatal } from "./errors";
import { Files } from "./files";
import { EMPTY_URL, hosted, isKnownHost, READY_URLS } from "./hosted";
import type { GitObject } from "./objects";
import { discover, Repo } from "./repo";

export interface Remote {
  repo: Repo;
  /** It is on another computer: git tells how the transfer goes. */
  far: boolean;
  host?: string;
  /** Without .git at the end: how fetch names it. */
  shown: string;
}

const NO_ACCESS = "Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.";

/** The other computer has something to say before git gives up. */
class Refused extends Fatal {
  constructor(private whole: string) {
    super(whole);
  }
  get text() {
    return this.whole;
  }
}

export interface Address {
  host: string;
  path: string;
  scheme: "https" | "http" | "ssh" | "git";
}

/** The parts of an address on the network, or null when it is a path. */
export const parseAddress = (url: string): Address | null => {
  const full = url.match(/^(https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.*)$/);
  if (full) return { scheme: full[1] as Address["scheme"], host: full[2].toLowerCase(), path: full[3] };
  const short = url.match(/^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/);
  return short ? { scheme: "ssh", host: short[1].toLowerCase(), path: short[2] } : null;
};

/** A repository of this computer, by its path: with .git, without it, or inside. */
export const localRepo = (from: Repo | { files: Files }, path: string): Repo | null => {
  const { files } = from;
  const abs = files.session.resolvePath(path.replace(/^file:\/\//, ""));
  for (const dir of [`${abs}/.git`, abs, `${abs}.git`]) {
    if (!files.exists(`${dir}/HEAD`)) continue;
    const where = discover(files, dir);
    if (where) return new Repo(files.session, { ...where, workTree: dir.endsWith("/.git") ? dir.slice(0, -5) : null });
  }
  return null;
};

export const connect = (files: Files, url: string): Remote => {
  const { session } = files;
  const shown = url.replace(/\/+$/, "").replace(/\.git$/, "");
  const address = parseAddress(url);
  if (!address) {
    const repo = localRepo({ files }, url);
    if (!repo) throw new Fatal(`'${url}' does not appear to be a git repository\nfatal: ${NO_ACCESS}`);
    return { repo, far: false, shown };
  }
  const { scheme, host, path } = address;
  if (session.offline || !isKnownHost(session, host)) {
    if (scheme === "ssh") throw new Refused(`ssh: Could not resolve hostname ${host}: Name or service not known\nfatal: ${NO_ACCESS}\n`);
    throw new Fatal(`unable to access '${url.replace(/\/?$/, "/")}': Could not resolve host: ${host}`);
  }
  const repo = hosted(session, host, path);
  if (!repo) {
    const refused = new Refused(scheme === "ssh" ? `ERROR: Repository not found.\nfatal: ${NO_ACCESS}\n` : `remote: Repository not found.\nfatal: repository '${url.replace(/\/?$/, "/")}' not found\n`);
    refused.aside = `(the network is simulated: you can clone ${READY_URLS.join(" and ")}, and push to ${EMPTY_URL})`;
    throw refused;
  }
  return { repo, far: true, host, shown };
};

/** The objects some commits need that the other side does not have. With `depth`, only the last commits of each line. */
export const missingObjects = (from: Repo, to: Repo, wanted: string[], depth = Infinity): { objects: Map<string, GitObject>; cut: string[] } => {
  const objects = new Map<string, GitObject>();
  const cut: string[] = [];
  const take = (oid: string): GitObject | null => {
    if (objects.has(oid) || to.objects.has(oid)) return null;
    const o = from.objects.get(oid);
    objects.set(oid, o);
    return o;
  };
  const tree = (oid: string): void => {
    if (!take(oid)) return;
    for (const e of from.objects.tree(oid)) {
      if (e.mode === "40000") tree(e.oid);
      else if (e.mode !== "160000") take(e.oid);
    }
  };
  let level = wanted;
  for (let n = 1; level.length > 0; n++) {
    const next: string[] = [];
    for (let oid of level) {
      for (let o = from.objects.get(oid); o.type === "tag"; o = from.objects.get(oid)) {
        take(oid);
        oid = from.objects.tag(oid).object;
      }
      const { type } = from.objects.get(oid);
      if (type !== "commit") {
        if (type === "tree") tree(oid);
        else take(oid);
        continue;
      }
      if (!take(oid)) continue;
      const c = from.objects.commit(oid);
      tree(c.tree);
      if (n >= depth && c.parents.length > 0) cut.push(oid);
      else next.push(...c.parents);
    }
    level = next;
  }
  return { objects, cut };
};

const bytes = (n: number) => (n < 1024 ? `${n} bytes` : `${(n / 1024).toFixed(2)} KiB`);
const total = (objects: Map<string, GitObject>) => [...objects.values()].reduce((n, o) => n + Math.max(20, Math.round(o.body.length * 0.55)), 0);

/** What the pane shows while objects come: counted and measured, as git does. */
export const receiving = (objects: Map<string, GitObject>, unpacking: boolean): string => {
  const n = objects.size;
  const packed = Math.max(1, Math.round(n * 0.7));
  const size = bytes(total(objects));
  const counted = `remote: Enumerating objects: ${n}, done.\nremote: Counting objects: 100% (${n}/${n}), done.\nremote: Compressing objects: 100% (${packed}/${packed}), done.\nremote: Total ${n} (delta 0), reused ${n} (delta 0), pack-reused 0\n`;
  return counted + (unpacking ? `Unpacking objects: 100% (${n}/${n}), ${size} | ${size}/s, done.\n` : `Receiving objects: 100% (${n}/${n}), ${size} | ${size}/s, done.\n`);
};

export const sending = (objects: Map<string, GitObject>): string => {
  const n = objects.size;
  if (n === 0) return "Total 0 (delta 0), reused 0 (delta 0), pack-reused 0\n";
  const packed = Math.max(1, Math.round(n * 0.7));
  const size = bytes(total(objects));
  return `Enumerating objects: ${n}, done.\nCounting objects: 100% (${n}/${n}), done.\nDelta compression using up to 8 threads\nCompressing objects: 100% (${packed}/${packed}), done.\nWriting objects: 100% (${n}/${n}), ${size} | ${size}/s, done.\nTotal ${n} (delta 0), reused 0 (delta 0), pack-reused 0\n`;
};
