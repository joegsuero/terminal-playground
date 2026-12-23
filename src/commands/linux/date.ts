import { Command } from "@/types/types";
import { err, lines } from "./util";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const two = (n: number) => String(n).padStart(2, "0");

const zone = (d: Date) => {
  const offset = -d.getTimezoneOffset();
  return `${offset < 0 ? "-" : "+"}${two(Math.floor(Math.abs(offset) / 60))}${two(Math.abs(offset) % 60)}`;
};
const zoneName = (d: Date) => (d.getTimezoneOffset() === 0 ? "UTC" : zone(d).slice(0, 3));

/** Fill a +FORMAT. */
const strftime = (template: string, d: Date): string => {
  const hour12 = d.getHours() % 12 || 12;
  const yearDay = Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 1)) / 86_400_000) + 1;
  const table: Record<string, () => string> = {
    Y: () => String(d.getFullYear()), y: () => two(d.getFullYear() % 100), m: () => two(d.getMonth() + 1), d: () => two(d.getDate()),
    e: () => String(d.getDate()).padStart(2), H: () => two(d.getHours()), I: () => two(hour12), M: () => two(d.getMinutes()), S: () => two(d.getSeconds()),
    N: () => String(d.getMilliseconds()).padStart(3, "0") + "000000", p: () => (d.getHours() < 12 ? "AM" : "PM"),
    A: () => DAYS[d.getDay()], a: () => DAYS[d.getDay()].slice(0, 3), B: () => MONTHS[d.getMonth()], b: () => MONTHS[d.getMonth()].slice(0, 3),
    h: () => MONTHS[d.getMonth()].slice(0, 3), j: () => String(yearDay).padStart(3, "0"), u: () => String(d.getDay() || 7), w: () => String(d.getDay()),
    s: () => String(Math.floor(d.getTime() / 1000)), z: () => zone(d), Z: () => zoneName(d), n: () => "\n", t: () => "\t", "%": () => "%",
    F: () => strftime("%Y-%m-%d", d), T: () => strftime("%H:%M:%S", d), R: () => strftime("%H:%M", d), D: () => strftime("%m/%d/%y", d),
    c: () => strftime("%a %b %e %H:%M:%S %Y", d), x: () => strftime("%m/%d/%y", d), X: () => strftime("%H:%M:%S", d),
  };
  return template.replace(/%-?([A-Za-z%])/g, (whole, c: string) => {
    const value = table[c]?.();
    return value === undefined ? whole : whole[1] === "-" ? value.replace(/^[0 ]+(?=.)/, "") : value;
  });
};

/** What -d understands: ISO dates, @seconds, today, "2 days ago", "next week"... */
const parseDate = (words: string): Date | null => {
  const now = new Date();
  if (/^@\d+$/.test(words)) return new Date(Number(words.slice(1)) * 1000);
  const shift = words.trim().toLowerCase().match(/^(?:([-+]?\d+)|next|last)\s*(second|sec|minute|min|hour|day|week|month|year)s?(\s+ago)?$/);
  if (shift) {
    const n = (shift[1] ? Number(shift[1]) : words.trim().toLowerCase().startsWith("last") ? -1 : 1) * (shift[3] ? -1 : 1);
    const unit = shift[2];
    if (unit === "month") now.setMonth(now.getMonth() + n);
    else if (unit === "year") now.setFullYear(now.getFullYear() + n);
    else if (unit === "day" || unit === "week") now.setDate(now.getDate() + n * (unit === "week" ? 7 : 1));
    else now.setTime(now.getTime() + n * { second: 1, sec: 1, minute: 60, min: 60, hour: 3600 }[unit as "sec"] * 1000);
    return now;
  }
  const day = { now: 0, today: 0, tomorrow: 1, yesterday: -1 }[words.trim().toLowerCase()];
  if (day !== undefined) {
    now.setDate(now.getDate() + day);
    return now;
  }
  // A date alone is midnight here, not in UTC.
  const parsed = new Date(/^\d{4}-\d\d-\d\d$/.test(words) ? `${words}T00:00:00` : words);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

export const date: Command = {
  name: "date",
  description: "Print the date and time",
  execute: (args) => {
    let when: Date | null = new Date();
    let template = "%a %b %e %H:%M:%S %Z %Y";
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a.startsWith("+")) template = a.slice(1);
      else if (a === "-d" || a.startsWith("--date=")) {
        const words = a === "-d" ? args[++i] ?? "" : a.slice(7);
        when = parseDate(words);
        if (!when) return [err(`date: invalid date '${words}'`)];
      } else if (a === "-I" || a === "--iso-8601") template = "%F";
      else if (a === "-R") template = "%a, %d %b %Y %H:%M:%S %z";
      else if (a === "-u" || a === "--utc") {
        when = new Date(when.getTime() + when.getTimezoneOffset() * 60_000);
        template = template.replace("%Z", "UTC");
      } else return [err(a.startsWith("-") ? `date: invalid option -- '${a.replace(/^-+/, "")}'\nTry 'date --help' for more information.` : `date: invalid date '${a}'`)];
    }
    return lines([strftime(template, when)]);
  },
};
