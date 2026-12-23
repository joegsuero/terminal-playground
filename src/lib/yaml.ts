/** The YAML people write in Compose files and Kubernetes manifests: maps, lists, text blocks, anchors, [a, b] and {a: b}. */

export type Yaml = string | number | boolean | null | Yaml[] | { [key: string]: Yaml };

export class YamlError extends Error {
  constructor(line: number, problem: string) {
    super(`yaml: line ${line}: ${problem}`);
  }
}

export const isMap = (v: unknown): v is { [key: string]: Yaml } => typeof v === "object" && v !== null && !Array.isArray(v);

const KEY = /^("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^\s"'[\]{},&*!|>%@`#-][^#]*?|-[^\s#][^#]*?)\s*:(?=\s|$)\s*(.*)$/;

/** Without the comment at its end. A # inside quotes, or glued to a word, is text. */
const withoutComment = (text: string): string => {
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = "";
    } else if ((c === '"' || c === "'") && (i === 0 || /[\s[{,:]/.test(text[i - 1]))) quote = c;
    else if (c === "#" && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trimEnd();
  }
  return text.trimEnd();
};

const plain = (text: string): Yaml => {
  if (text === "" || text === "~" || /^null$/i.test(text)) return null;
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === "true";
  if (/^[-+]?(0|[1-9]\d*)$/.test(text) || /^[-+]?\d+\.\d+$/.test(text)) return Number(text);
  return text;
};

/** The older rules, which Kubernetes keeps: `yes` is true, and 0644 is a number in base 8. */
const plain11 = (text: string): Yaml => {
  if (/^(yes|on|no|off)$/i.test(text)) return /^(yes|on)$/i.test(text);
  if (/^[-+]?0o?[0-7]+$/.test(text)) return parseInt(text.replace("o", ""), 8);
  return /^[-+]?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?$/i.test(text) ? Number(text) : plain(text);
};
type Plain = typeof plain;

const unquote = (text: string): string =>
  text.startsWith("'")
    ? text.slice(1, -1).replace(/''/g, "'")
    : text.slice(1, -1).replace(/\\(u[0-9a-f]{4}|.)/gi, (_, c: string) => (/^u./i.test(c) ? String.fromCharCode(parseInt(c.slice(1), 16)) : { n: "\n", t: "\t", r: "\r", "0": "\0", e: "\x1b" }[c] ?? c));

class Reader {
  private at = 0;
  private readonly anchors = new Map<string, Yaml>();
  constructor(
    private readonly lines: string[],
    private readonly plain: Plain
  ) {}

  /** The next line that says something. */
  private peek(): { indent: number; text: string; n: number } | null {
    for (; this.at < this.lines.length; this.at++) {
      const line = this.lines[this.at];
      const text = withoutComment(line.trimStart());
      if (text === "" || (this.at === 0 && text === "---")) continue;
      if (/^ *\t/.test(line)) throw new YamlError(this.at + 1, "found character that cannot start any token");
      return { indent: line.length - line.trimStart().length, text, n: this.at + 1 };
    }
    return null;
  }

  document(): Yaml {
    const first = this.peek();
    if (!first) return null;
    const value = this.block(first.indent);
    const rest = this.peek();
    if (rest) throw new YamlError(rest.n, "did not find expected key");
    return value;
  }

  private block(indent: number): Yaml {
    const { text, n } = this.peek()!;
    if (/^-(\s|$)/.test(text)) return this.list(indent);
    if (KEY.test(text)) return this.map(indent);
    this.at++;
    return this.value(text, n, indent - 1);
  }

  private list(indent: number): Yaml[] {
    const items: Yaml[] = [];
    for (let next = this.peek(); next && next.indent >= indent; next = this.peek()) {
      const m = next.text.match(/^-(\s+|$)/);
      // The list stood under its key with no extra spaces, and this is the next key.
      if (next.indent === indent && !m) break;
      if (!m || next.indent > indent) throw new YamlError(next.n, "did not find expected '-' indicator");
      const rest = next.text.slice(m[0].length);
      if (rest === "") {
        this.at++;
        const child = this.peek();
        items.push(child && child.indent > indent ? this.block(child.indent) : null);
        continue;
      }
      // What follows the dash is a block of its own, that starts where it stands.
      const start = indent + m[0].length;
      this.lines[this.at] = " ".repeat(start) + this.lines[this.at].slice(start);
      items.push(this.block(start));
    }
    return items;
  }

  private map(indent: number): Yaml {
    const map: { [key: string]: Yaml } = {};
    const seen = new Map<string, number>();
    const merged: Yaml[] = [];
    for (let next = this.peek(); next && next.indent >= indent; next = this.peek()) {
      if (next.indent > indent) throw new YamlError(next.n, KEY.test(next.text) ? "mapping values are not allowed in this context" : "did not find expected key");
      if (/^-(\s|$)/.test(next.text)) throw new YamlError(next.n, "did not find expected key");
      const m = next.text.match(KEY);
      if (!m) throw new YamlError(next.n + 1, "could not find expected ':'");
      const key = /^["']/.test(m[1]) ? unquote(m[1]) : m[1];
      if (seen.has(key)) throw new YamlError(next.n, `mapping key "${key}" already defined at line ${seen.get(key)}`);
      seen.set(key, next.n);
      this.at++;
      const value = this.value(m[2], next.n, indent, true);
      if (key === "<<") merged.push(...(Array.isArray(value) ? value : [value]));
      else map[key] = value;
    }
    return merged.reduce<{ [key: string]: Yaml }>((all, m) => ({ ...(isMap(m) ? m : {}), ...all }), map);
  }

  /** What stands after "key:" or "- ", with the lines that belong to it. */
  private value(text: string, n: number, indent: number, inMap = false): Yaml {
    const anchor = text.match(/^&(\S+)\s*(.*)$/s);
    if (anchor) {
      const value = this.value(anchor[2], n, indent, inMap);
      this.anchors.set(anchor[1], value);
      return value;
    }
    if (text.startsWith("*")) {
      if (!this.anchors.has(text.slice(1))) throw new YamlError(n, `unknown anchor '${text.slice(1)}' referenced`);
      return this.anchors.get(text.slice(1))!;
    }
    if (/^[|>][-+]?$/.test(text)) return this.textBlock(text, indent);
    if (text === "") {
      const child = this.peek();
      // A list may stand right under its key, with no extra spaces.
      if (child && (child.indent > indent || (inMap && child.indent === indent && /^-(\s|$)/.test(child.text)))) return this.block(child.indent);
      return null;
    }
    // Quotes, brackets and long sentences can go on in the next lines.
    for (let next = this.peek(); next && next.indent > indent && !KEY.test(text); next = this.peek()) {
      if (!/^[[{"']/.test(text) && KEY.test(next.text)) throw new YamlError(next.n, "mapping values are not allowed in this context");
      text += ` ${next.text}`;
      this.at++;
    }
    if (/^[^"'[{].*:\s/.test(text)) throw new YamlError(n, "mapping values are not allowed in this context");
    const flow = new Flow(text, n, this.anchors, this.plain);
    return flow.whole();
  }

  private textBlock(style: string, indent: number): string {
    const kept: string[] = [];
    let own = -1;
    for (; this.at < this.lines.length; this.at++) {
      const line = this.lines[this.at];
      const spaces = line.length - line.trimStart().length;
      if (line.trim() !== "") {
        if (spaces <= indent) break;
        if (own === -1) own = spaces;
      }
      kept.push(line.slice(Math.max(own, 0)));
    }
    const text = kept.join("\n").replace(/\n+$/, "");
    const folded = style[0] === ">" ? text.replace(/([^\n])\n(?=[^\n\s])/g, "$1 ").replace(/\n\n/g, "\n") : text;
    return style.endsWith("-") ? folded : `${folded}\n`;
  }
}

/** A value on one line. */
class Flow {
  private at = 0;
  constructor(
    private readonly text: string,
    private readonly n: number,
    private readonly anchors: Map<string, Yaml>,
    private readonly plain: Plain
  ) {}

  whole(): Yaml {
    if (!/^[[{"']/.test(this.text)) return this.plain(this.text);
    const value = this.next("");
    if (this.text.slice(this.at).trim() !== "") throw new YamlError(this.n, "did not find expected key");
    return value;
  }

  private skip() {
    while (/\s/.test(this.text[this.at] ?? "")) this.at++;
  }

  private next(ends: string): Yaml {
    this.skip();
    const c = this.text[this.at];
    if (c === '"' || c === "'") {
      const m = this.text.slice(this.at).match(c === '"' ? /^"(?:\\.|[^"\\])*"/s : /^'(?:''|[^'])*'/s);
      if (!m) throw new YamlError(this.n, "found unexpected end of stream");
      this.at += m[0].length;
      return unquote(m[0]);
    }
    if (c === "[") return this.items("]", [] as Yaml[], (list) => list.push(this.next(",]")));
    if (c === "{") {
      return this.items("}", {} as { [key: string]: Yaml }, (map) => {
        const key = String(this.next(":,}"));
        this.skip();
        if (this.text[this.at] === ":") this.at++;
        else return void (map[key] = null);
        this.skip();
        map[key] = /[,}]/.test(this.text[this.at] ?? "") ? null : this.next(",}");
      });
    }
    const start = this.at;
    while (this.at < this.text.length && !(ends.includes(this.text[this.at]) && (this.text[this.at] !== ":" || /\s|^$/.test(this.text[this.at + 1] ?? "")))) this.at++;
    const word = this.text.slice(start, this.at).trim();
    return word.startsWith("*") ? this.anchors.get(word.slice(1)) ?? null : this.plain(word);
  }

  private items<T>(end: string, all: T, add: (all: T) => void): T {
    this.at++;
    for (;;) {
      this.skip();
      if (this.at >= this.text.length) throw new YamlError(this.n, `did not find expected ',' or '${end}'`);
      if (this.text[this.at] === end) {
        this.at++;
        return all;
      }
      add(all);
      this.skip();
      if (this.text[this.at] === ",") this.at++;
      else if (this.text[this.at] !== end) throw new YamlError(this.n, `did not find expected ',' or '${end}'`);
    }
  }
}

const read = (text: string, how: Plain) => new Reader(text.split("\n"), how).document();

export const parseYaml = (text: string): Yaml => read(text.replace(/\r/g, ""), plain);

/** A manifest: several documents with `---` between them, read with the older rules. Empty ones are left out. */
export const parseManifest = (text: string): Yaml[] =>
  text.replace(/\r/g, "").split(/^---(?:[ \t].*)?$/m).map((part) => read(part, plain11)).filter((v) => v !== null);

type Scalar = Exclude<Yaml, object>;

export interface YamlStyle {
  /** As Go writes it: lists right under their key, text of several lines as a block, and simple quotes where they are enough. */
  go?: boolean;
}

const RESERVED = /^[\s\-?:,[\]{}#&*!|>'"%@`]|:\s|:$|\s#|\s$|\n/;

const scalar = (v: Scalar | null, { go }: YamlStyle): string => {
  if (typeof v !== "string") return String(v);
  if (!go) return v === "" || plain(v) !== v || RESERVED.test(v) ? JSON.stringify(v) : v;
  // What would be read as something else gets double quotes; what would not be read at all, simple ones.
  if (v === "" || plain11(v) !== v || /[\n\t\p{Cc}]/u.test(v) || /^\d{4}-\d\d-\d\d/.test(v)) return JSON.stringify(v);
  return RESERVED.test(v) && !/^[-?:][^\s]/.test(v) ? `'${v.replace(/'/g, "''")}'` : v;
};

export const toYaml = (value: Yaml, indent = "", style: YamlStyle = {}): string => {
  const inside = (v: Yaml, lead: string) => {
    if (style.go && typeof v === "string" && v.includes("\n") && !/^\s|[^\S\n]\n/.test(v)) {
      const mark = !v.endsWith("\n") ? "-" : /\n\n$/.test(v) || v === "\n" ? "+" : "";
      return ` |${mark}\n${v.replace(/\n$/, "").split("\n").map((l) => (l ? lead + l : l)).join("\n")}\n`;
    }
    if (typeof v !== "object" || v === null) return ` ${scalar(v as Scalar, style)}\n`;
    if (Object.keys(v).length === 0) return Array.isArray(v) ? " []\n" : " {}\n";
    return `\n${toYaml(v, lead, style)}`;
  };
  if (Array.isArray(value)) return value.map((v) => (isMap(v) && Object.keys(v).length > 0 ? `${indent}- ${toYaml(v, `${indent}  `, style).trimStart()}` : `${indent}-${inside(v, `${indent}  `)}`)).join("");
  if (isMap(value)) return Object.entries(value).map(([k, v]) => `${indent}${scalar(k, style)}:${inside(v, style.go && Array.isArray(v) ? indent : `${indent}  `)}`).join("");
  return `${indent}${scalar(value as Scalar, style)}\n`;
};
