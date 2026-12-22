/** The warnings of `docker build`: things that work, and are better written another way. */
import type { Instruction } from "./dockerfile";
import { jsonForm } from "./dockerfile";

export interface Warning {
  /** "JSONArgsRecommended", or "" for one that is not a rule. */
  rule: string;
  text: string;
  line: number;
  end: number;
}

const SECRET = /(?:^|_)(?:APIKEY|AUTH|CREDENTIALS?|KEY|PASSWORD|PASS?WD|PWD|SECRET|TOKEN)(?:_|$)/i;
const kebab = (rule: string) => rule.replace(/JSON/, "Json").replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
export const ruleUrl = (rule: string) => `https://docs.docker.com/go/dockerfile/rule/${kebab(rule)}/`;

export const lintDockerfile = (list: Instruction[], text: string): Warning[] => {
  const found: Warning[] = [];
  const add = (rule: string, x: Pick<Instruction, "line" | "end">, message: string) => found.push({ rule, text: message, line: x.line, end: x.end });

  const upper = list.filter((x) => x.word === x.name).length;
  const lower = list.filter((x) => x.word === x.name.toLowerCase()).length;
  const majority = upper >= lower ? "uppercase" : "lowercase";
  for (const x of list) if (x.word !== (majority === "uppercase" ? x.name : x.name.toLowerCase())) add("ConsistentInstructionCasing", x, `Command '${x.word}' should match the case of the command majority (${majority})`);

  const names = new Set<string>();
  let seen: Record<string, Instruction[]> = {};
  const repeated = () => {
    for (const same of Object.values(seen)) for (const x of same.slice(0, -1)) add("MultipleInstructionsDisallowed", x, `Multiple ${x.name} instructions should not be used in the same stage because only the last one will be used`);
    seen = {};
  };
  for (const x of list) {
    if (x.name === "FROM") {
      repeated();
      const [, as, name] = x.args.split(" ");
      if (as && (as === as.toUpperCase()) !== (x.word === x.word.toUpperCase())) add("FromAsCasing", x, `'${as}' and '${x.word}' keywords' casing do not match`);
      if (name && name !== name.toLowerCase()) add("StageNameCasing", x, `Stage name '${name}' should be lowercase`);
      if (name && names.has(name.toLowerCase())) add("DuplicateStageName", x, `Duplicate stage name '${name}', stage names should be unique`);
      if (name) names.add(name.toLowerCase());
    }
    if (["CMD", "ENTRYPOINT", "HEALTHCHECK"].includes(x.name)) (seen[x.name] ??= []).push(x);
    if (["CMD", "ENTRYPOINT"].includes(x.name) && !jsonForm(x.args)) add("JSONArgsRecommended", x, `JSON arguments recommended for ${x.name} to prevent unintended behavior related to OS signals`);
    if (x.name === "MAINTAINER") add("MaintainerDeprecated", x, "Maintainer instruction is deprecated in favor of using label");
    if (["ENV", "LABEL"].includes(x.name) && !/^("[^"]*"|'[^']*'|[^\s="'])+=/.test(x.args)) add("LegacyKeyValueFormat", x, `"${x.name} key=value" should be used instead of legacy "${x.name} key value" format`);
    if (["ENV", "ARG"].includes(x.name)) {
      for (const [, name] of x.args.matchAll(/(?:^|\s)([\w.-]+)(?==|$|\s)/g)) if (SECRET.test(name) && !/_FILE$/i.test(name)) add("SecretsUsedInArgOrEnv", x, `Do not use ARG or ENV instructions for sensitive data (${x.name} "${name}")`);
    }
  }
  repeated();

  // An empty line in the middle of an instruction.
  const lines = text.split("\n");
  for (const x of list) {
    if (x.docs.length > 0) continue;
    const empty = lines.slice(x.line, x.end - 1).findIndex((l) => l.trim() === "");
    if (empty >= 0) add("NoEmptyContinuation", { line: x.line + empty + 1, end: x.line + empty + 1 }, "Empty continuation line");
  }
  return found.sort((a, b) => a.line - b.line);
};

/** How they show at the end of a build. */
export const warningText = (list: Warning[]): string => {
  if (list.length === 0) return "";
  const rows = list.map((w) => ` - ${w.rule ? `${w.rule}: ` : ""}${w.text}${w.line > 0 ? ` (line ${w.line})` : ""}`);
  return `\n ${list.length} warning${list.length === 1 ? "" : "s"} found (use docker --debug to expand):\n${rows.join("\n")}`;
};
