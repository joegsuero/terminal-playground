/** Errors and notices as psql words them: what libpq does with the fields the server sends. */
import type { Report } from "../pg/protocol";
import { widthOf } from "../screen/frame";

export type Verbosity = "default" | "verbose" | "terse" | "sqlstate";

const LINE_WIDTH = 60;
/** Columns to leave between the mark and the end of a line that is cut. */
const RIGHT_MARGIN = 10;

/** The line of the query where the error is, and a mark under the place. */
const showPlace = (query: string, position: number): string => {
  const chars = [...query];
  const at = position - 1;
  if (at < 0 || at > chars.length) return "";
  let line = 1;
  let from = 0;
  let to = chars.length;
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "\n" && chars[i] !== "\r") continue;
    if (i >= at) {
      to = i;
      break;
    }
    if (chars[i] === "\r" || chars[i - 1] !== "\r") line++;
    from = i + 1;
  }
  const width = (a: number, b: number) => chars.slice(a, b).reduce((n, c) => n + widthOf(c), 0);
  let [cutLeft, cutRight] = [false, false];
  if (width(from, to) > LINE_WIDTH) {
    if (width(from, at) + RIGHT_MARGIN <= LINE_WIDTH) {
      while (width(from, to) > LINE_WIDTH) to--;
      cutRight = true;
    } else {
      while (width(at, to) > RIGHT_MARGIN) {
        to--;
        cutRight = true;
      }
      while (width(from, to) > LINE_WIDTH) {
        from++;
        cutLeft = true;
      }
    }
  }
  const head = `LINE ${line}: ${cutLeft ? "..." : ""}`;
  return `${head}${chars.slice(from, to).join("").replace(/\t/g, " ")}${cutRight ? "..." : ""}\n${" ".repeat(head.length + width(from, at))}^\n`;
};

/** @param query the text that was sent, to point at the place. */
export const describeReport = (r: Report, query: string, verbosity: Verbosity = "default", context: "never" | "errors" | "always" = "errors"): string => {
  if (verbosity === "sqlstate") return `${r.severity}:  ${r.code}\n`;
  let out = `${r.severity}:  ${verbosity === "verbose" ? `${r.code}: ` : ""}${r.message}`;
  if (verbosity === "terse") return `${out}${r.position ? ` at character ${r.position}` : r.internalPosition ? ` at character ${r.internalPosition}` : ""}\n`;
  out += "\n";
  if (r.position) out += showPlace(query, r.position);
  else if (r.internalPosition && r.internalQuery) out += showPlace(r.internalQuery, r.internalPosition);
  if (r.detail) out += `DETAIL:  ${r.detail}\n`;
  if (r.hint) out += `HINT:  ${r.hint}\n`;
  if (r.internalQuery) out += `QUERY:  ${r.internalQuery}\n`;
  const isError = ["ERROR", "FATAL", "PANIC"].includes(r.severity);
  if (r.where && (context === "always" || (context === "errors" && isError))) out += `CONTEXT:  ${r.where}\n`;
  if (verbosity !== "verbose") return out;
  for (const [name, value] of [["SCHEMA NAME", r.schema], ["TABLE NAME", r.table], ["COLUMN NAME", r.column], ["DATATYPE NAME", r.dataType], ["CONSTRAINT NAME", r.constraint]]) if (value) out += `${name}:  ${value}\n`;
  return r.file || r.routine ? `${out}LOCATION:  ${r.routine}, ${r.file}:${r.line}\n` : out;
};
