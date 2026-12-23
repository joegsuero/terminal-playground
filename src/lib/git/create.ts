/** The files of a new repository. */
import type { ShellSession } from "../ShellSession";
import { Files } from "./files";

const EXCLUDE = "# git ls-files --others --exclude-from=.git/info/exclude\n# Lines that start with '#' are comments.\n# For a project mostly in C, the following would be a good set of\n# exclude patterns (uncomment them if you want to use them):\n# *.[oa]\n# *~\n";

/** Make the files of an empty repository. True when there was one already. */
export const createRepository = (session: ShellSession, gitDir: string, options: { bare?: boolean; branch: string }): boolean => {
  const files = new Files(session);
  const again = files.exists(`${gitDir}/HEAD`);
  for (const dir of ["branches", "hooks", "info", "objects/info", "objects/pack", "refs/heads", "refs/tags"]) files.mkdir(`${gitDir}/${dir}`);
  if (again) return true;
  files.write(`${gitDir}/HEAD`, `ref: refs/heads/${options.branch}\n`);
  files.write(`${gitDir}/config`, `[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = ${Boolean(options.bare)}\n${options.bare ? "" : "\tlogallrefupdates = true\n"}`);
  files.write(`${gitDir}/description`, "Unnamed repository; edit this file 'description' to name the repository.\n");
  files.write(`${gitDir}/info/exclude`, EXCLUDE);
  return false;
};
