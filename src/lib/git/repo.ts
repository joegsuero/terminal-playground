/** One repository: where it is, its settings, objects, names and index. */
import { listUsers } from "../access";
import type { ShellSession } from "../ShellSession";
import { Config } from "./config";
import { localZone, now, parseDate } from "./dates";
import { Fatal } from "./errors";
import { Entry, Files, joined, MODE, parentDir } from "./files";
import { Ident, ObjectStore } from "./objects";
import { Refs } from "./refs";
import { FileMap, readTree, Stage, Staged } from "./stage";

export interface Where {
  gitDir: string;
  /** null in a bare repository. */
  workTree: string | null;
}

const isGitDir = (files: Files, dir: string) => files.exists(`${dir}/HEAD`) && (files.exists(`${dir}/commondir`) || (files.isDir(`${dir}/objects`) && files.isDir(`${dir}/refs`)));

/** The repository a directory is in, or null. */
export const discover = (files: Files, from: string): Where | null => {
  for (let dir = from; ; dir = parentDir(dir)) {
    const dot = files.stat(joined(dir, ".git"));
    if (dot?.kind === "dir" && isGitDir(files, joined(dir, ".git"))) return { gitDir: joined(dir, ".git"), workTree: dir };
    if (dot?.kind === "file") {
      const target = dot.content.match(/^gitdir: (.+)/)?.[1];
      if (!target) throw new Fatal(`invalid gitfile format: ${joined(dir, ".git")}`);
      const gitDir = files.session.resolvePath(target, dir);
      if (!isGitDir(files, gitDir)) throw new Fatal(`not a git repository: ${gitDir}`);
      return { gitDir, workTree: dir };
    }
    if (isGitDir(files, dir)) return { gitDir: dir, workTree: dir.endsWith("/.git") ? parentDir(dir) : null };
    if (dir === "/") return null;
  }
};

/** Git reads no repository of someone else, whose hooks and settings could run anything, unless the user says it is safe. */
export const isTrusted = (files: Files, { gitDir, workTree }: Where): boolean => {
  const { session } = files;
  const { user } = session;
  if (user.uid === 0 || [gitDir, workTree].every((p) => !p || session.getFile(p)?.owner === user.name)) return true;
  const { system, global } = configPaths(session);
  return new Config(files, { system, global }).all("safe.directory").some((dir) => dir === "*" || dir === (workTree ?? gitDir));
};

const homeOf = (session: ShellSession) => session.envVars.HOME ?? session.user.home;
export const globalConfigPath = (session: ShellSession) => session.envVars.GIT_CONFIG_GLOBAL ?? `${homeOf(session)}/.gitconfig`;

export const configPaths = (session: ShellSession, gitDir?: string) => ({
  ...(!session.envVars.GIT_CONFIG_NOSYSTEM && { system: "/etc/gitconfig" }),
  global: globalConfigPath(session),
  ...(gitDir && { local: `${gitDir}/config` }),
});

export class Repo {
  readonly files: Files;
  readonly gitDir: string;
  readonly commonDir: string;
  readonly workTree: string | null;
  readonly config: Config;
  readonly objects: ObjectStore;
  readonly refs: Refs;

  constructor(
    readonly session: ShellSession,
    where: Where,
    given: [string, string | null][] = []
  ) {
    this.files = new Files(session);
    this.gitDir = where.gitDir;
    const common = this.files.read(`${this.gitDir}/commondir`)?.trim();
    this.commonDir = common ? session.resolvePath(common, this.gitDir) : this.gitDir;
    this.config = new Config(this.files, configPaths(session, this.commonDir), given);
    this.workTree = where.workTree && !(this.commonDir === this.gitDir && this.config.bool("core.bare")) ? where.workTree : null;
    this.objects = new ObjectStore(this.files, `${this.commonDir}/objects`);
    this.refs = new Refs(this.files, this.gitDir, this.commonDir, () => this.who("committer", false), () => this.config.bool("core.logallrefupdates", this.workTree !== null));
  }

  // ---- People ------------------------------------------------------------------

  /** Author or committer, now. `strict` when a commit needs it: a guess is not enough. */
  who(role: "author" | "committer", strict = true): Ident {
    const { envVars: env, user } = this.session;
    const upper = role.toUpperCase();
    const gecos = listUsers(this.session.vfs).some((u) => u.name === user.name) ? this.fullName(user.name) : "";
    const name = env[`GIT_${upper}_NAME`] ?? this.config.get(`${role}.name`) ?? this.config.get("user.name") ?? gecos;
    const email = env[`GIT_${upper}_EMAIL`] ?? this.config.get(`${role}.email`) ?? this.config.get("user.email") ?? env.EMAIL;
    const host = env.HOSTNAME ?? "localhost";
    if (strict && email === undefined) throw new Unknown(role, `unable to auto-detect email address (got '${user.name}@${host}.(none)')`);
    if (strict && !name) throw new Unknown(role, `empty ident name (for <${email}>) not allowed`);
    const when = env[`GIT_${upper}_DATE`];
    const date = when ? parseDate(when, env.TZ) : { time: now(), zone: localZone(now(), env.TZ) };
    if (!date) throw new Fatal(`invalid date format: ${when}`);
    // Git drops what would break the format of a commit.
    const clean = (s: string) => s.replace(/[<>\n]/g, "").replace(/^[\s.,:;"\\']+|[\s.,:;"\\']+$/g, "");
    return { name: clean(name), email: clean(email ?? `${user.name}@${host}.(none)`), ...date };
  }

  private fullName(user: string): string {
    const row = (this.files.read("/etc/passwd") ?? "").split("\n").find((l) => l.startsWith(`${user}:`));
    return row?.split(":")[4]?.split(",")[0] ?? "";
  }

  // ---- Where HEAD is -------------------------------------------------------------

  get head(): string | null {
    return this.refs.get("HEAD");
  }

  /** The branch HEAD is on, without refs/heads/; null when it is detached. */
  get branch(): string | null {
    return this.refs.symbolic("HEAD")?.replace(/^refs\/heads\//, "") ?? null;
  }

  /** The files of the last commit; none before the first one. */
  headFiles(): FileMap {
    return this.filesOf(this.head);
  }

  filesOf(commit: string | null): FileMap {
    return readTree(this.objects, commit && this.objects.commit(commit).tree);
  }

  // ---- The index and the files -----------------------------------------------------

  get stagePath(): string {
    return this.session.envVars.GIT_INDEX_FILE ?? `${this.gitDir}/index`;
  }

  stage(): Stage {
    return Stage.parse(this.files.read(this.stagePath));
  }

  saveStage(stage: Stage): void {
    this.files.write(this.stagePath, stage.toString());
  }

  /** A path of the repository as an absolute one. */
  abs(path: string): string {
    return joined(this.workTree!, path);
  }

  /** Where the shell is, inside the repository: "" at the top, or "src/lib/". */
  get prefix(): string {
    const { cwd } = this.session;
    if (!this.workTree || cwd === this.workTree) return "";
    const top = this.workTree === "/" ? "/" : `${this.workTree}/`;
    return cwd.startsWith(top) ? `${cwd.slice(top.length)}/` : "";
  }

  workEntry(path: string): Entry | null {
    // A link or a file where a directory of the path should be hides what was inside.
    const entry = this.files.stat(this.abs(path));
    return entry?.kind === "dir" ? null : entry;
  }

  /** A file as it is now, in the form the index has it. Nothing is stored. */
  workFile(path: string): Staged | null {
    const entry = this.workEntry(path);
    if (!entry) return this.innerRepo(path);
    return { mode: this.fileMode(entry, path), oid: this.files.hash(entry) };
  }

  /** A repository inside this one counts as one thing: the commit it is on. */
  private innerRepo(path: string): Staged | null {
    const dir = this.abs(path);
    if (!this.files.isDir(dir)) return null;
    const where = this.files.exists(`${dir}/.git`) ? discover(this.files, dir) : null;
    const oid = where && new Repo(this.session, where).head;
    if (oid) return { mode: MODE.commit, oid };
    const known = this.stage().get(path);
    return known?.mode === MODE.commit ? known : null;
  }

  private fileMode(entry: Entry, path: string): string {
    if (this.config.bool("core.filemode", true) || entry.kind === "link") return entry.mode;
    return this.stage().get(path)?.mode ?? "100644";
  }

  /** Store a file and return its entry for the index. */
  storeFile(path: string): Staged | null {
    const file = this.workFile(path);
    if (file && file.mode !== MODE.commit) this.objects.write("blob", this.workEntry(path)!.content);
    return file;
  }

  // ---- Files that say what is going on -----------------------------------------------

  /** MERGE_HEAD, MERGE_MSG and the like. */
  state(name: string): string | null {
    return this.files.read(`${this.gitDir}/${name}`);
  }
  setState(name: string, text: string): void {
    this.files.write(`${this.gitDir}/${name}`, text);
  }
  clearState(...names: string[]): void {
    for (const name of names) this.files.remove(`${this.gitDir}/${name}`);
  }

  // ---- Short ids -----------------------------------------------------------------------

  /** The shortest start of an id that no other object has, of 7 characters at least. */
  short(oid: string, length = this.abbrev): string {
    if (length >= 40) return oid;
    const near = [
      ...this.files.list(`${this.objects.dir}/${oid.slice(0, 2)}`).map((n) => oid.slice(0, 2) + n),
      ...this.objects.packs().flatMap((p) => [...p.index.keys()].filter((o) => o.startsWith(oid.slice(0, 4)))),
    ].filter((o) => o !== oid);
    while (length < 40 && near.some((o) => o.startsWith(oid.slice(0, length)))) length++;
    return oid.slice(0, length);
  }

  get abbrev(): number {
    const set = this.config.get("core.abbrev");
    if (set === "no") return 40;
    return Number(set) >= 4 ? Math.min(40, Number(set)) : 7;
  }
}

/** Git does not know who is committing. */
export class Unknown extends Fatal {
  constructor(
    private role: string,
    message: string
  ) {
    super(message);
  }
  get text() {
    return `${this.role === "author" ? "Author" : "Committer"} identity unknown

*** Please tell me who you are.

Run

  git config --global user.email "you@example.com"
  git config --global user.name "Your Name"

to set your account's default identity.
Omit --global to set the identity only in this repository.

fatal: ${this.message}
`;
  }
}
