/** The computer of the Git terminal: a small Linux with an empty home to start from. */
import { createInitialData, FileSystemData, HOME, newDirectory, newFile, VirtualFileSystem } from "../vfs";

export const GIT_HOSTNAME = "git-playground";

export const GIT_INTRO = {
  name: "Git",
  about: "commit, branch, merge and undo freely. No real repository is touched.",
  start: "git help",
};

/** What `github.com/OWNER/NAME` has is written the first time someone asks for it, by `hosted.ts`. */
export const createGitHost = (): VirtualFileSystem => {
  const data: FileSystemData = createInitialData();
  data[HOME] = [newDirectory("projects")];
  for (const dir of ["Documents", "Downloads"]) delete data[`${HOME}/${dir}`];
  data["/etc"] = data["/etc"].map((f) => (f.name === "hostname" ? newFile("hostname", `${GIT_HOSTNAME}\n`, "root") : f));
  return new VirtualFileSystem(data);
};
