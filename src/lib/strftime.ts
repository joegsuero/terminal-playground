/** Dates in words, the way C, `date` and jq write them. */

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const two = (n: number) => String(n).padStart(2, "0");
const DAY = 86_400_000;

/** "+0200": how far a moment is from UTC here. */
export const zone = (d: Date, colon = "") => {
  const offset = -d.getTimezoneOffset();
  return `${offset < 0 ? "-" : "+"}${two(Math.floor(Math.abs(offset) / 60))}${colon}${two(Math.abs(offset) % 60)}`;
};
const zoneName = (d: Date) => (d.getTimezoneOffset() === 0 ? "UTC" : zone(d).slice(0, 3));

/** The same clock reading as in UTC, on a date of this time zone. */
const asUtc = (d: Date) => new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());

/** Year and number of the ISO week: it belongs to the year its Thursday is in. */
const isoWeek = (d: Date): [year: number, week: number] => {
  const thursday = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + 4 - (d.getDay() || 7)));
  const year = thursday.getUTCFullYear();
  return [year, Math.ceil(((thursday.getTime() - Date.UTC(year, 0, 1)) / DAY + 1) / 7)];
};

/** What fills a number up to its width, and the flag that changes it. */
const PAD: Record<string, string> = { "-": "", _: " ", "0": "0" };

/** Fill a format: %Y-%m-%d. */
export const strftime = (template: string, when: Date, utc = false): string => {
  const d = utc ? asUtc(when) : when;
  const hour12 = d.getHours() % 12 || 12;
  const yearDay = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 1)) / DAY) + 1;
  const again = (t: string) => strftime(t, when, utc);
  const nanoseconds = String(d.getMilliseconds()).padStart(3, "0") + "000000";
  const table: Record<string, () => string> = {
    Y: () => String(d.getFullYear()), C: () => two(Math.floor(d.getFullYear() / 100)), y: () => two(d.getFullYear() % 100), m: () => two(d.getMonth() + 1), d: () => two(d.getDate()),
    e: () => String(d.getDate()).padStart(2), H: () => two(d.getHours()), k: () => String(d.getHours()).padStart(2), I: () => two(hour12), l: () => String(hour12).padStart(2), M: () => two(d.getMinutes()), S: () => two(d.getSeconds()),
    N: () => nanoseconds, p: () => (d.getHours() < 12 ? "AM" : "PM"), P: () => (d.getHours() < 12 ? "am" : "pm"),
    A: () => DAYS[d.getDay()], a: () => DAYS[d.getDay()].slice(0, 3), B: () => MONTHS[d.getMonth()], b: () => MONTHS[d.getMonth()].slice(0, 3),
    h: () => MONTHS[d.getMonth()].slice(0, 3), j: () => String(yearDay).padStart(3, "0"), u: () => String(d.getDay() || 7), w: () => String(d.getDay()), q: () => String(Math.floor(d.getMonth() / 3) + 1),
    s: () => String(Math.floor(when.getTime() / 1000)), z: () => (utc ? "+0000" : zone(d)), Z: () => (utc ? "UTC" : zoneName(d)), n: () => "\n", t: () => "\t", "%": () => "%",
    V: () => two(isoWeek(d)[1]), G: () => String(isoWeek(d)[0]), g: () => two(isoWeek(d)[0] % 100), U: () => two(Math.floor((yearDay + 6 - d.getDay()) / 7)), W: () => two(Math.floor((yearDay + 6 - ((d.getDay() + 6) % 7)) / 7)),
    F: () => again("%Y-%m-%d"), T: () => again("%H:%M:%S"), R: () => again("%H:%M"), D: () => again("%m/%d/%y"), r: () => again("%I:%M:%S %p"),
    c: () => again("%a %b %e %H:%M:%S %Y"), x: () => again("%m/%d/%y"), X: () => again("%H:%M:%S"),
  };
  return template.replace(/%(:z|([-_0^#]?)(\d*)([A-Za-z%]))/g, (whole, all: string, flag: string, width: string, c: string) => {
    if (all === ":z") return utc ? "+00:00" : zone(d, ":");
    const value = table[c]?.();
    if (value === undefined) return whole;
    // %3N: the first three digits.
    if (c === "N" && width) return value.slice(0, Number(width));
    if (flag === "^") return value.toUpperCase();
    if (flag in PAD && /^[\d ]+$/.test(value)) {
      const bare = value.replace(/^[0 ]+(?=.)/, "");
      return bare.padStart(Number(width) || (flag === "-" ? 0 : value.length), PAD[flag] || " ");
    }
    return width ? value.padStart(Number(width), "0") : value;
  });
};
