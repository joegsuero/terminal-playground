/** Times as systemd writes them. */
import { strftime } from "./strftime";

/** "2h 3min", "1min 4s ago" as systemd says how long something took. */
export const span = (ms: number, exact = false): string => {
  const s = ms / 1000;
  if (s < 60) return s < 1 && exact ? `${Math.round(ms)}ms` : exact ? `${s.toFixed(3)}s` : `${Math.floor(s)}s`;
  const [m, h, d] = [Math.floor(s / 60), Math.floor(s / 3600), Math.floor(s / 86_400)];
  const rest = exact ? `${(s % 60).toFixed(3)}s` : `${Math.floor(s % 60)}s`;
  if (m < 60) return exact || m < 5 ? `${m}min ${rest}` : `${m}min`;
  if (h < 24) return `${h}h ${m % 60}min${exact ? ` ${rest}` : ""}`;
  return d === 1 ? `1 day ${h % 24}h` : `${d} days`;
};

/** Tue 2026-12-22 18:34:24 UTC */
export const stamp = (at: number) => strftime("%a %F %T %Z", new Date(at));
