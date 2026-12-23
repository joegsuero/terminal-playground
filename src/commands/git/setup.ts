/** Starting out: init and config. */
import { Failed, Fatal } from "@/lib/git/errors";
import { Files } from "@/lib/git/files";
import { createRepository } from "@/lib/git/create";
import { boolOf, normalKey, parseConfig, Setting } from "@/lib/git/config";
import { validName } from "@/lib/git/refs";
import { configPaths, discover } from "@/lib/git/repo";
import type { Running } from "@/lib/process";
import type { Git, Sub } from "./context";
import { usageText } from "./options";

/** The name of the first branch: what the user set, or git's own choice with a word about it. */
export const firstBranch = (git: Git, given?: string, quiet = false): string => {
  if (given !== undefined) {
    if (!validName(given)) throw new Fatal(`invalid initial branch name: '${given}'`);
    return given;
  }
  const set = git.config.get("init.defaultbranch");
  if (set) return set;
  if (!quiet) git.err(git.hintText("Using 'master' as the name for the initial branch. This default branch name\nis subject to change. To configure the initial branch name to use in all\nof your new repositories, which will suppress this warning, call:\n\n\tgit config --global init.defaultBranch <name>\n\nNames commonly chosen instead of 'master' are 'main', 'trunk' and\n'development'. The just-created branch can be renamed via this command:\n\n\tgit branch -m <name>"));
  return "master";
};

export const init: Sub = {
  name: "init",
  about: "Create an empty Git repository or reinitialize an existing one",
  usage: ["git init [-q | --quiet] [--bare] [-b <branch-name> | --initial-branch=<branch-name>] [<directory>]"],
  options: [["--[no-]bare", "create a bare repository"], ["-q, --[no-]quiet", "be quiet"], ["-b, --[no-]initial-branch <name>", "override the name of the initial branch"]],
  examples: [["git init", "start keeping the history of this directory"], ["git init -b main site", "in a new directory, with this first branch"], ["git init --bare site.git", "one to push to, without files to edit"]],
  run(a, git) {
    const { session } = git;
    if (a.words.length > 1) throw new Failed(usageText(init.usage, init.options!), 129);
    const dir = session.resolvePath(a.words[0] ?? ".");
    const bare = a.has("bare");
    const found = session.getFile(dir) ? discover(new Files(session), dir) : null;
    const gitDir = bare ? dir : found?.workTree === dir ? found.gitDir : `${dir === "/" ? "" : dir}/.git`;
    const again = session.pathExists(`${gitDir}/HEAD`);
    if (session.pathExists(dir) && !session.isDirectory(dir)) throw new Fatal(`cannot mkdir ${a.words[0]}: File exists`);
    const files = new Files(session);
    try {
      files.mkdir(gitDir);
    } catch (e) {
      if (e instanceof Failed) throw a.words[0] === undefined ? new Failed(`${gitDir}: ${session.problem}\n`) : new Fatal(`cannot mkdir ${a.words[0]}: ${session.problem}`);
      throw e;
    }
    if (again && a.text("initial-branch")) git.err(`warning: re-init: ignored --initial-branch=${a.text("initial-branch")}\n`);
    createRepository(session, gitDir, { bare, branch: again ? "" : firstBranch(git, a.text("initial-branch"), false) });
    if (!a.has("quiet")) git.out(`${again ? "Reinitialized existing" : "Initialized empty"} Git repository in ${gitDir}/\n`);
  },
};

// ---- config ----------------------------------------------------------------------------------

/** A value as --type asks for it. */
const typed = (value: string | null, type: string | undefined, key: string): string => {
  if (type === "bool" || type === "bool-or-int") {
    const known = value === null ? true : boolOf(value);
    if (known === undefined && type === "bool-or-int" && /^-?\d+$/.test(value!)) return value!;
    if (known === undefined) throw new Fatal(`bad boolean config value '${value}' for '${key}'`);
    return String(known);
  }
  if (type === "int") {
    const m = value?.match(/^(-?\d+)([kmg]?)$/i);
    if (!m) throw new Fatal(`bad numeric config value '${value}' for '${key}': invalid unit`);
    return String(Number(m[1]) * { "": 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[m[2].toLowerCase()]!);
  }
  return value ?? "";
};

export const config: Sub = {
  name: "config",
  about: "Get and set repository or global options",
  usage: ["git config [<options>]"],
  options: [
    ["Config file location"],
    ["--[no-]global", "use global config file"], ["--[no-]system", "use system config file"], ["--[no-]local", "use repository config file"], ["-f, --[no-]file <file>", "use given config file"],
    [],
    ["Action"],
    ["--[no-]get", "get value: name [value-pattern]"], ["--[no-]get-all", "get all values: key [value-pattern]"], ["--[no-]get-regexp", "get values for regexp: name-regex [value-pattern]"], ["--[no-]replace-all", "replace all matching variables: name value [value-pattern]"], ["--[no-]add", "add a new variable: name value"], ["--[no-]unset", "remove a variable: name [value-pattern]"], ["--[no-]unset-all", "remove all matches: name [value-pattern]"], ["--[no-]rename-section", "rename section: old-name new-name"], ["--[no-]remove-section", "remove a section: name"], ["-l, --[no-]list", "list all"], ["-e, --[no-]edit", "open an editor"],
    [],
    ["Type"],
    ["-t, --[no-]type <type>", "value is given this type"], ["--bool", 'value is "true" or "false"'], ["--int", "value is decimal number"],
    [],
    ["Other"],
    ["--[no-]name-only", "show variable names only"], ["--[no-]show-origin", "show origin of config (file, standard input, blob, command line)"], ["--[no-]show-scope", "show scope of config (worktree, local, global, system, command)"], ["--[no-]default <value>", "with --get, use default value when missing entry"],
  ],
  details: "Settings live in three files: /etc/gitconfig for everyone (--system), ~/.gitconfig for you (--global) and .git/config for one repository (--local). The closest one wins.",
  examples: [["git config --global user.name 'Ana Ruiz'", "who signs your commits"], ["git config --list --show-origin", "every setting, and the file it comes from"], ["git config --global alias.lg 'log --oneline --graph'", "a command of your own: git lg"], ["git config --global core.editor vim", "the editor for messages"]],
  pages: (a) => a.has("list"),
  *run(a, git): Running<number | void> {
    const { session } = git;
    const levels = ["global", "system", "local"].filter((l) => a.has(l));
    if (levels.length + Number(a.has("file")) > 1) throw new Failed(`error: only one config file at a time\n${usageText(config.usage, config.options!)}`, 129);
    const [level] = levels;
    const repo = git.maybeRepo;
    const verb = a.latest("get", "get-all", "get-regexp", "replace-all", "add", "unset", "unset-all", "rename-section", "remove-section", "list", "edit");
    const writes = verb ? !/^(get|list)/.test(verb) : a.words.length > 1;
    if (level === "local" && !repo) throw new Fatal(writes ? "--local can only be used inside a git repository" : "--local can only be used inside a git repository");
    const paths = configPaths(session, repo?.commonDir);
    const file = a.text("file") !== undefined ? session.resolvePath(a.text("file")!) : level === "global" ? paths.global : level === "system" ? "/etc/gitconfig" : repo ? `${repo.commonDir}/config` : undefined;
    const only = level !== undefined || a.has("file");
    const store = git.config;
    const shownFile = (path: string) => (repo && path === `${repo.commonDir}/config` && path.startsWith(`${session.cwd === "/" ? "" : session.cwd}/`) ? path.slice(session.cwd.length + (session.cwd === "/" ? 0 : 1)) : path);
    if (only && !writes && file && session.getFile(file) === null && verb === "list") throw new Fatal(`unable to read config file '${file}': No such file or directory`);
    const known = only ? store.readFile(file!, (level ?? "command") as Setting["scope"]) : store.settings;
    const type = a.has("bool") ? "bool" : a.has("int") ? "int" : a.text("type");
    const tag = (s: Setting) => (a.has("show-scope") ? `${s.scope}\t` : "") + (a.has("show-origin") ? `${s.scope === "command" && !only ? s.file : `file:${shownFile(s.file)}`}\t` : "");
    const [key, value, third] = a.words;

    const checked = (name: string | undefined): string => {
      if (name === undefined) throw new Failed(`error: wrong number of arguments\n${usageText(config.usage, config.options!)}`, 129);
      if (!name.includes(".")) throw new Failed(`error: key does not contain a section: ${name}\n`, writes ? 2 : 1);
      if (name.endsWith(".")) throw new Failed(`error: key does not contain variable name: ${name}\n`, writes ? 2 : 1);
      if (!/^[A-Za-z0-9-]+\.([^\n]*\.)?[A-Za-z][A-Za-z0-9-]*$/.test(name)) throw new Failed(`error: invalid key: ${name}\n`, 1);
      return normalKey(name);
    };
    const target = (): string => {
      if (!file) throw new Failed("fatal: not in a git directory\n", 128);
      return file;
    };
    const matching = (pattern: string | undefined) => {
      const not = pattern?.startsWith("!");
      const regex = pattern === undefined ? null : new RegExp(not ? pattern.slice(1) : pattern);
      return (v: string | null) => regex === null || regex.test(v ?? "") !== Boolean(not);
    };

    if (verb === "list") {
      git.out(known.map((s) => `${tag(s)}${s.key}${s.value === null || a.has("name-only") ? "" : `=${s.value}`}\n`).join(""));
      return;
    }
    if (verb === "edit") {
      const path = target();
      if (!session.pathExists(path)) store.set("user.name", git.env.USER ?? "", path);
      yield* git.edit(path);
      return;
    }
    if (verb === "get-regexp") {
      const regex = new RegExp(key ?? "");
      const found = known.filter((s) => regex.test(s.key) && matching(value)(s.value));
      git.out(found.map((s) => `${tag(s)}${s.key}${a.has("name-only") || s.value === null ? "" : ` ${typed(s.value, type, s.key)}`}\n`).join(""));
      return found.length > 0 ? 0 : 1;
    }
    if (verb === "remove-section" || verb === "rename-section") {
      const section = key ?? "";
      const at = section.indexOf(".");
      const wanted = at === -1 ? section.toLowerCase() : section.slice(0, at).toLowerCase() + section.slice(at);
      if (!store.editSection(wanted, verb === "remove-section" ? null : value, target())) throw new Fatal(`no such section: ${section}`);
      return;
    }
    const name = checked(key);
    if (!writes) {
      const found = known.filter((s) => s.key === name && matching(value)(s.value));
      if (found.length === 0) {
        if (a.text("default") === undefined) return 1;
        git.out(`${typed(a.text("default")!, type, name)}\n`);
        return;
      }
      const shown = verb === "get-all" ? found : found.slice(-1);
      git.out(shown.map((s) => `${tag(s)}${typed(s.value, type, name)}\n`).join(""));
      return;
    }
    const path = target();
    const there = parseConfig(git.maybeRepo?.files.read(path) ?? new Files(session).read(path) ?? "", "local", path).filter((s) => s.key === name);
    if (verb === "unset" || verb === "unset-all") {
      const gone = there.filter((s) => matching(value)(s.value));
      if (gone.length === 0) return 5;
      if (gone.length > 1 && verb === "unset") {
        git.err(`warning: ${key} has multiple values\n`);
        return 5;
      }
      store.unset(name, path, (v) => matching(value)(v));
      return;
    }
    const text = typed(value, type, name);
    if (verb === "add") store.add(key, text, path);
    else if (verb === "replace-all") {
      if (there.length > 1) store.unset(name, path, (v) => matching(third)(v));
      store.set(key, text, path);
    } else {
      if (there.length > 1) throw new Failed(`warning: ${key} has multiple values\nerror: cannot overwrite multiple values with a single value\n       Use a regexp, --add or --replace-all to change ${key}.\n`, 5);
      store.set(key, text, path);
    }
  },
};

