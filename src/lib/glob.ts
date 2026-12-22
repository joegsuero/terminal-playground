/** Shell patterns (*, ?, [abc], [!a-z], [[:digit:]]) as regular expressions. */

const CLASSES: Record<string, string> = {
  alnum: "a-zA-Z0-9", alpha: "a-zA-Z", digit: "0-9", lower: "a-z", upper: "A-Z",
  space: "\\s", punct: "!-\\/:-@\\[-`{-~", xdigit: "0-9a-fA-F", blank: " \\t",
};

/** Make text match itself: what quoting does to a pattern. */
export const escapeGlob = (text: string) => text.replace(/[\\*?[\]()|]/g, "\\$&");
export const unescapeGlob = (pattern: string) => pattern.replace(/\\(.)/gs, "$1");

/** Whether the pattern has anything to match besides itself. */
export const hasGlob = (pattern: string) => /[*?]|\[.+\]|[+@!]\(/s.test(pattern.replace(/\\./gs, ""));

/** What each sign before (a|b) means. "!" is apart: it matches what the list does not. */
const REPEATS: Record<string, string> = { "?": "?", "*": "*", "+": "+", "@": "" };

/** The options of a list like (a|b*), from just after its "(", and where it ends. */
const alternatives = (pattern: string, from: number): { list: string[]; end: number } | null => {
  const list: string[] = [];
  let depth = 0;
  let start = from;
  for (let i = from; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") i++;
    else if (c === "(") depth++;
    else if (c === ")" && depth-- === 0) return { list: [...list, pattern.slice(start, i)], end: i };
    else if (c === "|" && depth === 0) {
      list.push(pattern.slice(start, i));
      start = i + 1;
    }
  }
  return null;
};

/** Source of a regular expression equivalent to the pattern, without anchors. */
export const globSource = (pattern: string, greedy = true): string => {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    const group = pattern[i + 1] === "(" && (c === "!" || c in REPEATS) ? alternatives(pattern, i + 2) : null;
    if (group) {
      const options = group.list.map((p) => globSource(p, greedy)).join("|");
      i = group.end;
      // Anything but the list: what follows has to match after it.
      if (c === "!") out += `(?:(?!(?:${options})${globSource(pattern.slice(i + 1), greedy)}$)[\\s\\S]*?)`;
      else out += `(?:${options})${REPEATS[c]}${greedy || !REPEATS[c] ? "" : "?"}`;
    } else if (c === "\\" && i + 1 < pattern.length) out += pattern[++i].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    else if (c === "*") out += greedy ? "[\\s\\S]*" : "[\\s\\S]*?";
    else if (c === "?") out += "[\\s\\S]";
    else if (c === "[") {
      const m = pattern.slice(i).match(/^\[([!^]?)(\]?(?:\[:\w+:\]|\\.|[^\]])*)\]/s);
      if (!m) {
        out += "\\[";
        continue;
      }
      const set = m[2]
        .replace(/\[:(\w+):\]/g, (whole, name: string) => (CLASSES[name] ? `\u0001${name}\u0002` : whole))
        .replace(/\\(.)/g, "$1")
        .replace(/[\\\][^]/g, "\\$&")
        // eslint-disable-next-line no-control-regex
        .replace(/\u0001(\w+)\u0002/g, (_, name: string) => CLASSES[name]);
      out += `[${m[1] ? "^" : ""}${set}]`;
      i += m[0].length - 1;
    } else out += c.replace(/[.+^${}()|[\]\\/]/g, "\\$&");
  }
  return out;
};

export const globRegex = (pattern: string, flags = "") => new RegExp(`^${globSource(pattern)}$`, flags);
