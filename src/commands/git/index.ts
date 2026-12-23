/** git: finds the command of a line, runs it, and turns what goes wrong into git's messages. */
import type { Command } from "@/types/types";
import type { ProcessIO, Running } from "@/lib/process";
import { page } from "@/lib/screen/pager";
import type { ShellSession } from "@/lib/ShellSession";
import { normalKey } from "@/lib/git/config";
import { Failed, Fatal } from "@/lib/git/errors";
import { Git, Sub } from "./context";
import { manualPage, overview } from "./manual";
import { Args, parseArgs, usageText } from "./options";
import { isGitCommand, similar, subs } from "./subs";

export const VERSION = "2.43.0";

/** The words of an alias: split at spaces, except inside quotes. */
const wordsOf = (text: string): string[] => [...text.matchAll(/(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|\\(.)|[^\s"'\\])+/g)].map((m) => m[0].replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'|\\(.)/g, (_, a, b, c) => (a !== undefined ? a.replace(/\\(.)/g, "$1") : b ?? c)));

/** Show a text the way git does: through the pager when it is the pane that would overflow. */
function* print(git: Git, text: string, paging: boolean): Running<void> {
  if (text === "") return;
  const pager = git.env.GIT_PAGER ?? git.config.get("core.pager") ?? git.env.PAGER ?? "less";
  if (paging && !/^(cat|)$/.test(pager) && (yield* page(text, git.session, git.io))) return;
  git.out(text);
}

function* runSub(sub: Sub, words: string[], git: Git, paging: boolean): Running {
  if (words.length === 1 && words[0] === "-h") {
    git.out(usageText(sub.usage, (sub.options ?? []).filter((r) => r.length !== 2 || r[1])));
    return 129;
  }
  if (words.includes("--help") && !words.slice(0, words.indexOf("--help")).includes("--")) {
    yield* print(git, manualPage(sub, git.coloured), true);
    return 0;
  }
  const loose: string[] = [];
  git.words = words;
  const args = sub.own ? new Args() : parseArgs(words, { usage: sub.usage, options: sub.options ?? [], stop: sub.stop, ...(sub.loose && { unknown: (w) => loose.push(w), inPlace: /^--(all|branches|tags|remotes|glob|not)(=|$)/ }) });
  args.unknown = loose;
  const pages = paging && git.live && (typeof sub.pages === "function" ? sub.pages(args) : sub.pages);
  if (pages) git.hold();
  try {
    const result = sub.run(args, git, words);
    return ((typeof result === "object" ? yield* result : result) as number | undefined) ?? 0;
  } finally {
    if (pages) yield* print(git, git.release(), true);
  }
}

/** Run `git` with some words. Other commands of git use it too: `git pull` merges. */
export function* runGit(words: string[], session: ShellSession, io: ProcessIO, aliases: string[] = []): Running {
  const given: [string, string | null][] = [];
  const where: { gitDir?: string; workTree?: string } = {};
  const { cwd } = session;
  let paging = true;
  const git = () => new Git(session, io, given, where);
  try {
    let i = 0;
    for (; i < words.length && words[i].startsWith("-"); i++) {
      const word = words[i];
      const value = () => {
        if (i + 1 >= words.length) throw new Failed(`${word === "-C" ? "No directory given for '-C' option" : `no value given for '${word}'`}\n${overview().split("\n\n")[0]}\n\n`, 129);
        return words[++i];
      };
      if (word === "-C") {
        const dir = value();
        const at = session.resolvePath(dir);
        if (!session.isDirectory(at)) throw new Fatal(`cannot change to '${dir}': ${session.pathExists(at) ? "Not a directory" : "No such file or directory"}`);
        session.cwd = at;
      } else if (word === "-c") {
        const [key, set] = value().split(/=([^]*)/);
        if (!key.includes(".")) throw new Failed(`error: key does not contain a section: ${key}\nfatal: unable to parse command-line config\n`, 128);
        given.push([normalKey(key), set ?? null]);
      } else if (word === "--version" || word === "-v") {
        git().out(`git version ${VERSION}\n`);
        return 0;
      } else if (word === "--help" || word === "-h") {
        if (words[i + 1] && word === "--help") return yield* runGit(["help", ...words.slice(i + 1)], session, io, aliases);
        yield* print(git(), overview(), false);
        return 0;
      } else if (/^(-p|--paginate)$/.test(word)) paging = true;
      else if (/^(-P|--no-pager)$/.test(word)) paging = false;
      else if (word.startsWith("--git-dir")) where.gitDir = word.includes("=") ? word.slice(10) : value();
      else if (word.startsWith("--work-tree")) where.workTree = word.includes("=") ? word.slice(12) : value();
      else throw new Failed(`unknown option: ${word}\n${overview().split("\n\n")[0]}\n\n`, 129);
    }
    const [name, ...rest] = words.slice(i);
    if (name === undefined) {
      git().out(overview());
      return 1;
    }
    const sub = Object.hasOwn(subs, name) ? subs[name] : undefined;
    if (sub) return yield* runSub(sub, rest, git(), paging);

    const here = git();
    const alias = here.config.get(`alias.${name}`);
    if (alias !== undefined) {
      if (aliases.includes(name)) throw new Fatal(`alias loop detected: expansion of '${aliases[0]}' does not terminate:${aliases.map((a, i) => `\n  ${a}${a === name ? " <==" : i === aliases.length - 1 ? " ==>" : ""}`).join("")}`);
      if (rest.length === 1 && rest[0] === "-h") here.err(`'${name}' is aliased to '${alias}'\n`);
      if (alias.startsWith("!")) {
        const top = here.maybeRepo?.workTree;
        if (top) session.cwd = top;
        return yield* here.shell(alias.slice(1), rest);
      }
      return yield* runGit([...given.flatMap(([k, v]) => ["-c", v === null ? k : `${k}=${v}`]), ...wordsOf(alias), ...rest], session, io, [...aliases, name]);
    }
    if (aliases.length > 0 && !isGitCommand(name)) {
      here.err(`expansion of alias '${aliases[0]}' failed; '${name}' is not a git command\n`);
      return 1;
    }
    if (isGitCommand(name)) {
      here.note(`(git ${name} is not simulated here: \`git help -a\` lists what is)`);
      return 128;
    }
    const near = similar(name, here.config.settings.filter((s) => s.key.startsWith("alias.")).map((s) => s.key.slice(6)));
    here.err(`git: '${name}' is not a git command. See 'git --help'.\n${near.length > 0 ? `\nThe most similar command${near.length > 1 ? "s are" : " is"}\n${near.map((n) => `\t${n}\n`).join("")}` : ""}`);
    return 1;
  } catch (e) {
    if (e instanceof Fatal || e instanceof Failed) {
      git().err(e.text);
      if (e instanceof Fatal && e.aside) git().note(e.aside);
      return e.code;
    }
    throw e;
  } finally {
    session.cwd = cwd;
  }
}

export const git: Command = {
  name: "git",
  description: "Keep the history of your files, and share it",
  ownHelp: true,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    return yield* runGit(args, session, io);
  },
};
