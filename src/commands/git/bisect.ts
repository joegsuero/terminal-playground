/** git bisect: find the commit that broke something by halves. */
import { compareFiles } from "@/lib/git/changes";
import { formatDate } from "@/lib/git/dates";
import { Failed } from "@/lib/git/errors";
import { countChanges, stat, summary } from "@/lib/git/patch";
import { inRepo, Pathspec } from "@/lib/git/paths";
import { subjectOf } from "@/lib/git/pretty";
import type { Repo } from "@/lib/git/repo";
import { tryCommit } from "@/lib/git/revision";
import { walk, walkFrom } from "@/lib/git/walk";
import type { Running } from "@/lib/process";
import { plain } from "./commit";
import type { Git, Sub } from "./context";
import { runGit } from "./index";
import { usageText } from "./options";

const FILES = ["BISECT_START", "BISECT_LOG", "BISECT_TERMS", "BISECT_NAMES", "BISECT_EXPECTED_REV"];

const termsOf = (repo: Repo): { bad: string; good: string } => {
  const [bad = "bad", good = "good"] = (repo.state("BISECT_TERMS") ?? "").split("\n").filter(Boolean);
  return { bad, good };
};
const marks = (repo: Repo, name: string) => repo.refs.list("refs/bisect/").filter(([ref]) => ref === `refs/bisect/${name}` || ref.startsWith(`refs/bisect/${name}-`)).map(([, oid]) => oid);

/** How many more steps there are, about. */
const stepsFor = (all: number): number => {
  if (all < 3) return 0;
  const n = Math.floor(Math.log2(all));
  const e = 2 ** n;
  return e < 3 * (all - e) ? n : n - 1;
};

/** Quote a word as git shows the command it runs. */
const quoted = (word: string) => `'${word.replace(/'/g, "'\\''").replace(/!/g, "'\\!'")}'`;

const news = (git: Git, oid: string, term: string): string => {
  const { repo } = git;
  const c = repo.objects.commit(oid);
  const changes = compareFiles(repo.filesOf(c.parents[0] ?? null), repo.filesOf(oid));
  const message = c.message.trimEnd().split("\n").map((l) => `    ${l}`).join("\n");
  return `${oid} is the first ${term} commit\ncommit ${oid}\nAuthor: ${c.author.name} <${c.author.email}>\nDate:   ${formatDate(c.author)}\n\n${message}\n\n${stat(countChanges(repo, changes, { paint: plain }), { paint: git.paint, width: git.columns })}${summary(changes)}`;
};

/** The same number for the same count, as git's own, so that a skip goes to the same place. */
const pseudoRandom = (count: number) => Math.floor(((Math.imul(count, 1103515245) + 12345) >>> 0) / 65536) % 32768;

/** The commit that cuts the list (oldest first) in halves, away from those that were skipped. */
const middle = (repo: Repo, list: string[], skipped: Set<string>, worst: string): { choice: string | null; weight: number; tried: string[] } => {
  const inside = new Set(list);
  const all = list.length;
  const weights = list.map((oid) => ({ oid, weight: [...walkFrom(repo, [oid])].filter((o) => inside.has(o)).length }));
  const closeness = ({ weight }: { weight: number }) => Math.min(weight, all - weight);
  if (skipped.size === 0) {
    const parents = (oid: string) => repo.objects.commit(oid).parents.filter((p) => inside.has(p)).length;
    const half = weights.filter((w) => parents(w.oid) > 0 && Math.abs(2 * w.weight - all) <= 1);
    const best = half.find((w) => parents(w.oid) > 1) ?? half[0] ?? weights.reduce((a, b) => (closeness(b) > closeness(a) ? b : a));
    return { choice: best.oid, weight: best.weight, tried: [] };
  }
  const sorted = [...weights].sort((a, b) => closeness(b) - closeness(a) || (a.oid < b.oid ? -1 : 1));
  const { weight } = sorted[0];
  if (!skipped.has(sorted[0].oid)) return { choice: sorted[0].oid, weight, tried: [] };
  const tried = sorted.filter((w) => skipped.has(w.oid)).map((w) => w.oid);
  const free = sorted.filter((w) => !skipped.has(w.oid)).map((w) => w.oid);
  if (free.length === 0) return { choice: null, weight, tried };
  const n = pseudoRandom(free.length);
  const at = Math.floor((Math.floor((free.length * n) / 32768) * Math.floor(Math.sqrt(n))) / Math.floor(Math.sqrt(32768)));
  return { choice: free[at] !== worst ? free[at] : free[at - 1] ?? free[0], weight, tried };
};

/** Go to the commit in the middle, or tell which one it was. True when it is found. */
function* next(git: Git): Running<{ found: boolean; code: number }> {
  const { repo } = git;
  const { bad, good } = termsOf(repo);
  const [worst] = marks(repo, bad);
  const goods = marks(repo, good);
  if (!worst || goods.length === 0) {
    const text = !worst && goods.length === 0 ? "waiting for both good and bad commits" : worst ? "waiting for good commit(s), bad commit known" : `waiting for bad commit, ${goods.length} good commit${goods.length === 1 ? "" : "s"} known`;
    git.out(`status: ${text}\n`);
    repo.files.append(`${repo.gitDir}/BISECT_LOG`, `# status: ${text}\n`);
    return { found: false, code: 0 };
  }
  const names = (repo.state("BISECT_NAMES") ?? "").split("\n").filter(Boolean);
  const skipped = new Set(marks(repo, "skip"));
  const list = walk(repo, { include: [worst], exclude: goods, spec: names.length > 0 ? new Pathspec(repo, names, "") : undefined }).map((w) => w.commit.oid).reverse();
  const all = list.length;
  const { choice, weight, tried } = middle(repo, list, skipped, worst);
  if (choice === null || (choice === worst && tried.length > 0)) {
    const doubtful = [...tried, ...(tried.includes(worst) ? [] : [worst])];
    git.out(`There are only 'skip'ped commits left to test.\nThe first ${bad} commit could be any of:\n${doubtful.map((o) => `${o}\n`).join("")}We cannot bisect more!\n`);
    repo.files.append(`${repo.gitDir}/BISECT_LOG`, `# only skipped commits left to test\n${[...list].reverse().map((o) => `# possible first ${bad} commit: [${o}] ${subjectOf(repo.objects.commit(o).message)}\n`).join("")}`);
    return { found: false, code: 2 };
  }
  if (choice === worst) {
    git.out(news(git, worst, bad));
    repo.files.append(`${repo.gitDir}/BISECT_LOG`, `# first ${bad} commit: [${worst}] ${subjectOf(repo.objects.commit(worst).message)}\n`);
    return { found: true, code: 0 };
  }
  const left = all - weight - 1;
  const steps = stepsFor(all);
  git.out(`Bisecting: ${left} revision${left === 1 ? "" : "s"} left to test after this (roughly ${steps} step${steps === 1 ? "" : "s"})\n`);
  const code = yield* runGit(["checkout", "-q", "--detach", choice], git.session, git.io);
  if (code !== 0) return { found: false, code };
  repo.setState("BISECT_EXPECTED_REV", `${choice}\n`);
  git.out(`[${choice}] ${subjectOf(repo.objects.commit(choice).message)}\n`);
  return { found: false, code: 0 };
}

const mark = (git: Git, term: string, oid: string, log = true): void => {
  const { repo } = git;
  const { bad } = termsOf(repo);
  repo.refs.update(term === bad ? `refs/bisect/${bad}` : `refs/bisect/${term}-${oid}`, oid);
  if (log) repo.files.append(`${repo.gitDir}/BISECT_LOG`, `# ${term}: [${oid}] ${subjectOf(repo.objects.commit(oid).message)}\ngit bisect ${term} ${oid}\n`);
};

const started = (repo: Repo) => {
  if (repo.state("BISECT_START") === null) throw new Failed('You need to start by "git bisect start"\n\n');
};

export const bisect: Sub = {
  name: "bisect",
  about: "Use binary search to find the commit that introduced a bug",
  usage: ["git bisect start [--term-{new,bad}=<term> --term-{old,good}=<term>]    [--no-checkout] [--first-parent] [<bad> [<good>...]] [--]    [<pathspec>...]", "git bisect (good|bad) [<rev>...]", "git bisect terms [--term-good | --term-bad]", "git bisect skip [(<rev>|<range>)...]", "git bisect next", "git bisect reset [<commit>]", "git bisect visualize", "git bisect replay <logfile>", "git bisect log", "git bisect run <cmd> [<arg>...]"],
  details: "Tell it a commit that fails and an older one that works. It takes you to the one in the middle; test it, say good or bad, and again, until one is left. With run, a command does the testing: status 0 is good, 125 is skip, anything else is bad.",
  examples: [["git bisect start HEAD v1.0", "HEAD fails, v1.0 worked"], ["git bisect good", "this one works: go on"], ["git bisect run ./test.sh", "let a script answer"], ["git bisect reset", "back to where you were"]],
  own: true,
  *run(_, git, words): Running<number | void> {
    const { repo } = git;
    const [verb, ...rest] = words;
    const revision = (word: string): string => {
      const oid = tryCommit(repo, word);
      if (!oid) throw new Failed(`error: Bad rev input: ${word}\n`);
      return oid;
    };
    switch (verb) {
      case "start": {
        if (!repo.head) throw new Failed("fatal: bad HEAD - I need a HEAD\n", 128);
        let bad = "bad";
        let good = "good";
        const revs: string[] = [];
        let paths: string[] = [];
        for (let i = 0; i < rest.length; i++) {
          const term = rest[i].match(/^--term-(new|bad|old|good)(?:=(.*))?$/);
          if (term) {
            const value = term[2] ?? rest[++i];
            if (/new|bad/.test(term[1])) bad = value;
            else good = value;
          } else if (rest[i] === "--") {
            paths = rest.slice(i + 1);
            break;
          } else if (tryCommit(repo, rest[i])) revs.push(tryCommit(repo, rest[i])!);
          else if (repo.files.exists(git.session.resolvePath(rest[i]))) {
            paths = rest.slice(i);
            break;
          } else throw new Failed(`fatal: '${rest[i]}' does not appear to be a valid revision\n`, 128);
        }
        const start = repo.state("BISECT_START")?.trim() ?? repo.branch ?? repo.head;
        forget(repo);
        repo.setState("BISECT_START", `${start}\n`);
        const named = rest.filter((w) => w.startsWith("--term-"));
        if (named.length > 0) repo.setState("BISECT_TERMS", `${bad}\n${good}\n`);
        repo.setState("BISECT_NAMES", paths.map((p) => `${inRepo(repo, p)}\n`).join(""));
        repo.setState("BISECT_LOG", revs.length > 0 ? "" : `git bisect start${rest.map((w) => ` ${quoted(w)}`).join("")}\n`);
        if (revs.length > 0) {
          revs.forEach((oid, i) => {
            const term = i === 0 ? bad : good;
            mark(git, term, oid, false);
            repo.files.append(`${repo.gitDir}/BISECT_LOG`, `# ${term}: [${oid}] ${subjectOf(repo.objects.commit(oid).message)}\n`);
          });
          repo.files.append(`${repo.gitDir}/BISECT_LOG`, `git bisect start ${revs.map((r) => `'${r}'`).join(" ")}\n`);
        }
        return (yield* next(git)).code;
      }
      case "reset": {
        const start = repo.state("BISECT_START")?.trim();
        if (!start) {
          if (rest[0] === undefined) git.out("We are not bisecting.\n");
          else return yield* runGit(["checkout", rest[0]], git.session, git.io);
          return;
        }
        if (rest[0] !== undefined && !tryCommit(repo, rest[0])) throw new Failed(`error: '${rest[0]}' is not a valid commit\n`);
        // The files that say a bisect is on would stop the checkout.
        const kept = FILES.map((f) => [f, repo.state(f)] as const);
        repo.clearState(...FILES);
        const code = yield* runGit(["checkout", rest[0] ?? start], git.session, git.io);
        if (code !== 0) {
          for (const [f, text] of kept) if (text !== null) repo.setState(f, text);
          git.err(`error: could not check out original HEAD '${start}'. Try 'git bisect reset <commit>'.\n`);
          return 1;
        }
        forget(repo);
        return;
      }
      case "log":
        if (repo.state("BISECT_LOG") === null) throw new Failed("error: We are not bisecting.\n");
        git.out(repo.state("BISECT_LOG")!);
        return;
      case "terms": {
        if (repo.state("BISECT_START") === null) throw new Failed("error: no terms defined\n");
        const { bad, good } = termsOf(repo);
        git.out(`Your current terms are ${good} for the old state\nand ${bad} for the new state.\n`);
        return;
      }
      case "next":
        started(repo);
        return (yield* next(git)).code;
      case "visualize":
      case "view":
        started(repo);
        return yield* runGit(["log", ...(rest.length > 0 ? rest : ["--oneline"]), ...marks(repo, termsOf(repo).bad), "--not", ...marks(repo, termsOf(repo).good)], git.session, git.io);
      case "run":
        return yield* runAll(git, rest);
      case "replay": {
        const read = git.session.readForRedirect(rest[0] ?? "");
        if ("error" in read) throw new Failed(`error: cannot read file '${rest[0]}' for replaying\n`);
        for (const line of read.content.split("\n").filter((l) => l.startsWith("git bisect "))) {
          const code = yield* runGit(line.replace(/'/g, "").split(" ").slice(1), git.session, git.io);
          if (code !== 0) return code;
        }
        return;
      }
      case undefined:
        throw new Failed("fatal: need a command\n", 128);
    }
    started(repo);
    // The first answer decides the words: good and bad, or old and new.
    if (repo.state("BISECT_TERMS") === null && verb !== "skip") repo.setState("BISECT_TERMS", /^(new|old)$/.test(verb) ? "new\nold\n" : "bad\ngood\n");
    const { bad, good } = termsOf(repo);
    const term = verb;
    if (term !== bad && term !== good && term !== "skip") throw new Failed(`error: Invalid command: you're currently in a ${bad}/${good} bisect\nfatal: unknown command: '${verb}'\n\n${usageText(bisect.usage, [])}`, 129);
    if (term === bad && rest.length > 1) throw new Failed(`error: 'git bisect ${bad}' can take only one argument.\n`);
    for (const oid of (rest.length > 0 ? rest : ["HEAD"]).map(revision)) mark(git, term, oid);
    return (yield* next(git)).code;
  },
};

const forget = (repo: Repo): void => {
  for (const [ref] of repo.refs.list("refs/bisect/")) repo.refs.delete(ref);
  repo.files.remove(`${repo.gitDir}/refs/bisect`);
  repo.clearState(...FILES);
};

/** Let a command say good or bad until the commit is found. */
function* runAll(git: Git, command: string[]): Running<number> {
  const { repo } = git;
  if (command.length === 0) throw new Failed("error: 'git bisect run' failed: no command provided.\n");
  started(repo);
  const { bad, good } = termsOf(repo);
  if (marks(repo, bad).length === 0 || marks(repo, good).length === 0) throw new Failed(`error: bisect run failed: need both a ${good} and a ${bad} commit\n`);
  for (;;) {
    git.out(`running ${command.map(quoted).join(" ")}\n`);
    const code = yield* git.command(command);
    if (code < 0 || code >= 128) {
      git.err(`error: bisect run failed: exit code ${code} from ${command.map(quoted).join(" ")} is < 0 or >= 128\n`);
      return code;
    }
    mark(git, code === 0 ? good : code === 125 ? "skip" : bad, repo.head!);
    const step = yield* next(git);
    if (step.found) {
      git.out("bisect found first bad commit\n");
      return 0;
    }
    if (step.code !== 0) return step.code;
  }
}
