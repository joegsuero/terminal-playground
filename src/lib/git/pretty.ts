/** How a commit is written: the named formats of --format, and those made of %h, %an, %s... */
import { decoration, Name } from "./decorate";
import { formatDate } from "./dates";
import { Fatal } from "./errors";
import { Commit, commitBody, Ident } from "./objects";
import { colourCode, Paint } from "./patch";
import type { LogEntry } from "./refs";
import type { Repo } from "./repo";
import { expandTabs } from "../screen/frame";

export interface PrettyOptions {
  /** oneline, short, medium... or format:TEXT and tformat:TEXT. */
  format: string;
  date?: string;
  paint: Paint;
  coloured?: boolean;
  /** Short ids where the format would have whole ones, and the other way round. */
  abbrevCommit?: boolean;
  names?: Map<string, Name[]>;
  decorate?: "short" | "full" | "no";
  /** With -g: the entry of the reflog a commit comes from. */
  reflog?: { selector: string; entry: LogEntry };
  parents?: string[];
  /** The mark of --left-right or --boundary. */
  mark?: string;
  source?: string;
  /** With -m: the parent it is compared with. */
  from?: string;
  length?: number;
}

const NAMED = ["oneline", "short", "medium", "full", "fuller", "reference", "email", "raw"];

/** What --format=X means: a known name, one of the user's own, or a text with places to fill. */
export const formatNamed = (repo: Repo, given: string): string => {
  if (given === "") return "tformat:";
  if (/^t?format:/.test(given)) return given;
  if (given.includes("%")) return `tformat:${given}`;
  const own = repo.config.get(`pretty.${given}`);
  if (own) return formatNamed(repo, own);
  const found = NAMED.find((n) => given && n.startsWith(given));
  if (!found) throw new Fatal(`invalid --pretty format: ${given}`);
  return found;
};

/** Whether each entry ends its line, or only has one between it and the next. */
export const endsLines = (format: string) => format === "oneline" || format === "reference" || format.startsWith("tformat:");

export const subjectOf = (message: string): string => {
  const [first] = message.replace(/^\n+/, "").split(/\n[ \t]*\n/);
  return first.split("\n").map((l) => l.trimEnd()).join(" ").trimEnd();
};
export const bodyOf = (message: string): string => {
  const text = message.replace(/^\n+/, "");
  const at = text.search(/\n[ \t]*\n/);
  return at === -1 ? "" : text.slice(at).replace(/^\s*\n/, "");
};

/** "%f": a subject that can be a file name. */
export const fileNameOf = (subject: string) => subject.replace(/[^A-Za-z0-9._]+/g, "-").replace(/\.{2,}/g, ".").replace(/^-+|[-.]+$/g, "");

const initials = (code: string, who: Ident, o: PrettyOptions, tz?: string): string | undefined => {
  switch (code) {
    case "n":
    case "N":
      return who.name;
    case "e":
    case "E":
      return who.email;
    case "l":
    case "L":
      return who.email.split("@")[0];
    case "d":
      return formatDate(who, o.date, tz);
    case "D":
      return formatDate(who, "rfc");
    case "r":
      return formatDate(who, "relative");
    case "t":
      return String(who.time);
    case "i":
      return formatDate(who, "iso");
    case "I":
      return formatDate(who, "iso-strict");
    case "s":
      return formatDate(who, "short");
    case "h":
      return formatDate(who, "human", tz);
  }
};

const cutTo = (text: string, width: number, how?: string): string => {
  const chars = Array.from(text);
  if (chars.length <= width || !how) return text;
  if (how === "ltrunc") return `..${chars.slice(chars.length - width + 2).join("")}`;
  if (how === "mtrunc") return `${chars.slice(0, Math.floor((width - 2) / 2)).join("")}..${chars.slice(chars.length - (width - 2 - Math.floor((width - 2) / 2))).join("")}`;
  return `${chars.slice(0, width - 2).join("")}..`;
};
const widthOf = (text: string) => Array.from(text.replace(/\x1b\[[0-9;]*m/g, "")).length; // eslint-disable-line no-control-regex

/** Fill the places of a format. */
export const fillFormat = (repo: Repo, c: Commit, template: string, o: PrettyOptions): string => {
  const tz = repo.session.envVars.TZ;
  const short = (oid: string) => repo.short(oid, o.length);
  const names = () => decoration(repo, o.names?.get(c.oid), o.paint);
  const colour = (spec: string): string => {
    const auto = spec.startsWith("auto,") || spec === "auto";
    if (!(o.coloured || spec.startsWith("always,"))) return "";
    const code = colourCode(auto ? spec.slice(5) : spec.replace(/^always,/, ""));
    return `\x1b[${/(^|,)reset$/.test(spec) ? "" : code}m`;
  };
  let out = "";
  let pad: { width: number; how?: string; side: "<" | ">" | "><"; to?: boolean } | null = null;
  const put = (text: string) => {
    if (pad) {
      const width = pad.to ? pad.width - widthOf(out.slice(out.lastIndexOf("\n") + 1)) : pad.width;
      text = cutTo(text, width, pad.how);
      const room = Math.max(0, width - widthOf(text));
      text = pad.side === "<" ? text + " ".repeat(room) : pad.side === ">" ? " ".repeat(room) + text : " ".repeat(Math.floor(room / 2)) + text + " ".repeat(Math.ceil(room / 2));
      pad = null;
    }
    out += text;
  };
  const value = (code: string): string | undefined => {
    if (/^a./.test(code)) return initials(code[1], c.author, o, tz);
    if (/^c./.test(code)) return initials(code[1], c.committer, o, tz);
    if (/^g./.test(code)) {
      const { reflog } = o;
      if (!reflog) return "";
      return code[1] === "d" ? reflog.selector.replace(/^refs\/(?:(?:heads|tags|remotes)\/)?/, "") : code[1] === "D" ? reflog.selector : code[1] === "s" ? reflog.entry.message : code[1] === "n" ? reflog.entry.who.name : reflog.entry.who.email;
    }
    switch (code) {
      case "H":
        return o.paint("", c.oid);
      case "h":
        return short(c.oid);
      case "T":
        return c.tree;
      case "t":
        return short(c.tree);
      case "P":
        return (o.parents ?? c.parents).join(" ");
      case "p":
        return (o.parents ?? c.parents).map(short).join(" ");
      case "s":
        return subjectOf(c.message);
      case "f":
        return fileNameOf(subjectOf(c.message));
      case "b":
        return bodyOf(c.message);
      case "B":
        return c.message;
      case "N":
        return "";
      case "d":
        return names() && `${o.paint("diff.commit", " (")}${names()}${o.paint("diff.commit", ")")}`;
      case "D":
        return names();
      case "S":
        return o.source ?? "";
      case "m":
        return o.mark ?? ">";
      case "e":
        return "";
      case "G":
        return "N";
    }
  };
  for (let i = 0; i < template.length; i++) {
    if (template[i] !== "%" || i === template.length - 1) {
      out += template[i];
      continue;
    }
    const rest = template.slice(i + 1);
    const magic = rest.match(/^([-+ ])(?=[A-Za-z])/)?.[1];
    const at = magic ? rest.slice(1) : rest;
    const simple = at.match(/^C\(([^)]*)\)|^C(red|green|blue|reset)|^x([0-9a-fA-F]{2})|^(<\||>\||><|<|>)\((\d+)(?:,(trunc|ltrunc|mtrunc))?\)|^w\([^)]*\)|^\(trailers[^)]*\)|^G[?SKTGFP]|^(?:a[a-zA-Z]|c[a-zA-Z]|g[dDsneNE])|^[A-Za-z%]/);
    if (!simple) {
      out += "%";
      continue;
    }
    i += simple[0].length + (magic ? 1 : 0);
    const [code] = simple;
    if (simple[1] !== undefined || simple[2]) out += colour(simple[1] ?? simple[2]);
    else if (simple[3]) put(String.fromCharCode(parseInt(simple[3], 16)));
    else if (simple[4]) pad = { width: Number(simple[5]), how: simple[6], side: simple[4].replace("|", "") as "<", to: simple[4].includes("|") };
    else if (code === "n") out += "\n";
    else if (code === "%") put("%");
    else if (code.startsWith("(trailers")) put(c.message.split("\n\n").slice(1).pop()?.split("\n").filter((l) => /^[\w-]+: /.test(l)).map((l) => `${l}\n`).join("") ?? "");
    else if (code.startsWith("G")) put(code === "G?" ? "N" : "");
    else if (!code.startsWith("w(")) {
      const text = value(code);
      if (text === undefined) out += `%${magic ?? ""}${code}`;
      else {
        if (magic === "-" && text === "") out = out.replace(/\n+$/, "");
        if (text !== "" && magic === "+") out += "\n";
        if (text !== "" && magic === " ") out += " ";
        put(text);
      }
    }
  }
  return out;
};

const indented = (text: string) => text.replace(/\n+$/, "").split("\n").map((l) => `    ${expandTabs(l)}`).join("\n");

/** One commit, as the format says. Formats of several lines end in a line break. */
export const pretty = (repo: Repo, c: Commit, o: PrettyOptions): string => {
  const { format, paint } = o;
  const tz = repo.session.envVars.TZ;
  const id = (abbreviate: boolean) => (o.abbrevCommit ?? abbreviate ? repo.short(c.oid, o.length) : c.oid);
  if (/^t?format:/.test(format)) return fillFormat(repo, c, format.slice(format.indexOf(":") + 1), { ...o });
  const names = o.decorate !== "no" && decoration(repo, o.names?.get(c.oid), paint, o.decorate === "full" ? "full" : "short");
  const beside = names ? `${paint("diff.commit", " (")}${names}${paint("diff.commit", ")")}` : "";
  const mark = o.mark ? `${o.mark} ` : "";
  const against = o.from ? ` (from ${o.abbrevCommit ? repo.short(o.from) : o.from})` : "";
  if (format === "oneline") {
    const from = o.reflog ? ` ${o.reflog.selector}: ${o.reflog.entry.message}` : ` ${subjectOf(c.message)}`;
    return paint("diff.commit", mark + id(false) + against) + (o.parents && o.source === "parents" ? o.parents.map((p) => ` ${o.abbrevCommit ? repo.short(p) : p}`).join("") : "") + beside + from;
  }
  if (format === "reference") return fillFormat(repo, c, "%h (%s, %as)", { ...o, date: "short" });
  if (format === "email") return `From ${c.oid} Mon Sep 17 00:00:00 2001\nFrom: ${c.author.name} <${c.author.email}>\nDate: ${formatDate(c.author, "rfc")}\nSubject: [PATCH] ${subjectOf(c.message)}\n\n${bodyOf(c.message)}`;
  let out = `${paint("diff.commit", `commit ${mark}${id(false)}${against}`)}${beside}\n`;
  if (o.reflog) out += `Reflog: ${o.reflog.selector} (${o.reflog.entry.who.name} <${o.reflog.entry.who.email}>)\nReflog message: ${o.reflog.entry.message}\n`;
  if (format === "raw") {
    out += commitBody(c).split("\n\n")[0] + "\n";
    return c.message.trim() ? `${out}\n${indented(c.message)}\n` : out;
  }
  if (c.parents.length > 1) out += `Merge: ${c.parents.map((p) => repo.short(p)).join(" ")}\n`;
  const who = (i: Ident) => `${i.name} <${i.email}>`;
  if (format === "fuller") {
    out += `Author:     ${who(c.author)}\nAuthorDate: ${formatDate(c.author, o.date, tz)}\nCommit:     ${who(c.committer)}\nCommitDate: ${formatDate(c.committer, o.date, tz)}\n`;
  } else {
    out += `Author: ${who(c.author)}\n`;
    if (format === "full") out += `Commit: ${who(c.committer)}\n`;
    if (format === "medium") out += `Date:   ${formatDate(c.author, o.date, tz)}\n`;
  }
  const message = c.message.replace(/^\n+/, "");
  if (message.trim() === "") return out;
  return `${out}\n${indented(format === "short" ? subjectOf(message) : message)}\n`;
};

