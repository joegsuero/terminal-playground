/** The formats and orders of branch, tag and for-each-ref: %(refname:short), --sort=-committerdate. */
import { formatDate } from "./dates";
import { Fatal } from "./errors";
import type { Ident } from "./objects";
import { bodyOf, subjectOf } from "./pretty";
import { shortRef } from "./refs";
import { upstreamOf } from "./remotes";
import type { Repo } from "./repo";
import { colourCode } from "./patch";
import { aheadBehind } from "./walk";

export type RefItem = [ref: string, oid: string];

/** "[ahead 1, behind 2]", "[gone]" or "". */
export const trackNote = (repo: Repo, branch: string, brackets = true): string => {
  const up = upstreamOf(repo, branch);
  if (!up?.ref) return "";
  const [mine, theirs] = [repo.refs.get(`refs/heads/${branch}`), repo.refs.get(up.ref)];
  let text = "gone";
  if (theirs) {
    const [ahead, behind] = aheadBehind(repo, mine!, theirs);
    text = [ahead && `ahead ${ahead}`, behind && `behind ${behind}`].filter(Boolean).join(", ");
  }
  return text && brackets ? `[${text}]` : text;
};

/** One field of a ref: "authordate:short". */
const field = (repo: Repo, [ref, oid]: RefItem, name: string): string => {
  const peeled = name.startsWith("*");
  const [key, option = ""] = (peeled ? name.slice(1) : name).split(/:(.*)/s);
  let at = oid;
  if (peeled) {
    if (repo.objects.get(oid).type !== "tag") return "";
    at = repo.objects.peel(oid);
  }
  const { type } = repo.objects.get(at);
  const commit = type === "commit" ? repo.objects.commit(at) : null;
  const tag = type === "tag" ? repo.objects.tag(at) : null;
  const message = commit?.message ?? tag?.message ?? "";
  const who = (i: Ident | undefined, part: string): string => {
    if (!i) return "";
    if (part === "name") return i.name;
    if (part === "email") return option === "trim" ? i.email : option === "localpart" ? i.email.split("@")[0] : `<${i.email}>`;
    if (part === "date") return formatDate(i, option || "default", repo.session.envVars.TZ);
    return `${i.name} <${i.email}> ${i.time} ${i.zone}`;
  };
  const person = key.match(/^(author|committer|tagger|creator)(name|email|date)?$/);
  if (person) return who(person[1] === "author" ? commit?.author : person[1] === "committer" ? commit?.committer : person[1] === "tagger" ? tag?.tagger : commit?.committer ?? tag?.tagger, person[2] ?? "");
  const named = (full: string) => (option === "short" ? shortRef(full) : /^l?strip=(-?\d+)$/.test(option) ? full.split("/").slice(Number(option.split("=")[1])).join("/") : full);
  switch (key) {
    case "refname":
      return named(ref);
    case "objectname":
      return option.startsWith("short") ? repo.short(at, option.includes("=") ? Number(option.split("=")[1]) : undefined) : at;
    case "objecttype":
      return type;
    case "objectsize":
      return String(repo.objects.size(at));
    case "object":
      return tag?.object ?? "";
    case "type":
      return tag?.type ?? "";
    case "tag":
      return tag?.tag ?? "";
    case "tree":
      return commit?.tree ?? "";
    case "parent":
      return commit?.parents.join(" ") ?? "";
    case "subject":
      return subjectOf(message);
    case "body":
      return bodyOf(message);
    case "contents":
      return option === "subject" ? subjectOf(message) : option === "body" ? bodyOf(message) : message;
    case "HEAD":
      return repo.refs.symbolic("HEAD") === ref ? "*" : " ";
    case "symref":
      return named(repo.refs.symbolic(ref) ?? "");
    case "upstream":
    case "push": {
      const branch = ref.startsWith("refs/heads/") ? ref.slice(11) : "";
      const up = branch && upstreamOf(repo, branch);
      if (!up || !up.ref) return "";
      if (option.startsWith("track")) return trackNote(repo, branch, !option.includes("nobracket"));
      return named(up.ref);
    }
  }
  throw new Fatal(`unknown field name: ${key}`);
};

/** Fill a format. %(if)...%(then)...%(else)...%(end) and %(color:...) work too. */
export const fillRef = (repo: Repo, item: RefItem, format: string, coloured: boolean): string => {
  const conditional = format.match(/^([^]*?)%\(if(?::(equals|notequals)=([^)]*))?\)([^]*?)%\(then\)([^]*?)(?:%\(else\)([^]*?))?%\(end\)([^]*)$/);
  if (conditional) {
    const [, before, test, wanted, condition, yes, no = "", after] = conditional;
    const value = fillRef(repo, item, condition, false);
    const holds = test === "equals" ? value === wanted : test === "notequals" ? value !== wanted : value.trim() !== "";
    return fillRef(repo, item, before, coloured) + fillRef(repo, item, holds ? yes : no, coloured) + fillRef(repo, item, after, coloured);
  }
  return format.replace(/%\(([^)]+)\)|%([0-9a-fA-F]{2})|%%/g, (all, name?: string, hex?: string) => {
    if (hex) return String.fromCharCode(parseInt(hex, 16));
    if (!name) return "%";
    if (name.startsWith("color:")) return coloured ? `\x1b[${name === "color:reset" ? "" : colourCode(name.slice(6))}m` : "";
    const align = name.match(/^align:(\d+)/);
    if (align || name === "end") return "";
    return field(repo, item, name);
  });
};

/** "v1.10" after "v1.9". */
const byVersion = (a: string, b: string): number => {
  const parts = (s: string) => s.match(/\d+|\D+/g) ?? [];
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (/^\d/.test(x[i]) && /^\d/.test(y[i])) return Number(x[i]) - Number(y[i]) || x[i].length - y[i].length;
    return x[i] < y[i] ? -1 : 1;
  }
  return x.length - y.length;
};

/** Refs in the order of --sort: the last key given is the first that counts. */
export const sortRefs = (repo: Repo, refs: RefItem[], keys: string[]): RefItem[] => {
  const sorted = [...refs];
  for (const given of keys) {
    const down = given.startsWith("-");
    const key = given.replace(/^-/, "");
    const version = key.match(/^(?:version|v):(.*)$/)?.[1];
    const isDate = /date$/.test(key);
    const values = new Map(sorted.map((r) => [r[0], field(repo, r, version ?? (isDate ? `${key}:unix` : key))]));
    const numeric = isDate || key === "objectsize";
    sorted.sort((x, y) => {
      const [a, b] = [values.get(x[0])!, values.get(y[0])!];
      const order = version ? byVersion(a, b) : numeric ? Number(a) - Number(b) : a < b ? -1 : a > b ? 1 : 0;
      return down ? -order : order;
    });
  }
  return sorted;
};
