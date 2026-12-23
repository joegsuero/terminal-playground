/**
 * Commands that answer each line by itself, without looking at the ones before.
 * At the end of a pipe they run as the lines come, so `docker logs -f web | grep GET`
 * shows them at once. The others wait for the end of what they read.
 */
import type { Node } from "./syntax";

/** Whether a sed script does the same to every line: `s/a/b/`, `/x/d`. */
const plainSed = (args: string[]) => {
  const scripts = args.filter((a) => !a.startsWith("-"));
  return scripts.length === 1 && /^(\/[^/]*\/!?)?(s(.).*|[pd])$/.test(scripts[0]) && !/;/.test(scripts[0]) && args.every((a) => !a.startsWith("-") || /^-[nEru]+$/.test(a));
};

/** Whether an awk program keeps nothing from one line to the next. */
const plainAwk = (args: string[]) => !args.some((a) => /BEGIN|END|NR|getline|\+\+|--|(?<![=!<>])=(?![=~])/.test(a.replace(/^-F.*/, "")));

const FILTERS: Record<string, (args: string[]) => boolean> = {
  grep: (args) => !args.some((a) => /^-[a-zA-Z]*[cnmqlLABCrRf]|^--(count|line-number|max|quiet|files|after|before|context)/.test(a)),
  sed: plainSed,
  awk: plainAwk,
  cut: () => true,
  tr: () => true,
  jq: (args) => !args.some((a) => /^-[a-zA-Z]*[sn]|^--(slurp|null-input)/.test(a)),
  cat: (args) => args.length === 0,
  tee: () => true,
};

/** A command that can take what it reads in pieces. */
export const isFilter = (n: Node): boolean => {
  if (n.kind !== "simple" || n.assignments.length > 0 || n.redirections.length > 0) return false;
  const [name, ...args] = n.words.map((w) => w.parts.map((p) => (p.t === "text" ? p.v : "$")).join(""));
  const known = /^[ef]grep$/.test(name) ? "grep" : name;
  return Object.hasOwn(FILTERS, known) && FILTERS[known](args);
};
