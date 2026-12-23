/**
 * Small terminal helpers shared across commands.
 */

/** Wildcard (glob) pattern matching supporting * and ?. */
export const matchPattern = (pattern: string, text: string): boolean => {
  const regexPattern = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&") // escape regex specials
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${regexPattern}$`).test(text);
};

/** Half a year: what `ls` calls recent. */
const RECENT = (365.2425 / 2) * 86_400_000;

/** Format a date the way `ls -l` does: the time for recent files, the year for the others. */
export const formatDateForLs = (date: Date): string => {
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  const month = months[date.getMonth()];
  const day = date.getDate().toString().padStart(2, " ");
  const year = date.getFullYear();
  const age = Date.now() - date.getTime();

  // A minute of margin: a file from the future is not recent either.
  if (age < RECENT && age > -60_000) {
    const hours = date.getHours().toString().padStart(2, "0");
    const minutes = date.getMinutes().toString().padStart(2, "0");
    return `${month} ${day} ${hours}:${minutes}`;
  }
  return `${month} ${day}  ${year}`;
};

/** Generate a unique-ish id for terminal lines. */
export const generateId = (): string =>
  Date.now().toString(36) + Math.random().toString(36).slice(2);
