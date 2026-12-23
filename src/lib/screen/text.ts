/** Drawing the text of an editor: tabs, long lines, line numbers, selections. */
import { STYLE, widthOf } from "./frame";

export interface Position {
  row: number;
  col: number;
}

export interface TextView {
  lines: string[];
  /** First line shown. */
  top: number;
  rows: number;
  columns: number;
  /** Long lines go on in the next row; without it they are cut from `left`. */
  wrap: boolean;
  left?: number;
  tab: number;
  /** Width of the line numbers; 0 for none. */
  gutter: number;
  /** ANSI codes for each character. */
  colours: (row: number) => string[];
  /** Characters drawn in reverse. The end of the line counts as one more. */
  marked?: (row: number, col: number) => boolean;
}

/** Column on the screen of every character of a line, and of its end. */
export const columnsOf = (line: string, tab: number): number[] => {
  const at: number[] = [];
  let col = 0;
  for (let i = 0; i < line.length; i++) {
    at.push(col);
    const code = line.charCodeAt(i);
    if (code >= 0xd800 && code < 0xdc00 && i + 1 < line.length) {
      at.push(col);
      col += widthOf(line.slice(i, i + 2));
      i++;
    } else col += line[i] === "\t" ? tab - (col % tab) : widthOf(line[i]);
  }
  at.push(col);
  return at;
};

/** How many rows of the screen a line takes. */
export const heightOf = (line: string, v: Pick<TextView, "columns" | "gutter" | "wrap" | "tab">): number =>
  v.wrap ? Math.max(1, Math.ceil(columnsOf(line, v.tab)[line.length] / (v.columns - v.gutter))) : 1;

/** Draw the lines. `where` tells the place on the screen of a position in the text. */
export const drawText = (v: TextView): { rows: string[]; last: number; where: (p: Position) => [number, number] } => {
  const width = v.columns - v.gutter;
  const rows: string[] = [];
  const starts = new Map<number, number>();
  let row = v.top;
  for (; row < v.lines.length && rows.length < v.rows; row++) {
    const line = v.lines[row];
    const height = heightOf(line, v);
    // As in vim: a line that does not fit whole is not shown, unless it is the first.
    if (rows.length + height > v.rows && row > v.top) break;
    starts.set(row, rows.length);
    const at = columnsOf(line, v.tab);
    const colours = v.colours(row);
    const parts = Array.from({ length: height }, (_, i) => (v.gutter ? (i === 0 ? `${STYLE.yellow}${String(row + 1).padStart(v.gutter - 1)} ${STYLE.reset}` : " ".repeat(v.gutter)) : ""));
    let style = "";
    let part = -1;
    for (let i = 0; i <= line.length; i++) {
      const marked = v.marked?.(row, i) ?? false;
      if (i === line.length && !marked) break;
      const char = i === line.length ? " " : line[i];
      let col = at[i] - (v.wrap ? 0 : v.left ?? 0);
      let count = i === line.length ? 1 : at[i + 1] - at[i];
      if (col < 0) {
        count += col;
        col = 0;
        if (count <= 0) continue;
      }
      const p = v.wrap ? Math.min(height - 1, Math.floor(col / width)) : 0;
      if (!v.wrap && col >= width) break;
      if (p !== part) {
        if (part >= 0 && style) parts[part] += STYLE.reset;
        part = p;
        style = "";
      }
      const wanted = (colours[i] ?? "") + (marked ? STYLE.reverse : "");
      if (wanted !== style) {
        parts[p] += STYLE.reset + wanted;
        style = wanted;
      }
      // eslint-disable-next-line no-control-regex
      parts[p] += char === "\t" ? " ".repeat(Math.max(1, count)) : /[\x00-\x1f\x7f]/.test(char) ? "^" : char;
    }
    if (style && part >= 0) parts[part] += STYLE.reset;
    rows.push(...parts);
  }
  return {
    rows: rows.slice(0, v.rows),
    last: row,
    where: ({ row: r, col }) => {
      const x = columnsOf(v.lines[r] ?? "", v.tab)[col] ?? 0;
      const y = starts.get(r) ?? 0;
      return v.wrap ? [Math.min(v.rows - 1, y + Math.floor(x / width)), v.gutter + (x % width)] : [y, v.gutter + Math.max(0, x - (v.left ?? 0))];
    },
  };
};
