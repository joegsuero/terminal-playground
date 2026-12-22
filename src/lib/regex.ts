/** POSIX regular expressions (grep, sed, awk, =~) as JavaScript ones. */

const CLASSES: Record<string, string> = {
  alnum: "a-zA-Z0-9", alpha: "a-zA-Z", digit: "0-9", lower: "a-z", upper: "A-Z",
  space: "\\s", blank: " \\t", punct: "!-\\/:-@\\[-`{-~", xdigit: "0-9a-fA-F", word: "\\w",
};

export interface RegexOptions {
  /** ERE (grep -E, sed -E, awk): ( ) { } + ? | are special without a backslash. */
  extended?: boolean;
  flags?: string;
}

/** Source of the equivalent JavaScript expression. */
export const posixSource = (src: string, extended = false): string => {
  let out = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "[") {
      const m = src.slice(i).match(/^\[(\^?)(\]?(?:\[:\w+:\]|[^\]])*)\]/);
      if (!m) throw new Error("Unmatched [, [^, [:, [., or [=");
      const set = m[2].replace(/\[:(\w+):\]|[\\[\]]/g, (whole, name?: string) => (name ? CLASSES[name] ?? "" : `\\${whole}`));
      out += `[${m[1]}${set}]`;
      i += m[0].length - 1;
    } else if (c === "\\" && i + 1 < src.length) {
      const next = src[++i];
      if ("(){}|+?".includes(next)) out += extended ? `\\${next}` : next;
      else if (next === "<" || next === ">") out += "\\b";
      else out += `\\${next}`;
    } else if (!extended && "(){}|+?".includes(c)) out += `\\${c}`;
    else if (c === "*" && (out === "" || /(^|[^\\])[(|^]$/.test(out))) out += "\\*";
    else if (c === "/") out += "\\/";
    else out += c;
  }
  return out;
};

/** Compile a POSIX expression. Throws an Error whose message grep would print. */
export const posixRegex = (src: string, { extended, flags = "" }: RegexOptions = {}): RegExp => {
  const source = posixSource(src, extended);
  try {
    return new RegExp(source, flags);
  } catch (e) {
    const message = String((e as Error).message);
    if (/group|parenthes|missing \)/i.test(message)) throw new Error("Unmatched ( or \\(");
    if (/repeat|quantifier/i.test(message)) throw new Error("Invalid preceding regular expression");
    throw new Error("Invalid regular expression");
  }
};

export const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
