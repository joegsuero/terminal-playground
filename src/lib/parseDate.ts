/** Dates as people write them: "2026-03-01 10:00", "2 days ago", "next friday", "@1700000000". */
import { DAYS, MONTHS } from "./strftime";

const UNITS: Record<string, "second" | "minute" | "hour" | "day" | "week" | "month" | "year"> = { sec: "second", second: "second", min: "minute", minute: "minute", hour: "hour", day: "day", week: "week", fortnight: "week", month: "month", year: "year" };
const MS = { second: 1000, minute: 60_000, hour: 3_600_000 };
const NAMED: Record<string, number> = { today: 0, now: 0, tomorrow: 1, yesterday: -1 };
const monthOf = (word: string) => MONTHS.findIndex((m) => word.length >= 3 && m.toLowerCase().startsWith(word));
const dayOf = (word: string) => DAYS.findIndex((d) => word.length >= 3 && d.toLowerCase().startsWith(word));

/**
 * Read a date word by word, as `date -d` does: a day, a time, a zone, and steps
 * from there, in any order. A day without a time is its midnight.
 */
export const parseDate = (words: string, now = new Date(), utc = false): Date | null => {
  let rest = words.trim().toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ");
  const seconds = rest.match(/^@(-?\d+(?:\.\d+)?)$/);
  if (seconds) return new Date(Number(seconds[1]) * 1000);
  const local = utc ? new Date(now.getTime() + now.getTimezoneOffset() * 60_000) : now;
  let [year, month, day] = [local.getFullYear(), local.getMonth(), local.getDate()];
  let time: [number, number, number, number] | null = null;
  let dated = false;
  let zone: number | null = utc ? 0 : null;
  let weekday: { day: number; weeks: number } | null = null;
  const steps: { n: number; unit: (typeof UNITS)[string] }[] = [];
  /** Take something off the front of what is left. */
  const eat = (pattern: RegExp): RegExpMatchArray | null => {
    const m = rest.match(pattern);
    if (m) rest = rest.slice(m[0].length).trimStart();
    return m;
  };
  const setDay = (y: number, m: number, d: number) => {
    [year, month, day] = [y, m, d];
    dated = true;
  };
  while (rest !== "") {
    let m: RegExpMatchArray | null;
    if ((m = eat(/^(\d{4})-(\d{1,2})-(\d{1,2})(?=$|[ t])t?/))) setDay(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    else if ((m = eat(/^(\d{4})(\d\d)(\d\d)(?=$| )/))) setDay(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    else if ((m = eat(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=$| )/))) setDay(m[3] ? Number(m[3]) + (m[3].length === 2 ? 2000 : 0) : year, Number(m[1]) - 1, Number(m[2]));
    else if ((m = eat(/^(\d{1,2})(?::(\d\d)(?::(\d\d)(?:\.(\d+))?)?)? ?([ap])\.?m\.?(?=$| )/))) time = [(Number(m[1]) % 12) + (m[5] === "p" ? 12 : 0), Number(m[2] ?? 0), Number(m[3] ?? 0), 0];
    else if ((m = eat(/^(\d{1,2}):(\d\d?)(?::(\d\d?)(?:\.(\d+))?)?/))) time = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0), Number(`0.${m[4] ?? 0}`) * 1000];
    else if (time && (m = eat(/^([-+])(\d\d):?(\d\d)?(?=$| )/))) zone = (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
    else if (eat(/^(z|utc|gmt)(?=$| )/)) zone = 0;
    else if ((m = eat(/^(next|last|this)? ?([a-z]+)(?=$| )/)) || (m = eat(/^([-+]? ?\d+) ?([a-z]+)(?=$| |[-+])/))) {
      const [, before, word] = m;
      const unit = UNITS[word.replace(/s$/, "")];
      const n = before === undefined || before === "next" ? 1 : before === "last" ? -1 : before === "this" ? 0 : Number(before.replace(" ", ""));
      if (unit) steps.push({ n: n * (word.startsWith("fortnight") ? 2 : 1), unit });
      else if (word in NAMED && before === undefined) steps.push({ n: NAMED[word], unit: "day" });
      else if (word === "ago" && steps.length > 0) steps[steps.length - 1].n *= -1;
      else if (monthOf(word) >= 0) {
        // "5 march 2026" or "march 5 2026".
        const first = before && /^\d+$/.test(before) ? Number(before) : null;
        const after = first === null ? eat(/^(\d{1,2})(?=$| )(?!:)/) : null;
        const inYear = eat(/^(\d{4})(?=$| )/);
        setDay(inYear ? Number(inYear[1]) : year, monthOf(word), first ?? Number(after?.[1] ?? 1));
      } else if (dayOf(word) >= 0) weekday = { day: dayOf(word), weeks: before === "next" ? 1 : before === "last" ? -1 : 0 };
      else return null;
    } else if (dated && (m = eat(/^(\d{4})(?=$| )/))) year = Number(m[1]);
    else return null;
  }
  if (month > 11 || month < 0 || day < 1 || day > new Date(year, month + 1, 0).getDate()) return null;
  if (time && (time[0] > 23 || time[1] > 59 || time[2] > 60)) return null;
  const [h, min, s, ms] = time ?? (dated || weekday ? [0, 0, 0, 0] : [local.getHours(), local.getMinutes(), local.getSeconds(), local.getMilliseconds()]);
  const result = new Date(year, month, day, h, min, s, ms);
  if (weekday) {
    // The first one from today on; "next" is the one after today.
    const ahead = (weekday.day - result.getDay() + 7) % 7;
    result.setDate(result.getDate() + ahead + (weekday.weeks < 0 ? -7 : weekday.weeks > 0 && ahead === 0 ? 7 : 0));
  }
  let shift = 0;
  for (const { n, unit } of steps) {
    if (unit === "month") result.setMonth(result.getMonth() + n);
    else if (unit === "year") result.setFullYear(result.getFullYear() + n);
    else if (unit === "day" || unit === "week") result.setDate(result.getDate() + n * (unit === "week" ? 7 : 1));
    else shift += n * MS[unit];
  }
  if (Number.isNaN(result.getTime())) return null;
  const at = zone === null ? result.getTime() : Date.UTC(result.getFullYear(), result.getMonth(), result.getDate(), result.getHours(), result.getMinutes(), result.getSeconds(), result.getMilliseconds()) - zone * 60_000;
  return new Date(at + shift);
};
