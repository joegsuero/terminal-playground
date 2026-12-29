/**
 * The computer behind an embedded terminal: always a new one, which nobody
 * else sees and nothing keeps. The playground saves its own in the browser
 * (components/Terminal/storage.ts); from here that is never read or written,
 * though the page of the iframe lives at the same address.
 *
 * Each environment downloads only its own code.
 */
import type { ReadyEnvironmentId } from "@/lib/environments";
import type { ShellSession } from "@/lib/ShellSession";
import type { VirtualFileSystem } from "@/lib/vfs";

export interface Computer {
  /** Its files, and the folder the terminal opens in. */
  vfs: VirtualFileSystem;
  folder: string;
  createSession(): ShellSession;
  /** Stop what goes on by itself: containers, pods, the database. */
  close(): void;
}

const linux = async (): Promise<Computer> => {
  const [{ ShellSession }, { HOME, VirtualFileSystem }] = await Promise.all([import("@/lib/ShellSession"), import("@/lib/vfs")]);
  const vfs = new VirtualFileSystem();
  // There are no panes to split here.
  const welcome = `${HOME}/welcome.txt`;
  vfs.writeFile(welcome, vfs.stat(welcome)?.content?.replace(/, help, or open a split.*/, " or help") ?? "");
  return { vfs, folder: HOME, createSession: () => new ShellSession(vfs), close: () => {} };
};

const git = async (): Promise<Computer> => {
  const [{ ShellSession }, { HOME }, { createGitHost, GIT_HOSTNAME, GIT_INTRO }, { loadGit }] = await Promise.all([
    import("@/lib/ShellSession"), import("@/lib/vfs"), import("@/lib/git/host"), import("@/commands/git/lazy"),
  ]);
  await loadGit();
  const vfs = createGitHost();
  // A folder of its own: after `git init` at home, .bash_history would be one more file to add.
  const folder = `${HOME}/project`;
  vfs.remove(`${HOME}/projects`, true);
  vfs.mkdir(folder);
  return { vfs, folder, createSession: () => new ShellSession(vfs, { cwd: folder, hostname: GIT_HOSTNAME, gitPrompt: true, intro: GIT_INTRO }), close: () => {} };
};

const docker = async (): Promise<Computer> => {
  const [{ DockerEngine }, { DockerSession }, { APP_DIR }, { sleep }] = await Promise.all([
    import("@/lib/DockerEngine"), import("@/lib/DockerSession"), import("@/lib/dockerHost"), import("@/commands/docker/runtime"),
  ]);
  const engine = new DockerEngine();
  return { vfs: engine.host, folder: APP_DIR, createSession: () => new DockerSession(engine), close: () => sleep(engine) };
};

const kubernetes = async (): Promise<Computer> => {
  const [{ closeCluster, newCluster }, { KubernetesSession }, { HOME }] = await Promise.all([
    import("@/lib/k8s/system"), import("@/lib/KubernetesSession"), import("@/lib/vfs"),
  ]);
  const cluster = newCluster();
  return { vfs: cluster.docker.host, folder: HOME, createSession: () => new KubernetesSession(cluster), close: () => closeCluster(cluster) };
};

const sql = async (): Promise<Computer> => {
  const [{ SqlSession }, { createSqlHost }, { HOME }, { startServer }] = await Promise.all([
    import("@/lib/SqlSession"), import("@/lib/pg/host"), import("@/lib/vfs"), import("@/components/Terminal/postgres"),
  ]);
  const vfs = createSqlHost();
  const server = startServer();
  return { vfs, folder: HOME, createSession: () => new SqlSession(vfs, server), close: () => void server.close() };
};

const COMPUTERS: Record<ReadyEnvironmentId, () => Promise<Computer>> = { linux, docker, git, kubernetes, sql };

export const openComputer = (env: ReadyEnvironmentId): Promise<Computer> => COMPUTERS[env]();
