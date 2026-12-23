/** What Tab offers: commands, options, files, variables, and what each command takes. */
import { completeGit } from "@/commands/git/complete";
import { pageNames } from "@/commands/git/pages";
import { manual } from "@/commands/linux/manual";
import { listGroups, listUsers } from "./access";
import type { CompletionResult } from "./repl";
import type { ShellSession } from "./ShellSession";
import type { FileSystemItem } from "./vfs";

/** The words before the one under the cursor, and that word. */
export interface Line {
  words: string[];
  word: string;
}

/** Options for the word, "files" or "dirs" for paths, or null to offer files too. */
export type Completer = (line: Line, sh: ShellSession) => string[] | "files" | "dirs";

const SPECIAL = /[\s'"\\$`&|;<>()*?[\]#~!{}]/g;
const escapeName = (name: string) => name.replace(SPECIAL, "\\$&");
const plain = (word: string) => word.replace(/\\(.)/g, "$1");

/** Every option a help text names: "-n N, --lines=N" -> -n, --lines=. */
export const optionsIn = (text: string): string[] => [...new Set([...text.matchAll(/(?<![\w-])(--?[A-Za-z][\w-]*)(=)?/g)].map((m) => m[1] + (m[2] && m[1].startsWith("--") ? "=" : "")))];

/** Commands whose first word is another command. */
const RUNNERS = new Set(["sudo", "man", "which", "type", "command", "help", "xargs", "env", "nohup", "time", "watch", "whatis", "exec", "nice", "timeout"]);

const userNames = (sh: ShellSession) => listUsers(sh.vfs).map((u) => u.name);
const groupNames = (sh: ShellSession) => listGroups(sh.vfs).map((g) => g.name);

const COMMANDS: Record<string, Completer> = {
  cd: () => "dirs",
  rmdir: () => "dirs",
  pushd: () => "dirs",
  kill: ({ word }, sh) => (word.startsWith("-") ? ["-9", "-HUP", "-INT", "-KILL", "-TERM", "-l"] : word.startsWith("%") ? sh.jobs.all().map((j) => `%${j.id}`) : sh.machine.list().map((p) => String(p.pid))),
  fg: (_, sh) => sh.jobs.all().map((j) => `%${j.id}`),
  bg: (_, sh) => sh.jobs.all().map((j) => `%${j.id}`),
  ...Object.fromEntries(["su", "id", "groups", "userdel", "usermod", "passwd", "chage", "last", "w"].map((name): [string, Completer] => [name, (_, sh) => userNames(sh)])),
  ...Object.fromEntries(["groupdel", "delgroup"].map((name): [string, Completer] => [name, (_, sh) => groupNames(sh)])),
  ...Object.fromEntries(["adduser", "deluser"].map((name): [string, Completer] => [name, ({ words }, sh) => (words.filter((w) => !w.startsWith("-")).length > 1 ? groupNames(sh) : userNames(sh))])),
  gpasswd: ({ words }, sh) => (/^-[ad]$/.test(words[words.length - 1]) ? userNames(sh) : groupNames(sh)),
  "run-parts": () => "dirs",
  chown: ({ words, word }, sh) => {
    if (words.length > 1) return "files";
    const [user, group] = word.split(":");
    return group === undefined ? userNames(sh) : listGroups(sh.vfs).map((g) => `${user}:${g.name}`);
  },
  chgrp: ({ words }, sh) => (words.length > 1 ? "files" : groupNames(sh)),
  git: completeGit,
  export: (_, sh) => variables(sh),
  unset: (_, sh) => variables(sh),
  unalias: (_, sh) => Object.keys(sh.aliases),
};

const variables = (sh: ShellSession) => [...new Set([...Object.keys(sh.envVars), ...Object.keys(sh.shellVars)])];

/** Split what comes before the cursor: only the command being typed matters. */
export const parseLine = (before: string): Line & { quote: string } => {
  // A single pass, to know which separators are inside quotes.
  let words: string[] = [];
  let word = "";
  let quote = "";
  let raw = "";
  const push = () => {
    if (raw) words.push(plain(word));
    word = raw = "";
  };
  for (let i = 0; i < before.length; i++) {
    const c = before[i];
    raw += c;
    if (quote) {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === "\\") {
      word += c + (before[++i] ?? "");
      raw += before[i] ?? "";
    } else if (/\s/.test(c)) {
      raw = raw.slice(0, -1);
      push();
    } else if ("|&;(".includes(c) || (c === "`" && raw === "`")) {
      words = [];
      word = raw = "";
    } else if (c === "<" || c === ">") {
      // What follows is a file, whatever the command.
      raw = raw.slice(0, -1);
      push();
      word = raw = "";
      words.push(c);
    } else word += c;
  }
  // The word as typed, from its opening quote on if one is open.
  return { words, word: quote ? raw.slice(raw.lastIndexOf(quote) + 1) : raw, quote };
};

/** Files and directories that start like the word. */
export const completePath = (sh: ShellSession, word: string, quote = "", onlyDirs = false): string[] => {
  const typed = quote ? word : plain(word);
  const slash = typed.lastIndexOf("/");
  const dir = typed.slice(0, slash + 1);
  const base = typed.slice(slash + 1);
  const kept = word.slice(0, word.lastIndexOf("/") + 1);
  if (typed === "~") return ["~/"];
  const isDirectory = (it: FileSystemItem) => it.type === "directory" || (it.type === "link" && sh.isDirectory(dir + it.name));
  return sh
    .getDirectory(sh.resolvePath(dir || "."))
    .filter((it) => it.name.startsWith(base) && (base.startsWith(".") || !it.name.startsWith(".")) && (!onlyDirs || isDirectory(it)))
    .map((it) => kept + (quote ? it.name : escapeName(it.name)) + (isDirectory(it) ? "/" : ""))
    .sort();
};

export const completeLine = (sh: ShellSession, before: string, extra: Record<string, Completer> = {}): CompletionResult => {
  const { words, word, quote } = parseLine(before);
  const offer = (options: string[]) => ({ word, options: [...new Set(options)].filter((o) => o.startsWith(word)).sort() });
  const paths = (dirs = false): CompletionResult => ({ word, options: completePath(sh, word, quote, dirs), suffix: quote ? `${quote} ` : " " });

  const variable = word.match(/^(.*\$\{?)(\w*)$/);
  if (variable && quote !== "'") {
    const [, start, name] = variable;
    return { word, options: variables(sh).filter((v) => v.startsWith(name)).sort().map((v) => start + v), suffix: start.endsWith("{") ? "}" : " " };
  }
  // NAME=value before a command is not the command.
  while (/^\w+=/.test(words[0] ?? "")) words.shift();
  if (words[words.length - 1] === "<" || words[words.length - 1] === ">") return paths();
  const [runner] = words;
  while (RUNNERS.has(words[0]) && words.slice(1).every((w) => w.startsWith("-")) && !word.startsWith("-")) words.length = 0;
  while (RUNNERS.has(words[0]) && words.length > 1 && !words[1].startsWith("-")) words.shift();

  const [name, ...args] = words;
  if (runner === "man" && word.startsWith("git-")) return offer(pageNames());
  if (name === undefined) return word.includes("/") || quote ? paths() : offer(sh.commandNames);
  const command = { words: args, word };
  const own = Object.hasOwn(extra, name) ? extra[name] : Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  const found = own?.(command, sh);
  // A command that says what it takes may still have options.
  if (Array.isArray(found) && !(word.startsWith("-") && offer(found).options.length === 0)) return offer(found);
  if (word.startsWith("-") && !args.includes("--")) {
    const known = manual[name]?.options?.flatMap(([flags]) => optionsIn(flags)) ?? [];
    return offer([...known, "--help"]);
  }
  return paths(found === "dirs");
};
