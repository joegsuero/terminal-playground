/**
 * How psql draws a table: src/fe_utils/print.c of PostgreSQL, as far as it is
 * used here. Everything is compared with the real one in psql.test.ts.
 */
import { widthOf } from "../screen/frame";

export type Format = "aligned" | "wrapped" | "unaligned" | "csv" | "html";
export const FORMATS: Format[] = ["aligned", "csv", "html", "unaligned", "wrapped"];
/** Formats of the real one that are not here. */
export const OTHER_FORMATS = ["asciidoc", "latex", "latex-longtable", "troff-ms"];

export interface PrintOptions {
  format: Format;
  border: number;
  expanded: "on" | "off" | "auto";
  linestyle: "ascii" | "old-ascii" | "unicode";
  null: string;
  fieldsep: string;
  recordsep: string;
  csvFieldsep: string;
  tuplesOnly: boolean;
  /** "(3 rows)" at the end. */
  footer: boolean;
  title?: string;
  tableattr?: string;
  /** Width for the wrapped format and for expanded auto; 0 is that of the pane. */
  columns: number;
}

export const DEFAULTS: PrintOptions = {
  format: "aligned", border: 1, expanded: "off", linestyle: "ascii", null: "", fieldsep: "|", recordsep: "\n", csvFieldsep: ",", tuplesOnly: false, footer: true, columns: 0,
};

export interface Table {
  title?: string;
  headers: string[];
  /** Numbers go to the right. */
  right: boolean[];
  rows: (string | null)[][];
  /** Lines below, in place of the number of rows. */
  footers?: string[];
}

interface Line {
  text: string;
  width: number;
}

const PLAIN = /^[\x20-\x7e]*$/;
const NO_WIDTH = /[\p{Mn}\p{Me}\u200b-\u200d\u2060\ufeff]/u;
const charWidth = (c: string) => (NO_WIDTH.test(c) ? 0 : widthOf(c));

/** The lines of a value as they show: tabs become spaces and control characters are written out. */
const linesOf = (value: string): Line[] =>
  value.split("\n").map((text) => {
    if (PLAIN.test(text)) return { text, width: text.length };
    let out = "";
    let width = 0;
    for (const c of text) {
      const code = c.codePointAt(0)!;
      if (c === "\t") {
        const next = 8 - (width % 8);
        out += " ".repeat(next);
        width += next;
      } else if (code < 32 || (code >= 0x7f && code < 0xa0)) {
        const shown = c === "\r" ? "\\r" : code < 0x80 ? `\\x${code.toString(16).toUpperCase().padStart(2, "0")}` : `\\u${code.toString(16).toUpperCase().padStart(4, "0")}`;
        out += shown;
        width += shown.length;
      } else {
        out += c;
        width += charWidth(c);
      }
    }
    return { text: out, width };
  });
const widest = (lines: Line[]) => lines.reduce((n, l) => Math.max(n, l.width), 0);

/** What fits in a width: at least one character. */
const fit = (line: Line, from: number, width: number): Line => {
  if (from === 0 && line.width <= width) return line;
  let used = 0;
  let text = "";
  for (const c of line.text.slice(from)) {
    const w = charWidth(c);
    if (text && used + w > width) break;
    text += c;
    used += w;
  }
  return { text, width: used };
};

/** The strokes of a horizontal line: the line, and what it does on the left, where columns meet and on the right. */
type Rule = [line: string, left: string, middle: string, right: string];
interface Style {
  top: Rule;
  middle: Rule;
  bottom: Rule;
  /** Between columns; the last three when the next cell goes on from the line above, or has nothing in this line. */
  bar: string;
  barNewline: string;
  barWrap: string;
  barBlank: string;
  headerLeft: string;
  headerRight: string;
  newline: string;
  wrapLeft: string;
  wrapRight: string;
  /** Whether the marks go on the right of a cell. */
  marksRight: boolean;
}
const ASCII: Rule = ["-", "+", "+", "+"];
const STYLES: Record<PrintOptions["linestyle"], Style> = {
  ascii: { top: ASCII, middle: ASCII, bottom: ASCII, bar: "|", barNewline: "|", barWrap: "|", barBlank: "|", headerLeft: " ", headerRight: "+", newline: "+", wrapLeft: ".", wrapRight: ".", marksRight: true },
  "old-ascii": { top: ASCII, middle: ASCII, bottom: ASCII, bar: "|", barNewline: ":", barWrap: ";", barBlank: " ", headerLeft: "+", headerRight: " ", newline: " ", wrapLeft: " ", wrapRight: " ", marksRight: false },
  unicode: {
    top: ["─", "┌", "┬", "┐"], middle: ["─", "├", "┼", "┤"], bottom: ["─", "└", "┴", "┘"],
    bar: "│", barNewline: "│", barWrap: "│", barBlank: "│", headerLeft: " ", headerRight: "↵", newline: "↵", wrapLeft: "…", wrapRight: "…", marksRight: true,
  },
};

const pad = (n: number) => " ".repeat(Math.max(0, n));
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

const footersOf = (t: Table, o: PrintOptions): string[] => t.footers ?? (o.footer ? [`(${t.rows.length} row${t.rows.length === 1 ? "" : "s"})`] : []);

/** What a table looks like, and how wide it is. */
export interface Drawn {
  text: string;
  width: number;
}

const aligned = (t: Table, o: PrintOptions, columns: number): Drawn => {
  const style = STYLES[o.linestyle];
  const border = Math.min(2, o.border);
  const count = t.headers.length;
  const headers = t.headers.map(linesOf);
  const rows = t.rows.map((r) => r.map((c) => linesOf(c ?? o.null)));
  const headerWidths = headers.map(widest);
  const cellWidths = rows.map((r) => r.map(widest));
  const max = headerWidths.map((w, i) => cellWidths.reduce((n, r) => Math.max(n, r[i]), w));
  const widths = [...max];
  const frame = border === 0 ? count : border === 1 ? count * 3 - (count > 0 ? 1 : 0) : count * 3 + 1;
  let total = frame + sum(widths);
  const headerTotal = frame + sum(headerWidths);

  if (o.format === "wrapped" && columns > 0 && columns >= headerTotal) {
    // Take from the columns whose longest value is far from the usual one.
    const average = max.map((_, i) => (rows.length ? Math.floor(sum(cellWidths.map((r) => r[i])) / rows.length) : 0));
    while (total > columns) {
      let worst = -1;
      let most = 0;
      for (let i = 0; i < count; i++) {
        const ratio = average[i] && widths[i] > headerWidths[i] ? widths[i] / average[i] + max[i] * 0.01 : 0;
        if (ratio > most) [worst, most] = [i, ratio];
      }
      if (worst === -1) break;
      widths[worst]--;
      total--;
    }
  }
  if (o.expanded === "auto" && columns > 0 && (columns < headerTotal || columns < total)) return vertical(t, o, columns);

  const rule = ([line, left, middle, right]: Rule) =>
    (border === 2 ? left + line : border === 1 ? line : "") + widths.map((w) => line.repeat(w)).join(border === 0 ? " " : line + middle + line) + (border === 2 ? line + right : border === 1 ? line : "");

  const out: string[] = [];
  if (!o.tuplesOnly) {
    if (t.title) out.push(pad(Math.floor((total - widest(linesOf(t.title))) / 2)) + t.title);
    if (border === 2) out.push(rule(style.top));
    const height = Math.max(0, ...headers.map((h) => h.length));
    for (let n = 0; n < height; n++) {
      let line = border === 2 ? style.bar : "";
      headers.forEach((h, i) => {
        if (border !== 0 || (!style.marksRight && i > 0)) line += n ? style.headerLeft : " ";
        const room = widths[i] - (h[n]?.width ?? 0);
        line += h[n] ? pad(Math.floor(room / 2)) + h[n].text + pad(Math.ceil(room / 2)) : pad(widths[i]);
        if (border !== 0 || style.marksRight) line += n + 1 < h.length ? style.headerRight : " ";
        if (border !== 0 && i < count - 1) line += style.bar;
      });
      out.push(line + (border === 2 ? style.bar : ""));
    }
    out.push(rule(style.middle));
  }

  for (const row of count > 0 ? rows : []) {
    /** Of each column: the line it is in, the place in it, and how this part began. */
    const at = row.map(() => ({ line: 0, from: 0, mark: "" as "" | "wrap" | "newline" }));
    for (let more = true; more; ) {
      more = false;
      let line = border === 2 ? style.bar : "";
      row.forEach((lines, i) => {
        const place = at[i];
        const last = i === count - 1;
        const spaces = border === 2 || !last;
        if (border !== 0) line += place.mark === "wrap" ? style.wrapLeft : " ";
        const here = lines[place.line];
        let used = widths[i];
        if (!here) {
          if (spaces) line += pad(widths[i]);
        } else {
          const part = fit(here, place.from, widths[i]);
          used = Math.min(part.width, widths[i]);
          line += (t.right[i] ? pad(widths[i] - used) : "") + part.text;
          place.from += part.text.length;
          if (place.from >= here.text.length) {
            place.line++;
            place.from = 0;
          }
          if (lines[place.line]) more = true;
        }
        place.mark = !lines[place.line] ? "" : place.from ? "wrap" : place.line ? "newline" : "";
        if (!t.right[i] && (spaces || place.mark)) line += pad(widths[i] - used);
        if (place.mark) line += place.mark === "wrap" ? style.wrapRight : style.newline;
        else if (spaces) line += " ";
        if (border !== 0 && !last) {
          const next = at[i + 1];
          line += next.mark === "wrap" ? style.barWrap : next.mark === "newline" ? style.barNewline : row[i + 1][next.line] ? style.bar : style.barBlank;
        }
      });
      out.push(line + (border === 2 ? style.bar : ""));
    }
  }
  if (border === 2) out.push(rule(style.bottom));
  if (!o.tuplesOnly) out.push(...footersOf(t, o));
  return { text: out.map((l) => `${l}\n`).join("") + "\n", width: total };
};

const vertical = (t: Table, o: PrintOptions, columns: number): Drawn => {
  const style = STYLES[o.linestyle];
  const border = Math.min(2, o.border);
  const old = o.linestyle === "old-ascii";
  if (t.rows.length === 0) return { text: (o.tuplesOnly ? [] : footersOf(t, o)).map((f) => `${f}\n`).join("") + "\n", width: 0 };

  const headers = t.headers.map(linesOf);
  const rows = t.rows.map((r) => r.map((c) => linesOf(c ?? o.null)));
  const headerWidth = Math.max(0, ...headers.map(widest));
  const headerLines = headers.some((h) => h.length > 1);
  let width = rows.reduce((n, r) => Math.max(n, ...r.map(widest)), 0);
  let dataLines = rows.some((r) => r.some((c) => c.length > 1));

  // Room taken by the frame.
  let frame = border === 0 ? 1 : border === 1 ? 3 : 7;
  if (border < 2 && headerLines && old) frame++;
  if (border === 0 && headerLines && !old) frame++;
  // The mark at the end of a line that goes on.
  const marks = border < 2 && !old;
  if (dataLines && marks) frame++;
  // "-[ RECORD 1 ]" has to fit as well.
  const recordWidth = o.tuplesOnly ? 0 : [9, 12, 15][border] + String(rows.length).length;
  for (;;) {
    let total = Math.max(headerWidth + frame + width, recordWidth);
    if (o.format === "wrapped" && columns > 0) total = Math.min(total, Math.max(columns, headerWidth + frame + 3, recordWidth));
    const room = total - headerWidth - frame;
    if (room >= width || dataLines || !marks) {
      dataLines ||= room < width;
      width = room;
      break;
    }
    dataLines = true;
    frame++;
  }

  const rule = ([line, left, middle, right]: Rule, record: number) => {
    let out = border === 2 ? left + line : border === 1 ? line : "";
    const name = record ? (border === 0 ? `* Record ${record}` : `[ RECORD ${record} ]`) : "";
    out += name;
    let used = name.length + (border === 2 ? 0 : 1);
    const stroke = border > 0 ? line : " ";
    const wide = headerWidth + (border < 2 && headerLines && old ? 1 : 0);
    out += stroke.repeat(Math.max(0, wide - used));
    used -= wide;
    if (border > 0) {
      if (used-- <= 0) out += line;
      if (used-- <= 0) out += middle;
      if (used-- <= 0) out += line;
    } else if (used-- <= 0) out += " ";
    out += stroke.repeat(Math.max(0, width - Math.max(0, used)));
    return out + (border === 2 ? line + right : "");
  };

  const out: string[] = [];
  if (t.title && !o.tuplesOnly) out.push(t.title);
  rows.forEach((row, n) => {
    if (!o.tuplesOnly) out.push(rule(n ? style.middle : style.top, n + 1));
    else if (n || border === 2) out.push(rule(n ? style.middle : style.top, 0));
    row.forEach((data, i) => {
      const header = headers[i];
      let h = 0;
      let d = 0;
      let from = 0;
      while (h < header.length || d < data.length) {
        let line = border === 2 ? style.bar : "";
        if (h < header.length) {
          if (border === 2 || (headerLines && old)) line += h ? style.headerLeft : " ";
          line += header[h].text + pad(headerWidth - header[h].width);
          h++;
          if (border > 0 || (headerLines && !old)) line += h < header.length ? style.headerRight : " ";
        } else line += pad(headerWidth + border + (border < 2 && headerLines && old ? 1 : 0) + (border === 0 && headerLines && !old ? 1 : 0));
        if (border > 0) line += from ? style.barWrap : d === 0 ? style.bar : style.barNewline;
        if (d < data.length) {
          line += from ? style.wrapLeft : " ";
          const part = fit(data[d], from, width);
          line += part.text;
          from += part.text.length;
          const marks = border > 1 || (dataLines && !old);
          const rest = pad(width - part.width);
          if (from < data[d].text.length) {
            if (marks) line += rest + style.wrapRight;
          } else {
            from = 0;
            d++;
            if (d < data.length) line += marks ? rest + style.newline : "";
            else if (border > 1) line += `${rest} `;
          }
          if (border === 2) line += style.bar;
        } else if (border === 2) line += `${pad(width)}  ${style.bar}`;
        out.push(line);
      }
    });
  });
  if (border === 2) out.push(rule(style.bottom, 0));
  if (!o.tuplesOnly && t.footers?.length) out.push("", ...t.footers);
  return { text: out.map((l) => `${l}\n`).join("") + "\n", width: headerWidth + frame + width };
};

const unaligned = (t: Table, o: PrintOptions): string => {
  const [field, record] = [o.fieldsep, o.recordsep];
  const cell = (c: string | null) => c ?? o.null;
  if (o.expanded === "on") {
    const parts: string[] = [];
    if (t.title && !o.tuplesOnly) parts.push(t.title);
    if (t.rows.length === 0 && !o.tuplesOnly) parts.push(...footersOf(t, o));
    const records = t.rows.map((r) => r.map((c, i) => t.headers[i] + field + cell(c)).join(record));
    if (records.length > 0) parts.push(records.join(record + record));
    if (t.rows.length > 0 && !o.tuplesOnly && t.footers?.length) parts.push("", ...t.footers);
    return parts.length === 0 ? "" : parts.join(record) + "\n";
  }
  const lines = [...(o.tuplesOnly ? [] : [...(t.title ? [t.title] : []), t.headers.join(field)]), ...t.rows.map((r) => r.map(cell).join(field)), ...(o.tuplesOnly ? [] : footersOf(t, o))];
  return lines.length === 0 ? "" : lines.join(record) + "\n";
};

const csv = (t: Table, o: PrintOptions): string => {
  const cell = (value: string | null) => {
    const text = value ?? o.null;
    return text.includes(o.csvFieldsep) || /["\r\n]/.test(text) || text === "\\." ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const line = (cells: (string | null)[]) => cells.map(cell).join(o.csvFieldsep) + "\n";
  if (o.expanded === "on") return t.rows.map((r) => r.map((c, i) => line([t.headers[i], c])).join("")).join("");
  return (o.tuplesOnly ? "" : line(t.headers)) + t.rows.map(line).join("");
};

const html = (t: Table, o: PrintOptions): string => {
  const escape = (text: string) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\n/g, "<br />\n").replace(/^ +/gm, (s) => "&nbsp;".repeat(s.length));
  const cell = (c: string | null, i: number) => `    <td align="${t.right[i] ? "right" : "left"}">${/^\s*$/.test(c ?? o.null) ? "&nbsp; " : escape(c ?? o.null)}</td>\n`;
  const table = `<table border="${o.border}"${o.tableattr ? ` ${o.tableattr}` : ""}>\n`;
  const caption = t.title && !o.tuplesOnly ? `  <caption>${escape(t.title)}</caption>\n` : "";
  const foot = (footers: string[]) => (o.tuplesOnly || footers.length === 0 ? "" : `<p>${footers.map((f) => `${escape(f)}<br />\n`).join("")}</p>`);
  if (o.expanded === "on") {
    const records = t.rows.map((r, n) => {
      const head = o.tuplesOnly ? `\n  <tr><td colspan="2">&nbsp;</td></tr>\n` : `\n  <tr><td colspan="2" align="center">Record ${n + 1}</td></tr>\n`;
      return head + r.map((c, i) => `  <tr valign="top">\n    <th>${escape(t.headers[i])}</th>\n${cell(c, i)}  </tr>\n`).join("");
    });
    return `${table}${caption}${records.join("")}</table>\n${t.rows.length === 0 ? foot(footersOf(t, o)) : foot(t.footers ?? [])}\n`;
  }
  const head = o.tuplesOnly ? "" : `  <tr>\n${t.headers.map((h) => `    <th align="center">${escape(h)}</th>\n`).join("")}  </tr>\n`;
  return `${table}${caption}${head}${t.rows.map((r) => `  <tr valign="top">\n${r.map(cell).join("")}  </tr>\n`).join("")}</table>\n${foot(footersOf(t, o))}\n`;
};

/** @param columns how wide the pane is, when the table goes to it. */
export const draw = (t: Table, o: PrintOptions, columns = 0): Drawn => {
  const room = o.columns || columns;
  if (o.format === "unaligned") return { text: unaligned(t, o), width: 0 };
  if (o.format === "csv") return { text: csv(t, o), width: 0 };
  if (o.format === "html") return { text: html(t, o), width: 0 };
  return o.expanded === "on" ? vertical(t, o, room) : aligned(t, o, room);
};
