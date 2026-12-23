/**
 * What Terminal Playground is, in a few lines. Shared by the first-visit
 * welcome and the About dialog so the two never drift apart.
 */
export const HEADLINE = "Break the terminal. Nothing happens here.";

export const TAGLINE =
  "A sandbox to learn the command line — Linux, Docker, Git, Kubernetes and SQL.";

export const POINTS = [
  ["Nothing to install", "It runs in your browser. No account, no server, no container."],
  ["Safe to break", "It all lives in this page. Run rm -rf, kill processes, delete images, drop tables: nothing real is touched."],
  ["Learn by typing", "Lessons check the command you actually ran. Nothing is typed for you."],
  ["Saved locally", "Files, progress and streaks are stored in this browser only."],
] as const;
