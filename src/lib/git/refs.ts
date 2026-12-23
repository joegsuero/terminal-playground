/** Branches, tags and the other names of commits, and the log of where they were. */
import { Failed } from "./errors";
import type { Files } from "./files";
import { Ident, identText, parseIdent, ZERO } from "./objects";

export interface LogEntry {
  old: string;
  oid: string;
  who: Ident;
  message: string;
}

const LOGGED = /^(HEAD$|refs\/(heads|remotes|notes)\/|refs\/stash$)/;
/** Kept apart for each worktree. */
const OWN = /^(?!refs\/)|^refs\/(bisect|worktree|rewritten)\//;

/** The places a short name may stand for, in the order git tries them. */
export const RULES = ["", "refs/", "refs/tags/", "refs/heads/", "refs/remotes/"];

export const shortRef = (ref: string) => ref.replace(/^refs\/(heads|tags|remotes)\//, "");

/** Whether git accepts a name for a branch or a tag. */
export const validName = (name: string): boolean =>
  // eslint-disable-next-line no-control-regex
  name !== "" && name !== "@" && !/[\x00-\x20~^:?*[\\\x7f]|\.\.|@\{|\/\/|^\/|\/$|\.$|(^|\/)\.|\.lock(\/|$)/.test(name) && !name.startsWith("-");

export class Refs {
  constructor(
    private files: Files,
    readonly gitDir: string,
    readonly commonDir: string,
    /** Whose name goes in the log. */
    private who: () => Ident,
    private logging: () => boolean
  ) {}

  private pathOf(ref: string) {
    return `${OWN.test(ref) ? this.gitDir : this.commonDir}/${ref}`;
  }

  private packed(): Map<string, string> {
    const text = this.files.read(`${this.commonDir}/packed-refs`) ?? "";
    return new Map(text.split("\n").filter((l) => /^[0-9a-f]{40} /.test(l)).map((l) => [l.slice(41), l.slice(0, 40)]));
  }

  /** The commit a full name has, following symbolic ones. */
  get(ref: string, depth = 0): string | null {
    const text = this.files.read(this.pathOf(ref))?.trim();
    if (text?.startsWith("ref:")) return depth > 5 ? null : this.get(text.slice(4).trim(), depth + 1);
    if (text && /^[0-9a-f]{40}/.test(text)) return text.slice(0, 40);
    return this.packed().get(ref) ?? null;
  }

  /** The name HEAD (or another symbolic ref) points to. */
  symbolic(ref = "HEAD"): string | null {
    const text = this.files.read(this.pathOf(ref))?.trim();
    return text?.startsWith("ref:") ? text.slice(4).trim() : null;
  }

  /** The full name of a short one, or null. */
  expand(name: string): string | null {
    if (/[\s~^:?*[\\]|\.\./.test(name) || name === "") return null;
    const found = RULES.map((r) => r + name).find((full) => (full.includes("/") || /^[A-Z_]+$/.test(full)) && this.get(full) !== null);
    if (found) return found;
    return this.get(`refs/remotes/${name}/HEAD`) ? `refs/remotes/${name}/HEAD` : null;
  }

  /** Every ref under a prefix, in order, with its commit. */
  list(prefix = "refs/"): [ref: string, oid: string][] {
    const found = this.packed();
    const walk = (dir: string, top: string) => {
      for (const name of this.files.list(`${top}/${dir}`)) {
        const ref = `${dir}/${name}`;
        if (this.files.isDir(`${top}/${ref}`)) walk(ref, top);
        else {
          const oid = this.get(ref);
          if (oid) found.set(ref, oid);
        }
      }
    };
    walk("refs", this.commonDir);
    if (this.gitDir !== this.commonDir && this.files.isDir(`${this.gitDir}/refs`)) walk("refs", this.gitDir);
    return [...found].filter(([ref]) => ref.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1));
  }

  private log(ref: string, old: string, oid: string, message: string): void {
    const path = `${OWN.test(ref) ? this.gitDir : this.commonDir}/logs/${ref}`;
    if (!LOGGED.test(ref) || !(this.logging() || this.files.exists(path))) return;
    this.files.append(path, `${old} ${oid} ${identText(this.who())}${message ? `\t${message.replace(/\s*\n\s*/g, " ").trim()}` : ""}\n`);
  }

  /** Point a ref at a commit. HEAD moves the branch it is on. */
  update(ref: string, oid: string, message = ""): void {
    const target = this.symbolic(ref) ?? ref;
    const old = this.get(target) ?? ZERO;
    this.checkRoom(target);
    this.files.write(this.pathOf(target), `${oid}\n`);
    if (old !== oid || target === "HEAD" || message) this.log(target, old, oid, message);
    if (target !== "HEAD" && this.symbolic("HEAD") === target) this.log("HEAD", old, oid, message);
  }

  /** A branch cannot be a directory of branches too. */
  private checkRoom(ref: string): void {
    const taken = this.list().map(([r]) => r).find((r) => ref.startsWith(`${r}/`) || r.startsWith(`${ref}/`));
    if (taken) throw new Failed(`fatal: cannot lock ref '${ref}': '${taken}' exists; cannot create '${ref}'\n`, 128);
    // What deleted branches left behind.
    if (this.files.isDir(this.pathOf(ref))) this.files.remove(this.pathOf(ref));
    if (this.files.isDir(`${this.commonDir}/logs/${ref}`)) this.files.remove(`${this.commonDir}/logs/${ref}`);
  }

  /** Put HEAD on a branch, or on a commit by itself. */
  setHead(target: { ref: string } | { oid: string }, message: string, from = this.get("HEAD") ?? ZERO): void {
    this.files.write(this.pathOf("HEAD"), "ref" in target ? `ref: ${target.ref}\n` : `${target.oid}\n`);
    const now = this.get("HEAD");
    if (now && message) this.log("HEAD", from, now, message);
  }

  setSymbolic(ref: string, target: string): void {
    this.files.write(this.pathOf(ref), `ref: ${target}\n`);
  }

  delete(ref: string): void {
    this.files.removeUp(this.pathOf(ref), `${this.commonDir}/refs/heads`);
    const packed = this.packed();
    if (packed.delete(ref)) this.writePacked(packed);
    this.files.removeUp(`${this.commonDir}/logs/${ref}`, `${this.commonDir}/logs/refs/heads`);
  }

  private writePacked(refs: Map<string, string>): void {
    const lines = [...refs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([ref, oid]) => `${oid} ${ref}\n`);
    this.files.write(`${this.commonDir}/packed-refs`, `# pack-refs with: peeled fully-peeled sorted \n${lines.join("")}`);
  }

  /** Move every ref to the one file, as `git gc` does. */
  pack(add: Iterable<[string, string]> = this.list().filter(([ref]) => !OWN.test(ref) && !this.symbolic(ref))): void {
    const all = new Map([...this.packed(), ...add]);
    if (all.size === 0) return;
    this.writePacked(all);
    for (const [ref] of all) {
      const top = ref.split("/").slice(0, 2).join("/");
      if (this.files.exists(this.pathOf(ref)) && !this.symbolic(ref)) this.files.removeUp(this.pathOf(ref), `${this.commonDir}/${top}`);
    }
  }

  rename(from: string, to: string, message: string): void {
    const oid = this.get(from)!;
    const onIt = this.symbolic("HEAD") === from;
    const log = this.files.read(`${this.commonDir}/logs/${from}`);
    this.delete(from);
    this.checkRoom(to);
    if (log !== null) this.files.write(`${this.commonDir}/logs/${to}`, log);
    this.files.write(this.pathOf(to), `${oid}\n`);
    this.log(to, oid, oid, message);
    if (onIt) {
      // git writes both halves: leaving the old name, and arriving at the new one.
      this.setSymbolic("HEAD", to);
      this.log("HEAD", oid, ZERO, message);
      this.log("HEAD", ZERO, oid, message);
    }
  }

  /** What a ref was, newest first. */
  history(ref: string): LogEntry[] {
    const text = this.files.read(`${OWN.test(ref) ? this.gitDir : this.commonDir}/logs/${ref}`) ?? "";
    return text.split("\n").filter(Boolean).reverse().map((l) => {
      const [head, message = ""] = l.split(/\t(.*)/s);
      return { old: head.slice(0, 40), oid: head.slice(41, 81), who: parseIdent(head.slice(82)), message };
    });
  }

  writeHistory(ref: string, entries: LogEntry[]): void {
    const path = `${OWN.test(ref) ? this.gitDir : this.commonDir}/logs/${ref}`;
    this.files.write(path, [...entries].reverse().map((e) => `${e.old} ${e.oid} ${identText(e.who)}\t${e.message}\n`).join(""));
  }

  hasHistory(ref: string): boolean {
    return this.files.exists(`${OWN.test(ref) ? this.gitDir : this.commonDir}/logs/${ref}`);
  }
}
