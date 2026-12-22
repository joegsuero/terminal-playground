/**
 * Daily challenge catalogue and the pure logic that picks the challenge of the
 * day. Framework-agnostic: no React, no storage.
 *
 * The pick is a deterministic function of the date, so everyone opening the
 * site on the same day gets the same challenge and it does not reshuffle on
 * reload. That is what makes it a *daily* challenge rather than a carousel.
 */

export interface Challenge {
  id: string;
  title: string;
  description: string;
  difficulty: "easy" | "medium" | "hard";
  commands: string[];
  hints: string[];
}

export const DAILY_CHALLENGES: Challenge[] = [
  {
    id: "challenge-1",
    title: "Basic Navigation",
    description: "Navigate to /home/user/Documents and list its contents",
    difficulty: "easy",
    commands: ["cd /home/user/Documents", "ls"],
    hints: [
      "Use cd to change directory",
      "The full path is /home/user/Documents",
      "Use ls to see the contents",
    ],
  },
  {
    id: "challenge-2",
    title: "File Creator",
    description: 'Create a file named "test.txt" containing "Hello World"',
    difficulty: "easy",
    commands: ['echo "Hello World" > test.txt', "cat test.txt"],
    hints: [
      "Use echo to print text",
      "The > operator redirects output to a file",
      "Check the contents with cat",
    ],
  },
  {
    id: "challenge-3",
    title: "Pattern Hunter",
    description: 'Make a log file, then find every line in it that contains "error"',
    difficulty: "medium",
    commands: ['echo -e "start ok\\nerror: disk full\\nstop ok" > logfile.txt', 'grep "error" logfile.txt'],
    hints: [
      "grep searches for patterns in files",
      'The format is: grep "pattern" file',
      "Make the log first: echo -e turns \\n into line breaks",
    ],
  },
  {
    id: "challenge-4",
    title: "Pipe Master",
    description: "List every file and count them using pipes",
    difficulty: "medium",
    commands: ["ls -la | wc -l"],
    hints: [
      "The pipe | connects commands",
      "ls -la lists every file with details",
      "wc -l counts lines",
    ],
  },
  {
    id: "challenge-5",
    title: "Total Organization",
    description: "Create a directory structure and move files into it",
    difficulty: "hard",
    commands: [
      "mkdir -p projects/web",
      "touch index.html style.css script.js",
      "mv *.html projects/web/",
      "mv *.css projects/web/",
      "mv *.js projects/web/",
    ],
    hints: [
      "mkdir -p creates nested directories",
      "touch creates multiple files at once",
      "mv moves files, and accepts wildcards",
      "Wildcards like *.html match by pattern",
    ],
  },
];

/** Local calendar day as YYYY-MM-DD, the key a daily challenge is stored under. */
export const dayKey = (date: Date = new Date()): string => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

/** Days elapsed since the epoch, in local time. */
const dayNumber = (date: Date): number =>
  Math.floor(
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() /
      86400000
  );

/**
 * The challenge for a given day. Same day in, same challenge out -- it walks
 * the catalogue one step per day rather than picking at random, so a user
 * coming back on consecutive days never repeats until the list runs out.
 */
export const challengeForDay = (date: Date = new Date()): Challenge => {
  const index =
    ((dayNumber(date) % DAILY_CHALLENGES.length) + DAILY_CHALLENGES.length) %
    DAILY_CHALLENGES.length;
  return DAILY_CHALLENGES[index];
};
