/** \copy: COPY with files of the user, not of the server. */
import { Capture, type Running } from "../process";
import type { Psql } from "./psql";

interface Parts {
  /** The table with its columns, or a query in parentheses. */
  what: string;
  from: boolean;
  /** A file name, `stdin`, `stdout`, pstdin, pstdout, or a command. */
  file: string;
  quoted: boolean;
  program: boolean;
  /** WITH and WHERE: they go to the server as they are. */
  rest: string;
}

/** Split \copy TABLE FROM FILE OPTIONS. Null when it makes no sense. */
const split = (text: string): Parts | null => {
  const m = text.match(/^\s*((?:binary\s+)?(?:\((?:[^()']|'(?:[^']|'')*'|\((?:[^()']|'(?:[^']|'')*'|\([^()]*\))*\))*\)|(?:"(?:[^"]|"")*"|[^\s("]+)(?:\s*\([^)]*\))?))\s+(from|to)\s+(?:(program)\s+)?('(?:[^']|'')*'|\S+)\s*([^]*)$/i);
  if (!m) return null;
  const [, what, direction, program, file, rest] = m;
  const quoted = file.startsWith("'");
  return { what, from: direction.toLowerCase() === "from", file: quoted ? file.slice(1, -1).replace(/''/g, "'") : file, quoted, program: program !== undefined, rest: rest.replace(/;\s*$/, "") };
};

export function* copy(psql: Psql, text: string): Running<boolean> {
  if (!text) return psql.fail("\\copy: arguments required");
  const parts = split(text.replace(/;\s*$/, ""));
  if (!parts) {
    const word = text.trim().split(/\s+/).pop();
    return psql.fail(/\s(?:from|to)\s*$/i.test(text) || !/\s/.test(text.trim()) ? "\\copy: parse error at end of line" : `\\copy: parse error at "${word}"`);
  }
  const { what, from, file, quoted, program, rest } = parts;
  const { shell } = psql;
  const standard = !quoted && !program && /^p?std(?:in|out)$/i.test(file);
  const sql = `COPY ${what} ${from ? "FROM STDIN" : "TO STDOUT"}${rest ? ` ${rest}` : ""}`;
  if (standard) return yield* psql.send(sql);

  if (!from) {
    // The file is made only if there is something to put in it.
    const problem = program ? null : shell.openForWrite(file, false);
    if (problem) return psql.fail(`${file}: ${problem}`);
    const answer = yield* psql.exec(sql);
    if (!answer) return false;
    const [result] = answer.results;
    if (result.error) {
      psql.report(result.error, sql);
      return false;
    }
    if (!program) shell.append(shell.resolvePath(file), result.copied ?? "");
    psql.tell(result.tag!);
    if (program) yield* psql.runShell(file, result.copied ?? "");
    return true;
  }

  let data: string;
  if (program) {
    const out = new Capture(psql.io.out);
    yield* psql.runShell(file, "", out);
    data = out.text;
  } else {
    const read = shell.readForRedirect(file);
    if ("error" in read) return psql.fail(read.error === "Is a directory" ? `${file}: cannot copy from/to a directory` : `${file}: ${read.error}`);
    data = read.content;
  }
  const answer = yield* psql.exec(sql, data);
  if (!answer) return false;
  const [result] = answer.results;
  for (const n of result.notices) psql.report(n, sql);
  if (result.error) psql.report(result.error, sql);
  else psql.tell(result.tag!);
  return result.error === undefined;
}
