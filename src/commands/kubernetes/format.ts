/** Columns, the way Go's text/tabwriter lines them up: kubectl prints everything through it. */

export interface TabStyle {
  /** Narrowest a column can be, its space included. */
  min: number;
  /** Spaces after the longest cell. */
  padding: number;
}

/** Of the tables of `get`, and of the text of `describe`. */
export const TABLE: TabStyle = { min: 6, padding: 3 };
export const DESCRIBE: TabStyle = { min: 0, padding: 2 };

/**
 * Line up a text with tabs between its cells. A column goes on for as long as
 * the lines that follow each other have a cell in it, so a block of lines
 * with fewer cells starts again with columns of its own.
 */
export const align = (text: string, { min, padding }: TabStyle = DESCRIBE): string => {
  const lines = text.split("\n").map((l) => l.split("\t"));
  const rows: string[] = [];
  const widths: number[] = [];
  const write = (to: number) => {
    while (rows.length < to) rows.push(lines[rows.length].map((cell, i) => (i < widths.length ? cell.padEnd(widths[i]) : cell)).join(""));
  };
  const block = (from: number, to: number) => {
    const column = widths.length;
    for (let i = from; i < to; i++) {
      if (column >= lines[i].length - 1) continue;
      write(i);
      let end = i;
      let width = min;
      for (; end < to && column < lines[end].length - 1; end++) width = Math.max(width, lines[end][column].length + padding);
      widths.push(width);
      block(i, end);
      widths.pop();
      i = end - 1;
    }
    write(to);
  };
  block(0, lines.length);
  return rows.join("\n");
};

/** A table with its header. `widths` keeps the columns of the first rows, for those that come later (`get -w`). */
export const tableOf = (header: string[] | null, rows: string[][], widths?: number[]): string => {
  const all = header ? [header, ...rows] : rows;
  if (widths) {
    all.forEach((r) => r.slice(0, -1).forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? TABLE.min, cell.length + TABLE.padding))));
    return all.map((r) => r.map((cell, i) => (i < r.length - 1 ? cell.padEnd(widths[i]) : cell)).join("")).join("\n");
  }
  return align(all.map((r) => r.join("\t")).join("\n"), TABLE);
};
