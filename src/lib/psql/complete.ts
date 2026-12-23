/** What Tab offers in psql, after tab-complete.c: names of the database, keywords and backslash commands. */
import { completeLine } from "../complete";
import type { CompletionResult } from "../repl";
import type { ShellSession } from "../ShellSession";
import { COMMAND_NAMES } from "./commands";
import type { Relation } from "./catalog";
import { SQL_COMMANDS } from "./help";
import { FORMATS } from "./print";
import type { Psql } from "./psql";
import { quoteName } from "./scan";
import { PSET_NAMES } from "./settings";

const STARTS = "ABORT ALTER ANALYZE BEGIN CALL CHECKPOINT CLOSE CLUSTER COMMENT COMMIT COPY CREATE DEALLOCATE DECLARE DELETE DISCARD DO DROP END EXECUTE EXPLAIN FETCH GRANT INSERT LISTEN LOCK MERGE MOVE NOTIFY PREPARE REASSIGN REFRESH REINDEX RELEASE RESET REVOKE ROLLBACK SAVEPOINT SELECT SET SHOW START TABLE TRUNCATE UNLISTEN UPDATE VACUUM VALUES WITH".split(" ");
/** Words that go anywhere in a statement. */
const WORDS =
  "ALL AND ANY AS ASC BETWEEN BY CASCADE CASE CAST CHECK COALESCE COLUMN CONFLICT CONSTRAINT CROSS CURRENT_DATE DEFAULT DESC DISTINCT ELSE END EXCEPT EXISTS EXTRACT FALSE FILTER FIRST FOREIGN FROM FULL GENERATED GROUP HAVING ILIKE IN INNER INTERSECT INTERVAL INTO IS JOIN KEY LAST LEFT LIKE LIMIT NATURAL NOT NULL NULLS OFFSET ON OR ORDER OUTER OVER PARTITION PRIMARY REFERENCES RETURNING RIGHT ROWS SELECT SET THEN TRUE UNION UNIQUE USING VALUES WHEN WHERE WITH WITHIN avg( count( max( min( sum( now( lower( upper( length( round( row_number( rank( lag( lead(".split(" ");
const OBJECTS = "DATABASE DOMAIN EXTENSION FUNCTION INDEX MATERIALIZED OR POLICY PROCEDURE PUBLICATION ROLE RULE SCHEMA SEQUENCE STATISTICS TABLE TEMP TRIGGER TYPE UNIQUE UNLOGGED USER VIEW".split(" ");
const TYPES = "bigint boolean bytea character varchar( date double integer interval json jsonb numeric( real serial smallint text time timestamp timestamptz uuid".split(" ");
/** What may follow these words, as they are in the statement. The first that matches counts. */
const AFTER: [RegExp, string[]][] = [
  [/^begin$|^start transaction$/, ["ISOLATION LEVEL", "READ ONLY", "READ WRITE"]],
  [/^explain$/, ["ANALYZE", "VERBOSE", "SELECT", "INSERT INTO", "UPDATE", "DELETE FROM", "("]],
  [/^explain analyze$/, ["SELECT", "INSERT INTO", "UPDATE", "DELETE FROM"]],
  [/^create$/, OBJECTS],
  [/^create or replace$/, ["FUNCTION", "PROCEDURE", "VIEW", "TRIGGER", "RULE"]],
  [/^create unique$/, ["INDEX"]],
  [/^create materialized$|^drop materialized$|^refresh materialized$/, ["VIEW"]],
  [/^refresh$/, ["MATERIALIZED VIEW"]],
  [/^(?:alter|drop)$/, OBJECTS.filter((o) => !["OR", "UNIQUE", "UNLOGGED", "TEMP"].includes(o))],
  [/^insert$/, ["INTO"]],
  [/^delete$/, ["FROM"]],
  [/^insert into \S+(?: \(.*\))?$/, ["VALUES", "SELECT", "(", "DEFAULT VALUES"]],
  [/^update \S+$/, ["SET"]],
  [/^alter table \S+$/, ["ADD", "ALTER COLUMN", "DROP COLUMN", "DROP CONSTRAINT", "RENAME", "OWNER TO", "SET SCHEMA", "ENABLE", "DISABLE"]],
  [/^alter table \S+ add$/, ["COLUMN", "CONSTRAINT", "PRIMARY KEY", "FOREIGN KEY", "UNIQUE", "CHECK ("]],
  [/^alter table \S+ rename$/, ["TO", "COLUMN", "CONSTRAINT"]],
  [/^alter table \S+ alter (?:column )?\S+$/, ["TYPE", "SET", "DROP"]],
  [/^alter table \S+ alter (?:column )?\S+ set$/, ["DEFAULT", "NOT NULL"]],
  [/^alter table \S+ alter (?:column )?\S+ drop$/, ["DEFAULT", "NOT NULL"]],
  [/^alter table \S+ (?:add column \S+|alter (?:column )?\S+ type)$/, TYPES],
  [/^create (?:unique )?index(?: \S+)?$/, ["ON"]],
  [/^(?:grant|revoke)$/, ["SELECT", "INSERT", "UPDATE", "DELETE", "ALL", "USAGE"]],
  [/^grant .* on \S+$/, ["TO"]],
  [/^revoke .* on \S+$/, ["FROM"]],
  [/^copy \S+$/, ["FROM", "TO"]],
  [/^copy \S+ (?:from|to)$/, ["STDIN", "STDOUT"]],
  [/^rollback$/, ["TO SAVEPOINT", "AND CHAIN"]],
  [/\b(?:order|group|partition)$/, ["BY"]],
  [/\b(?:left|right|full|inner|cross)$/, ["JOIN", "OUTER JOIN"]],
  [/\bis$/, ["NULL", "NOT NULL", "TRUE", "FALSE"]],
  [/\bnulls$/, ["FIRST", "LAST"]],
  [/\bon conflict$|\bon conflict \(.*\)$/, ["DO NOTHING", "DO UPDATE SET"]],
];

const TABLES = "rvmpf";
const RELATION_KINDS: Record<string, string> = { dt: "rp", di: "i", dv: "v", dm: "m", ds: "S", dE: "f" };

const written = (name: string) => (/^[a-z_][a-z0-9_$]*$/.test(name) ? name : quoteName(name));
/** Names of relations, and those of other schemas with theirs. */
const relationNames = (psql: Psql, word: string, kinds: string): string[] => {
  const { relations, names } = psql.catalog;
  const some = relations.filter((r) => kinds.includes(r.kind) && !(r.schema === "pg_catalog" && !word.startsWith("pg_")));
  const [schema] = word.split(".");
  if (word.includes(".")) return some.filter((r) => r.schema === schema).map((r) => `${schema}.${written(r.name)}`);
  return [...some.filter((r) => r.visible).map((r) => written(r.name)), ...names.schema.filter((s) => s !== "public" && !s.startsWith("pg_") && s !== "information_schema").map((s) => `${written(s)}.`)];
};

/** The tables a statement names, with the name they have in it. */
const mentioned = (psql: Psql, sql: string): { as: string; relation: Relation }[] => {
  const found: { as: string; relation: Relation }[] = [];
  for (const [, name, alias] of sql.matchAll(/\b(?:from|join|update|into|table|only|on|,)\s+([\w."]+)(?:\s+(?:as\s+)?(?!(?:on|where|set|join|left|right|inner|cross|full|natural|using|group|order|limit|values|select|as|add|alter|drop|rename)\b)(\w+))?/gi)) {
    const bare = name.split(".").pop()!.replace(/"/g, "");
    const relation = psql.catalog.relations.find((r) => r.name === bare && TABLES.includes(r.kind) && (r.visible || name.includes(".")));
    if (relation) found.push({ as: alias ?? relation.name, relation });
  }
  return found;
};

export const completeSql = (psql: Psql, shell: ShellSession, buffer: string, before: string): CompletionResult => {
  const command = buffer === "" ? before.match(/^\s*\\([^\s\\]*)(?:\s+(.*))?$/) : before.match(/\\([^\s\\]*)(?:\s+([^\\]*))?$/);
  if (command) return completeCommand(psql, shell, command[1], command[2]);

  const typed = `${buffer} ${before}`;
  const word = before.match(/[\w$."*]*$/)![0];
  // Only the statement that is not finished, without the word.
  const sql = typed.slice(0, typed.length - word.length).split(";").pop()!.trim();
  const words = sql.toLowerCase().replace(/\s+/g, " ").replace(/\s*\(/g, " (").trim();
  const last = words.split(" ").pop() ?? "";
  const lower = word.toLowerCase();

  /** Keywords in the case the word is in. */
  const keywords = (list: string[]) => {
    const wanted = psql.variables.get("COMP_KEYWORD_CASE");
    const small = wanted === "lower" || (wanted !== "upper" && (word ? /^[a-z]/.test(word) : wanted === "preserve-lower"));
    return list.map((k) => (small ? k.toLowerCase() : /^[a-z]/.test(k) ? k : k.toUpperCase()));
  };
  const answer = (options: string[]): CompletionResult => {
    const fits = [...new Set(options)].filter((o) => o.toLowerCase().startsWith(lower)).sort();
    return { word, options: fits, suffix: fits.length === 1 && /[.(]$/.test(fits[0]) ? "" : " " };
  };

  if (!sql) return answer(keywords(STARTS));
  const tables = mentioned(psql, typed);
  if (word.includes(".")) {
    const [owner] = word.split(".");
    const table = tables.find((t) => t.as === owner);
    if (table) return answer(table.relation.columns.map((c) => `${owner}.${written(c)}`));
  }
  const { names } = psql.catalog;
  if (/^(?:drop|alter|reindex) (?:table|index|view|materialized view|sequence)(?: if exists)?$/.test(words)) return answer(relationNames(psql, word, { table: "rp", index: "i", view: words.includes("materialized") ? "m" : "v", sequence: "S" }[last === "exists" ? words.split(" ").at(-3)! : last] ?? TABLES));
  if (/^(?:drop|alter) database(?: if exists)?$/.test(words)) return answer(names.database);
  if (/^(?:drop|alter) (?:role|user)(?: if exists)?$|^set (?:role|session authorization)$|\bowner to$|^(?:grant|revoke) .* on .* (?:to|from)$/.test(words)) return answer(names.role);
  if (/^(?:drop|alter) schema(?: if exists)?$/.test(words)) return answer(names.schema);
  if (/^(?:drop|alter) (?:function|procedure)(?: if exists)?$|^call$/.test(words)) return answer(names.function);
  const next = AFTER.find(([after]) => after.test(words));
  if (next) return answer(keywords(next[1]));
  if (/^(?:insert into|delete from|update|truncate(?: table)?|vacuum(?: .*)?|analyze|table|copy|lock(?: table)?|refresh materialized view|comment on table|create (?:unique )?index .*\bon)$/.test(words) || ["from", "join", "references", "only"].includes(last) || /\bfrom .*,$/.test(words) && !/\b(?:where|by|on)\b/.test(words)) return answer(relationNames(psql, word, /^(?:insert|delete|update|truncate)/.test(words) ? "rpvf" : TABLES));
  if (/^(?:grant|revoke) .* on(?: table)?$/.test(words)) return answer(relationNames(psql, word, `${TABLES}S`));

  const columns = tables.flatMap((t) => t.relation.columns.map(written));
  const aliases = tables.length > 1 ? tables.map((t) => `${t.as}.`) : [];
  const place = /(?:^|[\s(])(?:where|and|or|by|select|set|on|using|having|distinct|column|returning|not|when|then|else|between|\S*[,(=<>+*/-])$/.test(words) || /^alter table \S+ (?:drop|alter|rename)(?: column)?$/.test(words);
  if (place && columns.length > 0) {
    const found = answer([...columns, ...aliases]);
    return found.options.length > 0 || !word ? found : answer(keywords(WORDS));
  }
  // Nothing typed and nothing certain: every keyword would be no help.
  return answer(word ? [...columns, ...aliases, ...keywords(WORDS), ...(/^create table/.test(words) || /::$/.test(before.slice(0, -word.length || undefined)) ? TYPES : [])] : []);
};

const completeCommand = (psql: Psql, shell: ShellSession, name: string, rest: string | undefined): CompletionResult => {
  if (rest === undefined) return { word: `\\${name}`, options: COMMAND_NAMES.filter((c) => c.startsWith(name)).map((c) => `\\${c}`) };
  const words = rest.split(/\s+/);
  const word = words.pop()!;
  const { catalog, variables } = psql;
  const of = (list: string[]): CompletionResult => ({ word, options: [...new Set(list)].filter((o) => o.toLowerCase().startsWith(word.toLowerCase())).sort() });
  const kind = name.replace(/[S+x]+$/, "");

  if (["h", "help"].includes(name)) {
    const given = rest.toUpperCase();
    const at = given.length - word.length;
    return { word, options: [...new Set(SQL_COMMANDS.filter((c) => c.startsWith(given)).map((c) => c.slice(at).split(" ")[0]))].map((o) => (/^[a-z]/.test(word) ? o.toLowerCase() : o)) };
  }
  if (kind === "copy") {
    if (words.length === 0) return of(relationNames(psql, word, TABLES));
    if (words.length === 1) return of(/^[a-z]?/.test(word) ? ["from", "to"] : ["FROM", "TO"]);
  }
  if (["copy", "i", "ir", "include", "o", "out", "e", "edit", "w", "write", "g", "gx", "cd", "s"].includes(name)) return completeLine(shell, `${name === "cd" ? "cd" : "cat"} ${word}`, {});
  if (["c", "connect"].includes(name)) return of(words.length === 0 ? catalog.names.database : words.length === 1 ? catalog.names.role : []);
  if (["l", "list"].includes(kind)) return of(catalog.names.database);
  if (["du", "dg", "drg", "password"].includes(kind)) return of(catalog.names.role);
  if (kind === "dn") return of(catalog.names.schema);
  if (["df", "sf", "ef"].includes(kind)) return of(catalog.names.function);
  if (["sv", "ev"].includes(kind)) return of(relationNames(psql, word, "v"));
  if (["d", "dp", "z"].includes(kind) || RELATION_KINDS[kind]) return of(relationNames(psql, word, RELATION_KINDS[kind] ?? `${TABLES}iS`));
  if (name === "pset") {
    const values: Record<string, string[]> = { format: FORMATS, border: ["0", "1", "2"], expanded: ["on", "off", "auto"], linestyle: ["ascii", "old-ascii", "unicode"], pager: ["on", "off", "always"], footer: ["on", "off"], tuples_only: ["on", "off"] };
    return of(words.length === 0 ? PSET_NAMES : (values[words[0]] ?? []));
  }
  if (name === "x") return of(["on", "off", "auto"]);
  if (["t", "timing"].includes(name)) return of(["on", "off"]);
  if (["set", "unset"].includes(name) && words.length === 0) return of(variables.names());
  if (["echo", "qecho", "warn", "if", "elif"].includes(name) && word.startsWith(":")) return of(variables.names().map((n) => `:${n}`));
  return { word, options: [] };
};
