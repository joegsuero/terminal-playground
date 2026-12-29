/**
 * What an embed address asks for:
 *
 *   /embed?env=git&file=notes.txt:hello&run=git+status&theme=light
 *
 * The same names work after a `#`, which browsers do not send to the server:
 * that is the way for files too long for an address.
 *
 * Anyone can write such an address, so nothing here is trusted: the names are
 * checked against lists, and the rest is text that only the simulator reads.
 */
import { ENVIRONMENTS, isReady, ReadyEnvironmentId } from "@/lib/environments";
import type { StartFile } from "./files";

export type Theme = "light" | "dark" | "auto";
const THEMES: Theme[] = ["light", "dark", "auto"];

export interface EmbedOptions {
  env: ReadyEnvironmentId;
  files: StartFile[];
  /** Lines to run when it opens, one after another. */
  run: string;
  theme: Theme;
}

const listed = (names: string[]) => `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;

export const checkEnvironment = (env: string, among: string[] = ENVIRONMENTS.filter((e) => isReady(e.id)).map((e) => e.id)): string | undefined =>
  among.includes(env) ? undefined : `There is no terminal called "${env}". Use ${listed(among)}.`;

export const checkTheme = (theme: string): string | undefined =>
  (THEMES as string[]).includes(theme) ? undefined : `There is no theme called "${theme}". Use ${listed(THEMES)}.`;

/** @returns the options, or what is wrong for whoever wrote the address. */
export const readAddress = (search: string, hash = ""): EmbedOptions | { problem: string } => {
  const given = [...new URLSearchParams(search), ...new URLSearchParams(hash.replace(/^#/, ""))];
  const last = (name: string) => given.filter(([n]) => n === name).pop()?.[1];

  const env = last("env") ?? "linux";
  const theme = last("theme") ?? "dark";
  const problem = checkEnvironment(env) ?? checkTheme(theme);
  if (problem) return { problem };

  const files: StartFile[] = [];
  for (const [name, value] of given) {
    if (name !== "file") continue;
    const colon = value.indexOf(":");
    if (colon < 1 && !value.endsWith("/")) return { problem: `"file=${value}" should be a name, a colon and what the file says: file=notes.txt:hello` };
    files.push(colon < 1 ? [value, ""] : [value.slice(0, colon), value.slice(colon + 1)]);
  }
  return { env: env as ReadyEnvironmentId, theme: theme as Theme, files, run: given.filter(([n]) => n === "run").map(([, v]) => v).join("\n") };
};

/** Escape codes and other control characters are not something to type. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x09\x0b-\x1f\x7f]/g;
/** The lines to run, as the keyboard sends them. */
export const typedLines = (run: string): string => {
  const text = run.replace(/\r\n?/g, "\n").replace(CONTROL, " ").replace(/^\n+|\n+$/g, "");
  return text && text.replace(/\n/g, "\r") + "\r";
};
