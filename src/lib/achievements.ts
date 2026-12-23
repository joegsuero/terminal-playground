/**
 * Achievement catalogue and the pure logic that decides what a command line
 * counted towards. Framework-agnostic on purpose: no React, no storage. The
 * store owns the state, this module only answers two questions --
 * "what did this command line do?" and "what does that unlock?".
 */
import { parseCommandLine } from "./shell";

export interface Achievement {
  id: string;
  title: string;
  description: string;
  icon: string;
}

export const ACHIEVEMENTS: Achievement[] = [
  {
    id: "first-command",
    title: "First Steps",
    description: "Run your first command",
    icon: "🎯",
  },
  {
    id: "file-master",
    title: "File Master",
    description: "Create, edit and delete 10 files",
    icon: "📁",
  },
  {
    id: "directory-explorer",
    title: "Explorer",
    description: "Navigate 5 different directories",
    icon: "🗺️",
  },
  {
    id: "grep-wizard",
    title: "Grep Wizard",
    description: "Use grep successfully 5 times",
    icon: "🔍",
  },
  {
    id: "pipe-master",
    title: "Pipe Master",
    description: "Use pipes (|) in a command",
    icon: "🔗",
  },
  {
    id: "docker-captain",
    title: "Docker Captain",
    description: "Manage Docker containers",
    icon: "🐳",
  },
  {
    id: "git-keeper",
    title: "On the Record",
    description: "Save a commit with git",
    icon: "🌱",
  },
  {
    id: "first-deployment",
    title: "All Hands on Deck",
    description: "Deploy something with kubectl",
    icon: "⚓",
  },
  {
    id: "first-query",
    title: "Good Question",
    description: "Ask a database something with SQL",
    icon: "🗄️",
  },
  {
    id: "vim-user",
    title: "Vim User",
    description: "Open a file with vim",
    icon: "📝",
  },
  {
    id: "help-seeker",
    title: "Help Seeker",
    description: "Use the help or man command",
    icon: "❓",
  },
  {
    id: "clear-freak",
    title: "Clean Sweep",
    description: "Clear the terminal 10 times",
    icon: "🧹",
  },
  {
    id: "linux-zen",
    title: "Linux Zen",
    description: "Complete every Linux lesson",
    icon: "🧘",
  },
  {
    id: "docker-done",
    title: "Shipwright",
    description: "Complete every Docker lesson",
    icon: "🚢",
  },
  {
    id: "git-done",
    title: "Historian",
    description: "Complete every Git lesson",
    icon: "📜",
  },
  {
    id: "kubernetes-done",
    title: "Helmsman",
    description: "Complete every Kubernetes lesson",
    icon: "🧭",
  },
  {
    id: "sql-done",
    title: "Data Keeper",
    description: "Complete every SQL lesson",
    icon: "🏛️",
  },
];

export const ACHIEVEMENTS_BY_ID: Record<string, Achievement> = Object.fromEntries(
  ACHIEVEMENTS.map((a) => [a.id, a])
);

export interface Stats {
  commandsExecuted: number;
  filesCreated: number;
  filesDeleted: number;
  directoriesNavigated: number;
  grepUsed: number;
  pipesUsed: number;
  clearUsed: number;
  vimUsed: number;
  helpUsed: number;
  dockerUsed: number;
  commitsMade: number;
  deploymentsMade: number;
  queriesRun: number;
}

export const emptyStats = (): Stats => ({
  commandsExecuted: 0,
  filesCreated: 0,
  filesDeleted: 0,
  directoriesNavigated: 0,
  grepUsed: 0,
  pipesUsed: 0,
  clearUsed: 0,
  vimUsed: 0,
  helpUsed: 0,
  dockerUsed: 0,
  commitsMade: 0,
  deploymentsMade: 0,
  queriesRun: 0,
});

const KUBECTL = new Set(["kubectl", "k"]);
const GREP = new Set(["grep", "egrep", "fgrep"]);
const EDITORS = new Set(["vim", "vi", "nano"]);
const HELP = new Set(["help", "man"]);
/** Commands that create the files named in their arguments. */
const CREATORS = new Set(["touch", "mkdir"]);

const isFlag = (arg: string) => arg.startsWith("-");

/**
 * What a single command line counted towards. Parsed with the real shell
 * parser rather than a regex, so quoted text is not mistaken for syntax:
 * `echo "a | b"` is not a pipe, and `echo "> f"` does not create a file.
 *
 * @param success false when the line ended in an error; the counters that
 * describe a skill ("use grep successfully") only move on success.
 * @param language what it was typed in, when that is not the shell: `>` compares
 * in SQL, and creates no file.
 */
export const commandStatDeltas = (
  line: string,
  success = true,
  language?: "sql"
): Partial<Stats> => {
  const trimmed = line.trim();
  if (language === "sql") {
    if (/^(\\[?h]|help$)/.test(trimmed)) return { commandsExecuted: 1, helpUsed: 1 };
    return !trimmed ? {} : success && /^[a-z(]/i.test(trimmed) ? { commandsExecuted: 1, queriesRun: 1 } : { commandsExecuted: 1 };
  }
  if (!trimmed || trimmed.startsWith("#")) return {};

  const { pipelines, error } = parseCommandLine(trimmed);
  if (error) return { commandsExecuted: 1 };

  const deltas: Partial<Stats> = { commandsExecuted: 1 };
  const bump = (key: keyof Stats, by = 1) => {
    deltas[key] = (deltas[key] ?? 0) + by;
  };

  for (const pipeline of pipelines) {
    if (pipeline.stages.length > 1) bump("pipesUsed");

    // Every `> file` / `>> file` in the line creates or rewrites a file.
    const writes = pipeline.redirects.filter(
      (r) => r.type === "out" || r.type === "append"
    ).length;
    if (writes && success) bump("filesCreated", writes);

    for (const stage of pipeline.stages) {
      const words = stage.words.map((w) => w.value);
      const name = words[0];
      if (!name) continue;
      const args = words.slice(1).filter((a) => !isFlag(a));

      if (name === "cd") bump("directoriesNavigated");
      if (name === "clear") bump("clearUsed");
      if (EDITORS.has(name)) bump("vimUsed");
      if (HELP.has(name)) bump("helpUsed");
      if (name === "docker") bump("dockerUsed");
      if (name === "git" && args[0] === "commit" && success) bump("commitsMade");
      if (KUBECTL.has(name) && success && !words.some((w) => w.startsWith("--dry-run")) && (args[0] === "apply" || (args[0] === "create" && /^deploy(ment)?$/.test(args[1] ?? "")))) bump("deploymentsMade");
      if (GREP.has(name) && success) bump("grepUsed");
      if (CREATORS.has(name) && success) bump("filesCreated", args.length);
      if (name === "rm" && success) bump("filesDeleted", args.length);
    }
  }

  return deltas;
};

export interface AchievementContext {
  stats: Stats;
  /** Distinct directories the user has visited. */
  visitedDirectories: number;
  /** Environments with every lesson completed. */
  finished: readonly string[];
}

const CONDITIONS: Record<string, (ctx: AchievementContext) => boolean> = {
  "first-command": (c) => c.stats.commandsExecuted >= 1,
  "file-master": (c) => c.stats.filesCreated + c.stats.filesDeleted >= 10,
  "directory-explorer": (c) => c.visitedDirectories >= 5,
  "grep-wizard": (c) => c.stats.grepUsed >= 5,
  "pipe-master": (c) => c.stats.pipesUsed >= 1,
  "docker-captain": (c) => c.stats.dockerUsed >= 1,
  "git-keeper": (c) => c.stats.commitsMade >= 1,
  "first-deployment": (c) => c.stats.deploymentsMade >= 1,
  "first-query": (c) => c.stats.queriesRun >= 1,
  "vim-user": (c) => c.stats.vimUsed >= 1,
  "help-seeker": (c) => c.stats.helpUsed >= 1,
  "clear-freak": (c) => c.stats.clearUsed >= 10,
  "linux-zen": (c) => c.finished.includes("linux"),
  "docker-done": (c) => c.finished.includes("docker"),
  "git-done": (c) => c.finished.includes("git"),
  "kubernetes-done": (c) => c.finished.includes("kubernetes"),
  "sql-done": (c) => c.finished.includes("sql"),
};

/**
 * Achievements that the given state satisfies but that are not unlocked yet.
 * Returns them in catalogue order so several unlocking at once are announced
 * in a stable sequence.
 */
export const newlyUnlocked = (
  ctx: AchievementContext,
  alreadyUnlocked: readonly string[]
): Achievement[] => {
  const have = new Set(alreadyUnlocked);
  return ACHIEVEMENTS.filter(
    (a) => !have.has(a.id) && (CONDITIONS[a.id]?.(ctx) ?? false)
  );
};
