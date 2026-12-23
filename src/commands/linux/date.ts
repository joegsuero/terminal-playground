import { parseDate } from "@/lib/parseDate";
import { strftime } from "@/lib/strftime";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { badFlag, err, lines, linesOf, parseFlags } from "./util";

const ISO: Record<string, string> = { hours: "%FT%H%:z", minutes: "%FT%R%:z", date: "%F", seconds: "%FT%T%:z", ns: "%FT%T,%N%:z" };
const RFC_3339: Record<string, string> = { date: "%F", seconds: "%F %T%:z", ns: "%F %T.%N%:z" };

export const date: Command = {
  name: "date",
  description: "Print the date and time",
  execute: (args, session: ShellSession) => {
    // -I takes its value glued to it, or none.
    const words = args.map((a) => a.replace(/^-I(\w*)$/, (_, kind) => `--iso-8601=${kind || "date"}`).replace(/^--iso-8601$/, "--iso-8601=date"));
    const f = parseFlags(words, { bool: "uR", value: "drsf", long: ["utc", "universal", "rfc-email"], longValue: ["date", "reference", "set", "iso-8601", "rfc-3339", "file"] });
    const hint = "\nTry 'date --help' for more information.";
    if (f.unknown) return [badFlag("date", f.unknown)];
    if (f.lacks) return [err(`date: option requires an argument -- '${f.lacks}'${hint}`)];
    const utc = f.has("u", "utc", "universal") || /^(UTC|GMT)?0?$/.test(session.envVars.TZ ?? "local");
    const place = !utc && session.envVars.TZ ? session.envVars.TZ : utc;
    const template = f.operands.find((o) => o.startsWith("+"));
    const extra = f.operands.find((o) => o !== template);
    if (extra !== undefined) return [err(/^\d{8}/.test(extra) && !template ? "date: cannot set date: Operation not permitted" : `date: ${template ? `extra operand ‘${extra}’${hint}` : `invalid date ‘${extra}’`}`)];
    if (f.has("s", "set")) return [err(session.user.uid === 0 ? "date: the playground does not change its clock" : "date: cannot set date: Operation not permitted")];
    for (const [flag, kinds] of [["iso-8601", ISO], ["rfc-3339", RFC_3339]] as const) {
      const kind = f.get(flag);
      if (kind !== undefined && !Object.keys(kinds).some((k) => k.startsWith(kind))) return [err(`date: invalid argument ‘${kind}’ for ‘--${flag}’\nValid arguments are:\n${Object.keys(kinds).map((k) => `  - ‘${k}’`).join("\n")}${hint}`)];
    }
    const named = (kinds: Record<string, string>, kind: string | undefined) => (kind === undefined ? undefined : kinds[Object.keys(kinds).find((k) => k.startsWith(kind))!]);
    const format = template?.slice(1) ?? named(ISO, f.get("iso-8601")) ?? named(RFC_3339, f.get("rfc-3339")) ?? (f.has("R", "rfc-email") ? "%a, %d %b %Y %H:%M:%S %z" : "%a %b %e %H:%M:%S %Z %Y");

    const other = f.get("r", "reference");
    if (other !== undefined) {
      const item = session.getFile(other);
      return item ? lines([strftime(format, item.modified, place)]) : [err(`date: ${other}: ${session.whyMissing(other)}`)];
    }
    const file = f.get("f", "file");
    let asked = [f.get("d", "date")];
    if (file !== undefined) {
      const found = session.readForRedirect(file);
      if ("error" in found) return [err(`date: ${file}: ${found.error}`)];
      asked = linesOf(found.content);
    }
    return asked.flatMap((text) => {
      const when = text === undefined ? new Date() : parseDate(text, new Date(), utc);
      return when ? lines([strftime(format, when, place)]) : [err(`date: invalid date ‘${text}’`)];
    });
  },
};
