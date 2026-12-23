/** The help of git: the list of commands, and a page for each. */
import { STYLE } from "@/lib/screen/frame";
import type { Sub } from "./context";

const USAGE = `usage: git [-v | --version] [-h | --help] [-C <path>] [-c <name>=<value>]
           [-p | --paginate | -P | --no-pager] [--git-dir=<path>]
           [--work-tree=<path>] <command> [<args>]
`;

const GROUPS: [title: string, names: [string, string][]][] = [
  ["start a working area (see also: git help tutorial)", [["clone", "Clone a repository into a new directory"], ["init", "Create an empty Git repository or reinitialize an existing one"]]],
  ["work on the current change (see also: git help everyday)", [["add", "Add file contents to the index"], ["mv", "Move or rename a file, a directory, or a symlink"], ["restore", "Restore working tree files"], ["rm", "Remove files from the working tree and from the index"]]],
  ["examine the history and state (see also: git help revisions)", [["bisect", "Use binary search to find the commit that introduced a bug"], ["diff", "Show changes between commits, commit and working tree, etc"], ["grep", "Print lines matching a pattern"], ["log", "Show commit logs"], ["show", "Show various types of objects"], ["status", "Show the working tree status"]]],
  ["grow, mark and tweak your common history", [["branch", "List, create, or delete branches"], ["commit", "Record changes to the repository"], ["merge", "Join two or more development histories together"], ["rebase", "Reapply commits on top of another base tip"], ["reset", "Reset current HEAD to the specified state"], ["switch", "Switch branches"], ["tag", "Create, list, delete or verify a tag object signed with GPG"]]],
  ["collaborate (see also: git help workflows)", [["fetch", "Download objects and refs from another repository"], ["pull", "Fetch from and integrate with another repository or a local branch"], ["push", "Update remote refs along with associated objects"]]],
];

export const overview = (): string =>
  `${USAGE}\nThese are common Git commands used in various situations:\n\n${GROUPS.map(([title, names]) => `${title}\n${names.map(([n, about]) => `   ${n.padEnd(9)} ${about}\n`).join("")}`).join("\n")}\n'git help -a' and 'git help -g' list available subcommands and some\nconcept guides. See 'git help <command>' or 'git help <concept>'\nto read about a specific subcommand or concept.\nSee 'git help git' for an overview of the system.\n`;

/** Pages that are not about a command. */
export const guides: Record<string, { about: string; text: string }> = {
  tutorial: {
    about: "A tutorial introduction to Git",
    text: "A first repository, step by step:\n\n  git config --global user.name 'Your Name'\n  git config --global user.email you@example.com\n  mkdir project && cd project\n  git init                      start the history of this directory\n  echo hello > notes.md\n  git add notes.md              choose what the next commit has\n  git commit -m 'Add notes'     write it in the history\n  git log                       read the history\n\nThen work in a branch, and bring it back:\n\n  git switch -c idea            a branch of your own\n  git commit -am 'Try it'\n  git switch main\n  git merge idea\n",
  },
  everyday: {
    about: "A useful minimum set of commands for Everyday Git",
    text: "Alone:\n\n  git init, git switch, git add, git diff, git status, git commit,\n  git restore, git merge, git rebase, git tag\n\nWith others, besides those:\n\n  git clone      copy a repository, once\n  git pull       keep up to date\n  git push       share what you did\n",
  },
  revisions: {
    about: "Specifying revisions and ranges for Git",
    text: "Ways to name a commit:\n\n  1a2b3c4            the start of its id\n  main, v1.0         a branch, a tag\n  HEAD, @            where you are\n  HEAD~2             two before, always by the first parent\n  HEAD^2             the second parent of a merge\n  main@{1}           what main was before it last moved\n  main@{yesterday}   what it was then\n  @{u}               the branch yours follows\n  :/fix              the last commit whose message has 'fix'\n  main:notes.md      a file, as it is in main\n\nAnd several:\n\n  main..topic        what topic has and main does not\n  main...topic       what only one of them has\n  ^main topic        the same as main..topic\n",
  },
  workflows: {
    about: "An overview of recommended workflows with Git",
    text: "One that works for most teams:\n\n  git switch main && git pull       start from what the others have\n  git switch -c topic               a branch for each piece of work\n  git commit                        small commits that say why\n  git push -u origin topic          show it\n\nWhen it is accepted, it is merged in main, and you delete the branch:\n\n  git switch main && git pull\n  git branch -d topic\n",
  },
  git: {
    about: "the stupid content tracker",
    text: "Git keeps the history of a directory: every commit is all of its files at one\nmoment, with who made it, when and why.\n\nThree places to have in mind:\n\n  working tree       the files you edit\n  index              what the next commit will have (git add)\n  repository         the commits, in .git (git commit)\n\n'git help' lists the common commands, 'git help -a' all of them, and\n'git help NAME' explains one.\n",
  },
};

/** One command, as `git help NAME` and `man git-NAME` show it. */
export const manualPage = (sub: Sub, styled: boolean): string => {
  const title = (text: string) => (styled ? `${STYLE.bold}${text}${STYLE.reset}` : text);
  const head = `GIT-${sub.name.toUpperCase()}(1)`;
  const wrap = (text: string) => text.split(" ").reduce<string[]>((rows, w) => (rows.length > 0 && rows[rows.length - 1].length + w.length < 70 ? [...rows.slice(0, -1), `${rows[rows.length - 1]} ${w}`] : [...rows, w]), []);
  const rows = (sub.options ?? []).filter((r) => r.length !== 2 || r[1] !== "");
  return [
    `${head}${"Git Manual".padStart(40 + 5 - head.length + 0)}${head.padStart(35)}`,
    "",
    title("NAME"),
    `       git-${sub.name} - ${sub.about}`,
    "",
    title("SYNOPSIS"),
    ...sub.usage.flatMap((u) => u.split("\n")).map((u) => `       ${u.replace(/^\s+/, "         ")}`),
    ...(sub.details ? ["", title("DESCRIPTION"), ...wrap(sub.details).map((l) => `       ${l}`)] : []),
    ...(rows.length > 0 ? ["", title("OPTIONS"), ...rows.flatMap((r) => (r.length === 0 ? [] : r.length === 1 ? [`     ${title(r[0])}`] : [`       ${r[0]}`, `           ${r[1]}`]))] : []),
    ...(sub.examples ? ["", title("EXAMPLES"), ...sub.examples.flatMap(([c, m]) => [`       ${c}`, `           ${m}`])] : []),
    "",
  ].join("\n");
};
