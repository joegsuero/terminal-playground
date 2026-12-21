/**
 * Decides whether a command line the learner ran counts as the one a lesson
 * step asked for. Pure and framework-agnostic.
 *
 * It compares what the shell would execute, not the raw characters: both lines
 * go through the real parser, so quoting style and spacing do not matter
 * (`grep "a b" f` == `grep 'a b'   f`), and a trailing slash on a path
 * argument is ignored (`cd Documents/` == `cd Documents`).
 *
 * This is still a match against an expected command. Validating the resulting
 * state of the file system instead (docs/PRODUCT-PLAN.md §1.1) is the next step;
 * this keeps the lesson data model unchanged until then.
 */
import { parseCommandLine, ParsedPipeline } from "./shell";

const normalizeWord = (w: string): string =>
  w.length > 1 && w.endsWith("/") ? w.replace(/\/+$/, "") : w;

/** A canonical string for a command line, or null if it does not parse. */
export const canonicalCommand = (line: string): string | null => {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let pipelines: ParsedPipeline[];
  try {
    const parsed = parseCommandLine(trimmed);
    if (parsed.error) return null;
    pipelines = parsed.pipelines;
  } catch {
    return null;
  }

  return JSON.stringify(
    pipelines.map((p) => ({
      s: p.stages.map((st) => st.words.map((w) => normalizeWord(w.value))),
      r: p.redirects.map((r) => [r.type, r.file ? normalizeWord(r.file) : null]),
      c: p.connector,
    }))
  );
};

/** True when `typed` runs the same thing as `expected`. */
export const commandMatches = (typed: string, expected: string): boolean => {
  const a = canonicalCommand(typed);
  const b = canonicalCommand(expected);
  if (a === null || b === null) {
    return typed.trim().replace(/\s+/g, " ") === expected.trim().replace(/\s+/g, " ");
  }
  return a === b;
};
