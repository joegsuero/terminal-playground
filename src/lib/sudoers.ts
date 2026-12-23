/** Who may become whom: /etc/sudoers and the files it includes. */
import type { User } from "./access";
import { globRegex } from "./glob";
import type { VirtualFileSystem } from "./vfs";

export interface SudoRule {
  who: string[];
  runas: string[];
  groups: string[];
  noPassword: boolean;
  commands: string[];
}

export interface SudoersProblem {
  path: string;
  line: number;
  column: number;
  text: string;
  /** How many characters the word that should not be there has. */
  length: number;
  reason: string;
}

export interface Sudoers {
  rules: SudoRule[];
  problems: SudoersProblem[];
  /** What the Defaults lines set, as it is written. */
  defaults: string[];
}

interface Token {
  text: string;
  at: number;
}

/** Tags a command may have in front. */
const TAG = /^(NOPASSWD|PASSWD|NOEXEC|EXEC|SETENV|NOSETENV|LOG_INPUT|NOLOG_INPUT|LOG_OUTPUT|NOLOG_OUTPUT|MAIL|NOMAIL|FOLLOW|NOFOLLOW):/;

/** A line that is not what sudo expects. */
class Unexpected extends Error {
  constructor(
    readonly token: Token,
    reason = "syntax error"
  ) {
    super(reason);
  }
}

/** Reads one line: `who host=(runas:group) TAG: command, command : host=...`. */
const rulesIn = (line: string, aliases: Record<string, string[]>): SudoRule[] => {
  let at = 0;
  const next = (pattern: RegExp): Token => {
    at += line.slice(at).match(/^\s*/)![0].length;
    const text = line.slice(at).match(pattern)?.[0] ?? "";
    const token = { text, at };
    at += text.length;
    return token;
  };
  const wrong = () => new Unexpected(next(/^(\S+|$)/));
  const list = (): string[] => {
    const names: string[] = [];
    do {
      const { text } = next(/^!?(%?[\w.+@/*#-]+)/);
      if (!text) throw wrong();
      names.push(...(aliases[text] ?? [text]));
    } while (next(/^,/).text);
    return names;
  };
  const who = list();
  const rules: SudoRule[] = [];
  do {
    list();
    if (!next(/^=/).text) throw wrong();
    let [runas, groups, noPassword] = [["root"], [] as string[], false];
    do {
      if (next(/^\(/).text) {
        [runas, groups] = [[], []];
        if (!/^\s*[:)]/.test(line.slice(at))) runas = list();
        if (next(/^:/).text) groups = list();
        if (!next(/^\)/).text) throw wrong();
      }
      for (let tag = next(TAG).text; tag; tag = next(TAG).text) if (/PASSWD/.test(tag)) noPassword = tag.startsWith("NO");
      const command = next(/^!?(\/(\\.|[^,:\\])*|[A-Z][A-Z0-9_]*\b|sudoedit\b[^,:]*)/).text.trim();
      if (!command) {
        const word = next(/^([\w.-]+|\S+|$)/);
        throw new Unexpected(word, /^[\w.-]/.test(word.text) ? "expected a fully-qualified path name" : undefined);
      }
      rules.push({ who, runas, groups, noPassword, commands: aliases[command] ?? [command] });
    } while (next(/^,/).text);
  } while (next(/^:/).text);
  if (line.slice(at).trim()) throw wrong();
  return rules;
};

export const parseSudoers = (text: string, path = "/etc/sudoers"): Sudoers & { includes: string[] } => {
  const found: Sudoers & { includes: string[] } = { rules: [], problems: [], defaults: [], includes: [] };
  const aliases: Record<string, string[]> = {};
  // A backslash at the end goes on in the next line.
  const lines = text.replace(/\\\n/g, "  ").replace(/\n$/, "").split("\n");
  lines.forEach((line, i) => {
    const include = line.match(/^[@#]include(?:dir)?\s+(\S+)/);
    if (include) return void found.includes.push(include[1]);
    const clean = line.replace(/(^|\s)#(?!\d).*$/, "");
    const settings = clean.match(/^\s*Defaults(?:[@:!>]\S+)?\s+(.+?)\s*$/);
    if (settings) return void found.defaults.push(settings[1]);
    if (!clean.trim()) return;
    try {
      const alias = clean.match(/^(\s*(?:User|Runas|Host|Cmnd|Cmd)_Alias\s+)([^\s=]+)\s*(?:=\s*(.+))?$/);
      if (alias && !/^[A-Z][A-Z0-9_]*$/.test(alias[2])) throw new Unexpected({ text: alias[2], at: alias[1].length });
      if (alias && !alias[3]) throw new Unexpected({ text: "", at: clean.length });
      if (alias) aliases[alias[2]] = alias[3].split(",").map((x) => x.trim());
      else found.rules.push(...rulesIn(clean, aliases));
    } catch (e) {
      if (!(e instanceof Unexpected)) throw e;
      found.problems.push({ path, line: i + 1, column: e.token.at + 1, text: line, length: Math.max(1, e.token.text.length), reason: e.message });
    }
  });
  return found;
};

/** How visudo and sudo show what is wrong with a file. */
export const showProblem = (p: SudoersProblem): string => `${p.path}:${p.line}:${p.column}: ${p.reason}\n${p.text}\n${" ".repeat(p.column - 1)}^${"~".repeat(p.length - 1)}`;

/** The rules of the computer, and what is wrong with them. */
export const readSudoers = (vfs: VirtualFileSystem, path = "/etc/sudoers", seen = new Set<string>()): Sudoers & { files: string[] } => {
  seen.add(path);
  const { includes, ...all } = parseSudoers(vfs.stat(path)?.content ?? "", path);
  const files = [path];
  for (const name of includes) {
    // In a directory, names with a dot or a ~ at the end are left out.
    const inside = vfs.isDir(name) ? vfs.list(name).filter((f) => f.type === "file" && !/\.|~$/.test(f.name)).map((f) => `${name}/${f.name}`).sort() : [name];
    for (const file of inside) {
      if (seen.has(file)) continue;
      const more = readSudoers(vfs, file, seen);
      all.rules.push(...more.rules);
      all.problems.push(...more.problems);
      all.defaults.push(...more.defaults);
      files.push(...more.files);
    }
  }
  return { ...all, files };
};

const names = (list: string[], user: User) => {
  const is = (n: string) => n === "ALL" || n === user.name || n === `#${user.uid}` || (n.startsWith("%") && user.groups.includes(n.slice(1)));
  return list.some((n) => !n.startsWith("!") && is(n)) && !list.some((n) => n.startsWith("!") && is(n.slice(1)));
};

const fitsCommand = (wanted: string, path: string, args: string[]): boolean => {
  if (wanted === "ALL") return true;
  const [program, ...given] = wanted.split(/\s+/);
  const like = (pattern: string, text: string) => globRegex(pattern).test(text);
  const where = program.endsWith("/") ? path.startsWith(program) && !path.slice(program.length).includes("/") : like(program.replace(/^\/(s?bin)\//, "/usr/$1/"), path);
  return where && (given.length === 0 || (given[0] === '""' ? args.length === 0 : like(given.join(" "), args.join(" "))));
};

export const rulesFor = (rules: SudoRule[], user: User): SudoRule[] => rules.filter((r) => names(r.who, user));

export interface Permission {
  allowed: boolean;
  /** Whether they have to type their password, to do it or to be told no. */
  password: boolean;
}

/** What the rules say of a user running something as someone else: the last one that says anything counts. */
export const permission = (rules: SudoRule[], user: User, target: User, path: string, args: string[]): Permission => {
  if (user.uid === 0) return { allowed: true, password: false };
  for (const rule of [...rulesFor(rules, user)].reverse()) {
    if (!names(rule.runas, target)) continue;
    const said = [...rule.commands].reverse().find((c) => fitsCommand(c.replace(/^!/, ""), path, args));
    if (said) return { allowed: !said.startsWith("!"), password: !rule.noPassword };
  }
  return { allowed: false, password: true };
};
