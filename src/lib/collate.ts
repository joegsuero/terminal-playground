/** The order of names and lines: that of the language, or that of the bytes with LC_ALL=C. */

/** The part of a session that says which. */
interface Locale {
  envVars: Record<string, string>;
}
type Compare = (a: string, b: string) => number;

/** Whether text goes by its bytes: capitals first, then the rest. A system that was told no language does. */
const isPlain = ({ envVars }: Locale): boolean => /^(C|POSIX|)(\.|$)/.test(envVars.LC_ALL || envVars.LC_COLLATE || envVars.LANG || "");

/** By code point, which is the order of the bytes in UTF-8. */
const byBytes: Compare = (a, b) => {
  const [x, y] = [[...a], [...b]];
  const i = x.findIndex((c, n) => c !== y[n]);
  if (i === -1) return x.length - y.length;
  return i < y.length ? x[i].codePointAt(0)! - y[i].codePointAt(0)! : 1;
};

/** Like a UTF-8 locale: letters first by themselves, then by case. */
const byText: Compare = (a, b) => {
  const plain = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, "");
  return plain(a).localeCompare(plain(b), "en") || a.localeCompare(b, "en");
};

/** How `ls`, `*` and `tree` compare two names. */
export const byName = (session: Locale): Compare => (isPlain(session) ? byBytes : (a, b) => a.localeCompare(b));
/** How `sort`, `comm` and `join` compare two lines. */
export const byLine = (session: Locale): Compare => (isPlain(session) ? byBytes : byText);
