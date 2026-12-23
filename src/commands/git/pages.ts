/** The manual pages: `man git-rebase` and `git help rebase` are the same one. */
import { guides, manualPage } from "./manual";
import { subs } from "./subs";

/** The page of a command, git-NAME, or of a guide. Null for anything else. */
export const gitManual = (name: string, styled: boolean): string | null => {
  const bare = name.match(/^git-?(.+)$/)?.[1];
  if (bare === undefined) return null;
  return Object.hasOwn(subs, bare) ? manualPage(subs[bare], styled) : Object.hasOwn(guides, bare) ? guides[bare].text : null;
};

/** Every page there is, for Tab. */
export const pageNames = (): string[] => Object.values(subs).filter((s) => !s.hidden).map((s) => `git-${s.name}`);
