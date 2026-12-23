/** Dates: how git prints them, and the loose way it reads them ("2 days ago"). */
import type { Ident } from "./objects";
import { Fatal } from "./errors";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const FULL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const two = (n: number) => String(n).padStart(2, "0");

export const now = () => Math.floor(Date.now() / 1000);

/** The zone of this computer at a time: "+0100". TZ=UTC is the only one a program may ask for. */
export const localZone = (time: number, tz?: string): string => {
  const minutes = tz !== undefined && /^(UTC|GMT)?0?$/.test(tz) ? 0 : -new Date(time * 1000).getTimezoneOffset();
  return `${minutes < 0 ? "-" : "+"}${two(Math.floor(Math.abs(minutes) / 60))}${two(Math.abs(minutes) % 60)}`;
};

const zoneSeconds = (zone: string) => (zone[0] === "-" ? -60 : 60) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5)));

/** The parts of a time in a zone. */
const partsOf = (time: number, zone: string) => {
  const d = new Date((time + zoneSeconds(zone)) * 1000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth(), day: d.getUTCDate(), weekday: d.getUTCDay(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
};

/** "3 days ago", rounded as git does. */
export const relative = (time: number, from = now()): string => {
  if (time > from) return "in the future";
  const ago = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  let diff = from - time;
  if (diff < 90) return ago(diff, "second");
  diff = Math.floor((diff + 30) / 60);
  if (diff < 90) return ago(diff, "minute");
  diff = Math.floor((diff + 30) / 60);
  if (diff < 36) return ago(diff, "hour");
  diff = Math.floor((diff + 12) / 24);
  if (diff < 14) return ago(diff, "day");
  if (diff < 70) return ago(Math.floor((diff + 3) / 7), "week");
  if (diff < 365) return ago(Math.floor((diff + 15) / 30), "month");
  if (diff < 1825) {
    const months = Math.floor((diff * 12 * 2 + 365) / (365 * 2));
    const years = `${Math.floor(months / 12)} year${months < 24 ? "" : "s"}`;
    return months % 12 ? `${years}, ${ago(months % 12, "month")}` : `${years} ago`;
  }
  return ago(Math.floor((diff + 183) / 365), "year");
};

const strftime = (format: string, time: number, zone: string): string => {
  const p = partsOf(time, zone);
  const codes: Record<string, () => string> = {
    Y: () => String(p.year), y: () => two(p.year % 100), m: () => two(p.month + 1), d: () => two(p.day), e: () => String(p.day).padStart(2),
    H: () => two(p.hour), I: () => two(p.hour % 12 || 12), M: () => two(p.minute), S: () => two(p.second), p: () => (p.hour < 12 ? "AM" : "PM"),
    a: () => DAYS[p.weekday], A: () => FULL_DAYS[p.weekday], b: () => MONTHS[p.month], h: () => MONTHS[p.month], B: () => FULL_MONTHS[p.month],
    z: () => zone, Z: () => (zone === "+0000" ? "UTC" : ""), s: () => String(time), n: () => "\n", t: () => "\t", "%": () => "%", u: () => String(p.weekday || 7), w: () => String(p.weekday),
    j: () => String(Math.floor((Date.UTC(p.year, p.month, p.day) - Date.UTC(p.year, 0, 1)) / 86_400_000) + 1).padStart(3, "0"),
    F: () => strftime("%Y-%m-%d", time, zone), T: () => strftime("%H:%M:%S", time, zone), R: () => strftime("%H:%M", time, zone), D: () => strftime("%m/%d/%y", time, zone), c: () => strftime("%a %b %e %H:%M:%S %Y", time, zone), x: () => strftime("%m/%d/%y", time, zone), X: () => strftime("%H:%M:%S", time, zone),
  };
  return format.replace(/%-?(.)/gs, (all, c) => codes[c]?.() ?? all);
};

export const DATE_FORMATS = ["default", "relative", "iso", "iso8601", "iso-strict", "iso8601-strict", "rfc", "rfc2822", "short", "raw", "unix", "human", "local"];

/** A date in one of the formats of --date. */
export const formatDate = ({ time, zone }: Pick<Ident, "time" | "zone">, format = "default", tz?: string): string => {
  if (format.startsWith("format:")) return strftime(format.slice(7), time, zone);
  if (format.startsWith("format-local:")) return strftime(format.slice(13), time, localZone(time, tz));
  if (format.endsWith("-local") || format === "local") {
    const here = { time, zone: localZone(time, tz) };
    // The default format leaves the zone out when it is the reader's own.
    return format === "local" || format === "default-local" ? formatDate(here).replace(/ [-+]\d{4}$/, "") : formatDate(here, format.slice(0, -6));
  }
  const p = partsOf(time, zone);
  const clock = `${two(p.hour)}:${two(p.minute)}:${two(p.second)}`;
  const date = `${p.year}-${two(p.month + 1)}-${two(p.day)}`;
  switch (format) {
    case "default":
      return `${DAYS[p.weekday]} ${MONTHS[p.month]} ${p.day} ${clock} ${p.year} ${zone}`;
    case "relative":
      return relative(time);
    case "iso":
    case "iso8601":
      return `${date} ${clock} ${zone}`;
    case "iso-strict":
    case "iso8601-strict":
      return `${date}T${clock}${zone === "+0000" ? "Z" : `${zone.slice(0, 3)}:${zone.slice(3)}`}`;
    case "rfc":
    case "rfc2822":
      return `${DAYS[p.weekday]}, ${p.day} ${MONTHS[p.month]} ${p.year} ${clock} ${zone}`;
    case "short":
      return date;
    case "raw":
      return `${time} ${zone}`;
    case "unix":
      return String(time);
    case "human": {
      const today = partsOf(now(), localZone(now(), tz));
      if (p.year === today.year && p.month === today.month && p.day === today.day) return relative(time);
      if (p.year === today.year) return `${DAYS[p.weekday]} ${MONTHS[p.month]} ${p.day} ${two(p.hour)}:${two(p.minute)}`;
      return `${MONTHS[p.month]} ${p.day} ${p.year}`;
    }
  }
  throw new Fatal(`unknown date format ${format}`);
};

const UNITS: Record<string, number> = { second: 1, minute: 60, hour: 3600, day: 86_400, week: 604_800 };
const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** An exact date, as commits get in GIT_AUTHOR_DATE or --date. Null when it is not one. */
export const parseDate = (text: string, tz?: string): { time: number; zone: string } | null => {
  const t = text.trim();
  const raw = t.match(/^@?(\d{5,})(?: ([-+]\d{4}))?$/);
  if (raw) return { time: Number(raw[1]), zone: raw[2] ?? (t[0] === "@" ? "+0000" : localZone(Number(raw[1]), tz)) };
  const zoneText = t.match(/(?:\d|\s)(Z|UTC|GMT|[-+]\d{2}:?\d{2})$/);
  const rest = (zoneText ? t.slice(0, -zoneText[1].length) : t).trim();
  const clock = rest.match(/(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*([ap]m))?/i);
  const iso = rest.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  const euro = rest.match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  const us = rest.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  const name = rest.match(new RegExp(`\\b(${MONTHS.join("|")})[a-z]*\\b`, "i"));
  let day: [number, number, number] | null = null;
  if (iso) day = [+iso[1], +iso[2] - 1, +iso[3]];
  else if (euro) day = [+euro[3], +euro[2] - 1, +euro[1]];
  else if (us) day = [+us[3], +us[1] - 1, +us[2]];
  else if (name) {
    const numbers = [...rest.replace(clock?.[0] ?? "", " ").matchAll(/\d+/g)].map((m) => Number(m[0]));
    const year = numbers.find((n) => n > 1900) ?? new Date().getFullYear();
    const date = numbers.find((n) => n >= 1 && n <= 31);
    if (date !== undefined) day = [year, MONTHS.findIndex((m) => m.toLowerCase() === name[1].toLowerCase()), date];
  }
  if (!day) return null;
  const today = new Date();
  let hour = clock ? Number(clock[1]) : today.getHours();
  if (clock?.[4]) hour = (hour % 12) + (/p/i.test(clock[4]) ? 12 : 0);
  const [minute, second] = clock ? [Number(clock[2]), Number(clock[3] ?? 0)] : [today.getMinutes(), today.getSeconds()];
  const asUtc = Date.UTC(day[0], day[1], day[2], hour, minute, second) / 1000;
  const here = new Date(day[0], day[1], day[2], hour, minute, second).getTime() / 1000;
  const zone = zoneText ? (/^[A-Z]/.test(zoneText[1]) ? "+0000" : zoneText[1].replace(":", "")) : localZone(here, tz);
  return { time: asUtc - zoneSeconds(zone), zone };
};

/** A date written by a person: "yesterday", "2 weeks ago", "last friday", "10am". What it does not know is now, as in git. */
export const approxDate = (text: string, tz?: string): number => {
  const exact = parseDate(text, tz);
  if (exact) return exact.time;
  let at = now();
  let amount: number | undefined;
  const midday = (hour: number) => {
    const zone = zoneSeconds(localZone(at, tz));
    const day = Math.floor((at + zone) / 86_400) * 86_400;
    const then = day + hour * 3600 - zone;
    at = then > at ? then - 86_400 : then;
  };
  for (const word of text.toLowerCase().split(/[\s.,_]+/).filter(Boolean)) {
    const clock = word.match(/^(\d{1,2})(?::(\d{2}))?(am|pm)?$/);
    const unit = word.replace(/s$/, "");
    const weekday = FULL_DAYS.findIndex((d) => word.length >= 3 && d.toLowerCase().startsWith(word));
    if (clock && (clock[2] || clock[3])) {
      const zone = zoneSeconds(localZone(at, tz));
      const hour = clock[3] ? (Number(clock[1]) % 12) + (clock[3] === "pm" ? 12 : 0) : Number(clock[1]);
      at = Math.floor((at + zone) / 86_400) * 86_400 + hour * 3600 + Number(clock[2] ?? 0) * 60 - zone;
    } else if (/^\d+$/.test(word)) amount = Number(word);
    else if (NUMBERS.includes(word)) amount = NUMBERS.indexOf(word);
    else if (word === "last" || word === "a" || word === "an") amount = 1;
    else if (word === "yesterday") at -= 86_400;
    else if (word === "noon") midday(12);
    else if (word === "midnight") midday(0);
    else if (word === "tea") midday(17);
    else if (UNITS[unit]) {
      at -= (amount ?? 0) * UNITS[unit];
      amount = undefined;
    } else if (unit === "month" || unit === "year") {
      const d = new Date(at * 1000);
      d.setMonth(d.getMonth() - (amount ?? 0) * (unit === "year" ? 12 : 1));
      at = Math.floor(d.getTime() / 1000);
      amount = undefined;
    } else if (weekday >= 0) {
      const diff = (new Date(at * 1000).getDay() - weekday + 7) % 7 || 7;
      at -= (diff + 7 * Math.max(0, (amount ?? 1) - 1)) * 86_400;
      amount = undefined;
    }
  }
  return at;
};
