/** Tab completion after `docker `. */
import type { DockerEngine } from "@/lib/DockerEngine";
import { optionsIn } from "@/lib/complete";
import { SUBCOMMANDS } from ".";
import { COMPOSE_COMMANDS } from "./compose";
import { COMPOSE_HELP } from "./composeUsage";
import { GROUPS, optionsOf, subcommandsOf, usageOf } from "./usage";
import { refString } from "./util";

/** What the options with a value take, when it is something the daemon has. */
const VALUES: Record<string, (engine: DockerEngine) => string[]> = {
  "--network": (e) => e.networks.map((n) => n.name),
  "--volumes-from": (e) => e.containers.map((c) => c.name),
  "--link": (e) => e.containers.map((c) => c.name),
  "--restart": () => ["no", "always", "on-failure", "unless-stopped"],
  "--pull": () => ["always", "missing", "never"],
  "--type": () => ["container", "image", "network", "volume"],
  "--format": () => ["json", "table"],
  "--progress": () => ["auto", "plain", "tty"],
};

/** What a word of the usage text ("docker rm CONTAINER...") stands for. */
const NAMES: [word: RegExp, names: (engine: DockerEngine) => string[]][] = [
  [/\bNETWORK\b/, (e) => e.networks.map((n) => n.name)],
  [/\bCONTAINER\b|\bNAME\|ID\b/, (e) => e.containers.map((c) => c.name)],
  [/\b(SOURCE_)?IMAGE\b|\bREPOSITORY\b|\bNAME\[:TAG/, (e) => e.images.filter((i) => i.repository !== "<none>").map(refString)],
  [/\bVOLUME\b/, (e) => e.volumes.map((v) => v.name)],
  [/\bCONTEXT\b/, () => ["default"]],
];

/** After `docker compose`, which has options of its own before the command. */
const completeCompose = (engine: DockerEngine, words: string[], word: string): string[] | null => {
  const at = words.findIndex((w, i) => COMPOSE_COMMANDS.includes(w) && !/^(-[fp]|--(file|project-name|profile|env-file|project-directory))$/.test(words[i - 1] ?? ""));
  if (at < 0) return word.startsWith("-") ? optionsIn(COMPOSE_HELP.slice(0, COMPOSE_HELP.indexOf("Commands:"))) : /^(-f|--file|--env-file)$/.test(words[words.length - 1] ?? "") ? null : COMPOSE_COMMANDS;
  const { bool = [], value = [] } = optionsOf(`compose ${words[at]}`);
  if (word.startsWith("-")) return [...bool, ...value, "--help"];
  const given = words.slice(at + 1).filter((w, i, all) => !w.startsWith("-") && !value.includes(all[i - 1]));
  if (["exec", "run"].includes(words[at]) && given.length > 0) return null;
  return [...new Set(engine.containers.map((c) => c.labels?.["com.docker.compose.service"]).filter(Boolean) as string[])].filter((n) => !given.includes(n));
};

/**
 * What can follow the words typed so far, or null when it is a file name.
 * @param words what comes after "docker", without the word under the cursor.
 * @param word the word under the cursor, as far as it is typed.
 */
export const completeDocker = (engine: DockerEngine, words: string[], word = ""): string[] | null => {
  const [sub, action] = words;
  if (sub === undefined) return SUBCOMMANDS;
  const isGroup = Object.hasOwn(GROUPS, sub);
  if (isGroup && action === undefined) return word.startsWith("-") ? ["--help"] : subcommandsOf(sub);
  if (sub === "compose") return completeCompose(engine, words.slice(1), word);
  const command = isGroup ? `${sub} ${action}` : sub;
  const options = optionsOf(command);
  const after = words.slice(isGroup ? 2 : 1);
  const last = after[after.length - 1];
  if (options.value?.includes(last)) return Object.hasOwn(VALUES, last) ? VALUES[last](engine) : null;
  const given = after.filter((w, i) => !w.startsWith("-") && !options.value?.includes(after[i - 1]));
  const usage = usageOf(command);
  // After the image or the container, the words are those of another program.
  const inside = /COMMAND/.test(usage) && given.length > 0;
  if (word.startsWith("-")) return inside ? null : [...(options.bool ?? []), ...(options.value ?? []), "--help"];
  if (inside) return null;
  // One name after another, in the order of the usage text; the last one repeats when it says so.
  const places = usage.split("\n")[0].split(" ").filter((w) => NAMES.some(([r]) => r.test(w)));
  const place = places[given.length] ?? (/\.\.\.\]?$/.test(places[places.length - 1] ?? "") ? places[places.length - 1] : undefined);
  const names = NAMES.find(([r]) => r.test(place ?? ""))?.[1](engine).filter((n) => !given.includes(n));
  if (sub === "cp") return [...engine.containers.map((c) => `${c.name}:`)];
  return names ?? (["build", "load", "import"].includes(command.split(" ").pop()!) ? null : []);
};
