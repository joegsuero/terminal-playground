/** Cron schedules: every five minutes, "@hourly". Times are UTC, as in the cluster. */

const NAMED: Record<string, string> = { "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *", "@monthly": "0 0 1 * *", "@weekly": "0 0 * * 0", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *" };
const RANGES: [low: number, high: number, name: string][] = [[0, 59, "minute"], [0, 23, "hour"], [1, 31, "day of month"], [1, 12, "month"], [0, 6, "day of week"]];
const WORDS: Record<string, number> = Object.fromEntries([
  ..."jan feb mar apr may jun jul aug sep oct nov dec".split(" ").map((m, i) => [m, i + 1]),
  ..."sun mon tue wed thu fri sat".split(" ").map((d, i) => [d, i]),
]);

export interface Cron {
  fields: Set<number>[];
  /** Whether the day of the month and the day of the week say "any". */
  anyDay: boolean;
  anyWeekday: boolean;
}

const field = (text: string, low: number, high: number): Set<number> | string => {
  const all = new Set<number>();
  for (const part of text.split(",")) {
    const m = part.toLowerCase().match(/^(\*|\?|(\w+)(?:-(\w+))?)(?:\/(\d+))?$/);
    if (!m) return `failed to parse int from ${part}: strconv.Atoi: parsing "${part}": invalid syntax`;
    const number = (w: string) => (/^\d+$/.test(w) ? Number(w) : WORDS[w] ?? NaN);
    const from = m[2] === undefined ? low : number(m[2]);
    const to = m[2] === undefined ? high : m[3] !== undefined ? number(m[3]) : m[4] !== undefined ? high : from;
    const step = Number(m[4] ?? 1);
    if (Number.isNaN(from) || Number.isNaN(to)) return `failed to parse int from ${part}: strconv.Atoi: parsing "${part}": invalid syntax`;
    if (from < low) return `beginning of range (${from}) below minimum (${low}): ${part}`;
    if (to > high) return `end of range (${to}) above maximum (${high}): ${part}`;
    if (from > to) return `beginning of range (${from}) beyond end of range (${to}): ${part}`;
    if (step === 0) return `step of range should be a positive number: ${part}`;
    for (let n = from; n <= to; n += step) all.add(n);
  }
  return all;
};

/** The schedule, or what is wrong with it. */
export const parseCron = (schedule: string): Cron | string => {
  const text = schedule.startsWith("@") ? NAMED[schedule] : schedule;
  if (!text) return `unrecognized descriptor: ${schedule}`;
  const words = text.trim().split(/\s+/);
  if (words.length !== 5) return `expected exactly 5 fields, found ${words.length}: [${words.join(" ")}]`;
  const fields: Set<number>[] = [];
  for (const [i, [low, high]] of RANGES.entries()) {
    const f = field(words[i], low, high);
    if (typeof f === "string") return f;
    fields.push(f);
  }
  return { fields, anyDay: /^[*?]/.test(words[2]), anyWeekday: /^[*?]/.test(words[4]) };
};

const MINUTE = 60_000;

/** The first time after `after` that the schedule asks for. */
export const nextTime = (cron: Cron, after: number): number | null => {
  const [minutes, hours, days, months, weekdays] = cron.fields;
  let t = (Math.floor(after / MINUTE) + 1) * MINUTE;
  const end = t + 5 * 366 * 24 * 60 * MINUTE;
  while (t < end) {
    const d = new Date(t);
    const day = days.has(d.getUTCDate());
    const weekday = weekdays.has(d.getUTCDay());
    // With both given, either is enough.
    const today = cron.anyDay || cron.anyWeekday ? day && weekday : day || weekday;
    if (!months.has(d.getUTCMonth() + 1) || !today) t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    else if (!hours.has(d.getUTCHours())) t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours() + 1);
    else if (!minutes.has(d.getUTCMinutes())) t += MINUTE;
    else return t;
  }
  return null;
};
