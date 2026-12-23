/**
 * The registry of practice environments (Linux, Docker, and the CLIs that are
 * coming next). Everything the UI needs to show an environment as a tab, colour
 * it and describe it lives here, so a new one is an entry here, its lessons
 * in `data/lessons.ts` and its terminal in `components/Terminal/terminals.ts`.
 *
 * Framework-agnostic on purpose: no React. The mapping from an environment id to
 * its terminal component lives in the UI layer.
 */

export type EnvironmentId = "linux" | "docker" | "git" | "kubernetes" | "sql";

/** Environments that have an engine today. */
export type ReadyEnvironmentId = "linux" | "docker" | "git" | "kubernetes" | "sql";

export interface EnvironmentAccent {
  /** HSL triplet for CSS variables, e.g. "148 70% 55%". */
  hsl: string;
  /** Same colour as hex, for xterm.js, which does not read CSS variables. */
  hex: string;
}

export interface Environment {
  id: EnvironmentId;
  name: string;
  /** One line: what you practise here. */
  tagline: string;
  status: "ready" | "soon";
  accent: { dark: EnvironmentAccent; light: EnvironmentAccent };
  /** First lines the terminal prints, under the session's own banner. */
  motd?: string;
  /** What to suggest typing first. */
  firstCommand?: string;
}

export const ENVIRONMENTS: Environment[] = [
  {
    id: "linux",
    name: "Linux",
    tagline: "Shell, files, pipes and processes",
    status: "ready",
    accent: {
      dark: { hsl: "148 70% 55%", hex: "#3ddc84" },
      light: { hsl: "150 78% 36%", hex: "#14a35a" },
    },
    firstCommand: "ls",
  },
  {
    id: "docker",
    name: "Docker",
    tagline: "Images, containers, volumes and networks",
    status: "ready",
    accent: {
      dark: { hsl: "212 100% 65%", hex: "#4ea1ff" },
      light: { hsl: "210 76% 50%", hex: "#1f7fe0" },
    },
    firstCommand: "docker ps",
  },
  {
    id: "git",
    name: "Git",
    tagline: "Commits, branches, merges and remotes",
    status: "ready",
    accent: {
      dark: { hsl: "16 88% 59%", hex: "#f26b3a" },
      light: { hsl: "16 80% 48%", hex: "#dc5a28" },
    },
    firstCommand: "git clone https://github.com/octo-learn/recipe-book.git",
  },
  {
    id: "kubernetes",
    name: "Kubernetes",
    tagline: "Pods, deployments and services with kubectl",
    status: "ready",
    accent: {
      dark: { hsl: "250 100% 76%", hex: "#9b87ff" },
      light: { hsl: "250 60% 55%", hex: "#6650d6" },
    },
    firstCommand: "kubectl get nodes",
  },
  {
    id: "sql",
    name: "SQL",
    tagline: "A real PostgreSQL, with psql and a shop to query",
    status: "ready",
    accent: {
      dark: { hsl: "326 85% 68%", hex: "#f368b7" },
      light: { hsl: "326 70% 45%", hex: "#c3227d" },
    },
    firstCommand: "\\d",
  },
];

export const ENVIRONMENTS_BY_ID = Object.fromEntries(
  ENVIRONMENTS.map((e) => [e.id, e])
) as Record<EnvironmentId, Environment>;

export const isReady = (id: string): id is ReadyEnvironmentId =>
  ENVIRONMENTS.some((e) => e.id === id && e.status === "ready");
