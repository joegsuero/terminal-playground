/** The tests type a line and look at once at what it printed, so git is there from the start. */
import { loadGit } from "@/commands/git/lazy";

await loadGit();
