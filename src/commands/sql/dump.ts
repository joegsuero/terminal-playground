/**
 * pg_dump: a database written as the SQL that makes it again. Tables, their
 * data, sequences, views, functions, types, constraints, indexes, triggers,
 * comments and grants, laid out as the real one does. What it does not know
 * how to write it says.
 */
import type { PgServer, PgSession } from "@/lib/pg/server";
import { ConnectionLost, PgError } from "@/lib/pg/server";
import { noteLine, ProcessIO, rawText, Running, settled } from "@/lib/process";
import { quoteName } from "@/lib/psql/scan";
import type { ShellSession } from "@/lib/ShellSession";
import type { Command } from "@/types/types";
import { complain, connect, problemOf, readOptions } from "./client";
import { PG_DUMP_USAGE } from "./usage";

const SPEC = { bool: "acCOsx", value: "fFdntT", long: ["data-only", "clean", "create", "no-owner", "schema-only", "no-privileges", "no-acl", "column-inserts", "attribute-inserts", "inserts", "if-exists"], longValue: ["file", "format", "dbname", "schema", "table", "exclude-table"] };

const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;
type Cell = string | null;

interface Relation {
  oid: string;
  schema: string;
  name: string;
  kind: string;
  owner: string;
  /** Schema and name, quoted where they need it. */
  full: string;
  identity: boolean;
  comment: Cell;
  unlogged: boolean;
}

/** A thing of the dump, with the heading it goes under. */
interface Entry {
  name: string;
  type: string;
  schema: string;
  owner: string;
  sql: string;
  /** What takes it away, for --clean. */
  drop?: string;
}

interface Choices {
  schemaOnly: boolean;
  dataOnly: boolean;
  owner: boolean;
  privileges: boolean;
  clean: boolean;
  ifExists: boolean;
  create: boolean;
  inserts: boolean;
  columnInserts: boolean;
  wanted: (schema: string, name: string) => boolean;
  /** Only some tables: nothing that is not theirs. */
  partial: boolean;
}

/** A pattern like order* or public.orders, as pg_dump takes it. */
const matcher = (pattern: string): ((schema: string, name: string) => boolean) => {
  const test = (glob: string) => new RegExp(`^${glob.replace(/"/g, "").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
  const parts = pattern.split(".");
  const name = test(parts.pop()!);
  const schema = parts.length > 0 ? test(parts.pop()!) : undefined;
  return (s, n) => name.test(n) && (!schema || schema.test(s));
};

/** A function as pg_dump lays it out, from what the server says. */
const functionText = (definition: string): string => {
  const [, head, about, tag, body] = definition.match(/^CREATE OR REPLACE ([^]*?)\n( LANGUAGE [^]*?)\nAS ((?:'[^\n]*', )?\$\w*\$)([^]*)\$\w*\$\s*$/) ?? [];
  if (head === undefined || tag.startsWith("'")) return `${definition.replace(/^CREATE OR REPLACE /, "CREATE ").trimEnd()};`;
  const quote = body.includes("$$") ? tag : "$$";
  return `CREATE ${head.replace(/\n RETURNS/, " RETURNS")}\n    ${about.trim().replace(/\n\s*/g, " ")}\n    AS ${quote}${body}${quote};`;
};

const heading = (e: Entry, data = false) => `--\n-- ${data ? "Data for " : ""}Name: ${e.name}; Type: ${e.type}; Schema: ${e.schema}; Owner: ${e.owner}\n--\n\n`;

const USER_SCHEMAS = "n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'";
/** Not what an extension brought. */
const own = (table: string, oid: string) => `NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '${table}'::regclass AND d.objid = ${oid} AND d.deptype = 'e')`;

const PRIVILEGES: Record<string, string> = { r: "SELECT", a: "INSERT", w: "UPDATE", d: "DELETE", D: "TRUNCATE", x: "REFERENCES", t: "TRIGGER", m: "MAINTAIN", U: "USAGE", C: "CREATE", X: "EXECUTE" };
const ALL: Record<string, string> = { TABLE: "arwdDxtm", SEQUENCE: "rwU", SCHEMA: "UC", FUNCTION: "X" };
/** GRANTs for an access list like {ana=r/postgres}, leaving out what the owner has anyway. */
const grants = (acl: Cell, kind: string, what: string, owner: string): string =>
  (acl ?? "").replace(/^\{|\}$/g, "").split(",").filter(Boolean).map((item) => {
    const [, who, letters] = item.replace(/"/g, "").match(/^(.*)=([^/]*)\//)!;
    if (who === owner) return "";
    const plain = letters.replace(/\*/g, "");
    const list = [...ALL[kind]].every((l) => plain.includes(l)) ? "ALL" : [...plain].map((l) => PRIVILEGES[l]).join(",");
    return `GRANT ${list} ON ${kind} ${what} TO ${who === "" ? "PUBLIC" : who};\n`;
  }).join("");

/** What makes the rest read the same everywhere. */
const SETTINGS = `SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;
`;

class Dump {
  readonly unknown: string[] = [];
  /** Views that wait for the primary keys. */
  private readonly late: Entry[] = [];
  constructor(private readonly session: PgSession, private readonly o: Choices) {}

  private *rows(sql: string): Running<Cell[][]> {
    return yield* settled(this.session.rows(sql));
  }

  *write(): Running<string> {
    const { o } = this;
    const [[version]] = yield* this.rows("SELECT current_setting('server_version')");
    // Names come out with their schema only if it is not in the path.
    yield* this.rows("SELECT set_config('search_path', '', false)");
    const before = o.dataOnly ? [] : yield* this.before();
    const everything = yield* this.relations();
    // A sequence goes with the table that uses it.
    const owners = new Map((yield* this.rows("SELECT objid::text, refobjid::text FROM pg_depend WHERE classid = 'pg_class'::regclass AND refclassid = 'pg_class'::regclass AND deptype IN ('a', 'i') AND refobjsubid > 0")) as [string, string][]);
    const relations = everything.filter((r) => [r, everything.find((t) => t.oid === owners.get(r.oid))].some((x) => x && o.wanted(x.schema, x.name)));
    const made: Entry[] = [];
    if (!o.dataOnly) for (const r of relations) made.push(...(yield* this.relation(r, relations)));
    const data = o.schemaOnly ? "" : yield* this.data(relations);
    const after = o.dataOnly ? [] : yield* this.after(relations);
    // Who may do what comes last of all.
    after.push(...made.filter((e) => e.type === "ACL"));
    const making = made.filter((e) => e.type !== "ACL");
    const all = [...before, ...making, ...after];
    if (!o.owner) for (const e of all) e.owner = "-";
    // With --create the whole database goes, and its things with it.
    const drops = o.clean && !o.create ? all.map((e) => e.drop).filter(Boolean).reverse().map((d) => `${o.ifExists ? d!.replace(/^(ALTER TABLE|DROP [A-Z ]+?)( ONLY)? (?=[^A-Z])/, "$1 IF EXISTS$2 ").replace(" DROP CONSTRAINT ", " DROP CONSTRAINT IF EXISTS ") : d}\n`).join("") : "";
    const show = (list: Entry[]) => list.map((e) => heading(e) + e.sql + "\n\n").join("");
    return `--
-- PostgreSQL database dump
--

-- Dumped from database version ${version}
-- Dumped by pg_dump version 16.16

${SETTINGS}
${o.create ? `${yield* this.database()}${SETTINGS}\n` : ""}${drops && `${drops}\n`}${show(before)}${relations.some((r) => r.kind === "r") && !o.dataOnly ? "SET default_tablespace = '';\n\nSET default_table_access_method = heap;\n\n" : ""}${show(making)}${data}${show(after)}--
-- PostgreSQL database dump complete
--

`;
  }

  private *database(): Running<string> {
    const [[db, owner, encoding, collate]] = (yield* this.rows("SELECT quote_ident(current_database()), quote_ident(pg_get_userbyid(datdba)), pg_encoding_to_char(encoding), datctype FROM pg_database WHERE datname = current_database()")) as string[][];
    const entry = { name: db, type: "DATABASE", schema: "-", owner: this.o.owner ? owner : "-", sql: "" };
    return `${this.o.clean ? `DROP DATABASE ${this.o.ifExists ? "IF EXISTS " : ""}${db};\n` : ""}${heading(entry)}CREATE DATABASE ${db} WITH TEMPLATE = template0 ENCODING = '${encoding}' LOCALE_PROVIDER = libc LOCALE = '${collate}';\n\n${this.o.owner ? `\nALTER DATABASE ${db} OWNER TO ${owner};\n\n` : ""}\\connect ${db}\n\n`;
  }

  private owned(kind: string, what: string, owner: string): string {
    return this.o.owner ? `\n\nALTER ${kind} ${what} OWNER TO ${owner};` : "";
  }

  /** What tables may need: schemas, types and functions. */
  private *before(): Running<Entry[]> {
    const { o } = this;
    if (o.partial) return [];
    const entries: Entry[] = [];
    for (const [name, owner, acl] of (yield* this.rows(`SELECT quote_ident(n.nspname), quote_ident(pg_get_userbyid(n.nspowner)), n.nspacl::text FROM pg_namespace n WHERE ${USER_SCHEMAS} AND n.nspname <> 'public' ORDER BY 1`)) as [string, string, Cell][])
      entries.push({ name, type: "SCHEMA", schema: "-", owner, sql: `CREATE SCHEMA ${name};\n${this.owned("SCHEMA", name, owner)}${o.privileges && acl ? `\n\n${grants(acl, "SCHEMA", name, owner)}` : ""}`.trimEnd() + "\n", drop: `DROP SCHEMA ${name};` });
    const types = yield* this.rows(`SELECT n.nspname, t.typname, quote_ident(n.nspname) || '.' || quote_ident(t.typname), quote_ident(pg_get_userbyid(t.typowner)), t.typtype::text,
      (SELECT string_agg('    ' || quote_literal(e.enumlabel), E',\\n' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid),
      (SELECT string_agg('\t' || quote_ident(a.attname) || ' ' || format_type(a.atttypid, a.atttypmod), E',\\n' ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid = t.typrelid AND a.attnum > 0),
      format_type(t.typbasetype, t.typtypmod) || coalesce(' DEFAULT ' || t.typdefault, '') || CASE WHEN t.typnotnull THEN ' NOT NULL' ELSE '' END,
      (SELECT string_agg(E'\\n\\tCONSTRAINT ' || quote_ident(c.conname) || ' ' || pg_get_constraintdef(c.oid), '' ORDER BY c.conname) FROM pg_constraint c WHERE c.contypid = t.oid AND c.contype = 'c')
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace LEFT JOIN pg_class c ON c.oid = t.typrelid
      WHERE ${USER_SCHEMAS} AND t.typtype IN ('e', 'c', 'd') AND (t.typrelid = 0 OR c.relkind = 'c') AND ${own("pg_type", "t.oid")} ORDER BY 1, 2`);
    for (const [schema, name, full, owner, kind, labels, fields, base, checks] of types as string[][]) {
      const type = kind === "d" ? "DOMAIN" : "TYPE";
      const sql = kind === "e" ? `CREATE TYPE ${full} AS ENUM (\n${labels}\n);` : kind === "c" ? `CREATE TYPE ${full} AS (\n${fields}\n);` : `CREATE DOMAIN ${full} AS ${base}${checks ?? ""};`;
      entries.push({ name, type, schema, owner, sql: `${sql}\n${this.owned(type, full, owner)}`.trimEnd() + "\n", drop: `DROP ${type} ${full};` });
    }
    const functions = yield* this.rows(`SELECT n.nspname, p.proname || '(' || a.types || ')', quote_ident(n.nspname) || '.' || quote_ident(p.proname) || '(' || a.types || ')', quote_ident(pg_get_userbyid(p.proowner)), p.prokind::text, pg_get_functiondef(p.oid), p.proacl::text
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace, LATERAL (SELECT coalesce(string_agg(format_type(t, NULL), ', ' ORDER BY o), '') AS types FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, o)) a WHERE ${USER_SCHEMAS} AND p.prokind IN ('f', 'p', 'w') AND ${own("pg_proc", "p.oid")} ORDER BY 1, 2`);
    for (const [schema, name, full, owner, kind, definition, acl] of functions as string[][]) {
      const type = kind === "p" ? "PROCEDURE" : "FUNCTION";
      const sql = functionText(definition);
      entries.push({ name, type, schema, owner, sql: `${sql}\n${this.owned(type, full, owner)}${o.privileges && acl ? `\n\n${grants(acl.replace(/(^\{|,)=X\/\w+/g, "$1"), "FUNCTION", full, owner)}` : ""}`.trimEnd() + "\n", drop: `DROP ${type} ${full};` });
    }
    const others = yield* this.rows(`SELECT 'the extension ' || extname FROM pg_extension WHERE extname <> 'plpgsql' UNION ALL SELECT 'the aggregate ' || p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ${USER_SCHEMAS} AND p.prokind = 'a' UNION ALL SELECT 'the operator ' || o.oprname FROM pg_operator o JOIN pg_namespace n ON n.oid = o.oprnamespace WHERE ${USER_SCHEMAS} UNION ALL SELECT 'the event trigger ' || evtname FROM pg_event_trigger`);
    this.unknown.push(...others.map(([x]) => x!));
    return entries;
  }

  /** Tables, sequences and views. A view comes after what it reads. */
  private *relations(): Running<Relation[]> {
    const rows = yield* this.rows(`SELECT c.oid::text, n.nspname, c.relname, c.relkind::text, quote_ident(pg_get_userbyid(c.relowner)), quote_ident(n.nspname) || '.' || quote_ident(c.relname),
      EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'i' AND c.relkind = 'S')::text, obj_description(c.oid, 'pg_class'), (c.relpersistence = 'u')::text
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMAS} AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f') AND c.relpersistence <> 't' AND ${own("pg_class", "c.oid")} ORDER BY n.nspname, c.relname`);
    const all = rows.map(([oid, schema, name, kind, owner, full, identity, comment, unlogged]): Relation => ({ oid: oid!, schema: schema!, name: name!, kind: kind!, owner: owner!, full: full!, identity: identity === "true", comment, unlogged: unlogged === "true" }));
    this.unknown.push(...all.filter((r) => r.kind === "f").map((r) => `the foreign table ${r.name}`));
    const needs = new Map<string, string[]>();
    for (const [view, table] of yield* this.rows("SELECT DISTINCT r.ev_class::text, d.refobjid::text FROM pg_rewrite r JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid AND d.refclassid = 'pg_class'::regclass WHERE d.refobjid <> r.ev_class UNION SELECT inhrelid::text, inhparent::text FROM pg_inherits UNION SELECT a.adrelid::text, d.refobjid::text FROM pg_attrdef a JOIN pg_depend d ON d.classid = 'pg_attrdef'::regclass AND d.objid = a.oid AND d.refclassid = 'pg_class'::regclass WHERE d.refobjid <> a.adrelid")) needs.set(view!, [...(needs.get(view!) ?? []), table!]);
    const ordered: Relation[] = [];
    const place = (r: Relation, path: string[] = []) => {
      if (ordered.includes(r) || path.includes(r.oid)) return;
      for (const id of needs.get(r.oid) ?? []) {
        const other = all.find((x) => x.oid === id);
        if (other) place(other, [...path, r.oid]);
      }
      ordered.push(r);
    };
    all.forEach((r) => place(r));
    return ordered.filter((r) => r.kind !== "f");
  }

  private *relation(r: Relation, all: Relation[]): Running<Entry[]> {
    const { o } = this;
    const base = { name: r.name, schema: r.schema, owner: r.owner };
    const [[acl]] = yield* this.rows(`SELECT relacl::text FROM pg_class WHERE oid = ${r.oid}`);
    const access = o.privileges && acl ? grants(acl, r.kind === "S" ? "SEQUENCE" : "TABLE", r.full, r.owner) : "";
    const extra: Entry[] = access ? [{ ...base, name: `${r.kind === "S" ? "SEQUENCE" : "TABLE"} ${r.name}`, type: "ACL", sql: access }] : [];
    const remark = (kind: string): Entry[] => (r.comment === null ? [] : [{ ...base, name: `${kind} ${r.name}`, type: "COMMENT", sql: `COMMENT ON ${kind} ${r.full} IS ${literal(r.comment)};\n` }]);

    if (r.kind === "S") {
      const sequence = yield* this.rows(`SELECT seqstart, seqincrement, CASE WHEN seqincrement > 0 AND seqmin = 1 THEN 'NO MINVALUE' ELSE 'MINVALUE ' || seqmin END, CASE WHEN seqmax IN (32767, 2147483647, 9223372036854775807) THEN 'NO MAXVALUE' ELSE 'MAXVALUE ' || seqmax END, seqcache, seqcycle::text, format_type(seqtypid, NULL) FROM pg_sequence WHERE seqrelid = ${r.oid}`);
      const [start, step, min, max, cache, cycle, type] = sequence[0] as string[];
      const body = `    START WITH ${start}\n    INCREMENT BY ${step}\n    ${min}\n    ${max}\n    CACHE ${cache}${cycle === "true" ? "\n    CYCLE" : ""}`;
      const [owner] = yield* this.rows(`SELECT t.oid::text, quote_ident(n.nspname) || '.' || quote_ident(t.relname), quote_ident(a.attname), a.attidentity::text FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid JOIN pg_namespace n ON n.oid = t.relnamespace JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid WHERE d.classid = 'pg_class'::regclass AND d.objid = ${r.oid} AND d.deptype IN ('a', 'i')`);
      if (r.identity) {
        if (!owner || !all.some((x) => x.oid === owner[0])) return [];
        return [{ ...base, type: "SEQUENCE", sql: `ALTER TABLE ${owner[1]} ALTER COLUMN ${owner[2]} ADD GENERATED ${owner[3] === "a" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY (\n    SEQUENCE NAME ${r.full}\n${body}\n);\n` }, ...extra];
      }
      return [{ ...base, type: "SEQUENCE", sql: `CREATE SEQUENCE ${r.full}\n${type === "bigint" ? "" : `    AS ${type}\n`}${body};\n${this.owned("SEQUENCE", r.full, r.owner)}`.trimEnd() + "\n", drop: `DROP SEQUENCE ${r.full};` }, ...extra];
    }
    if (r.kind === "v" || r.kind === "m") {
      const kind = r.kind === "v" ? "VIEW" : "MATERIALIZED VIEW";
      const [[definition, late]] = yield* this.rows(`SELECT pg_get_viewdef(${r.oid}), EXISTS (SELECT 1 FROM pg_rewrite r JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid AND d.refclassid = 'pg_constraint'::regclass WHERE r.ev_class = ${r.oid})::text`);
      if (late === "true" && r.kind === "v") {
        // It groups by a primary key, which is made after the data: until then it is a view with no rows.
        this.late.push({ ...base, name: `${r.name} _RETURN`, type: "RULE", sql: `CREATE OR REPLACE VIEW ${r.full} AS\n${definition}\n` });
        const columns = yield* this.rows(`SELECT quote_ident(attname), format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = ${r.oid} AND attnum > 0 ORDER BY attnum`);
        const stub = `CREATE VIEW ${r.full} AS\nSELECT\n${columns.map(([name, type]) => `    NULL::${type} AS ${name}`).join(",\n")};\n`;
        return [{ ...base, type: kind, sql: `${stub}${this.owned(kind, r.full, r.owner)}`.trimEnd() + "\n", drop: `DROP ${kind} ${r.full};` }, ...remark(kind), ...extra];
      }
      return [{ ...base, type: kind, sql: `CREATE ${kind} ${r.full} AS\n${definition!.replace(/;$/, "")}${r.kind === "m" ? "\n  WITH NO DATA" : ""};\n${this.owned(kind, r.full, r.owner)}`.trimEnd() + "\n", drop: `DROP ${kind} ${r.full};` }, ...remark(kind), ...extra];
    }

    const columns = yield* this.rows(`SELECT quote_ident(a.attname), format_type(a.atttypid, a.atttypmod), pg_get_expr(d.adbin, d.adrelid), a.attnotnull::text, a.attgenerated::text, a.attislocal::text, col_description(a.attrelid, a.attnum),
      (SELECT quote_ident(cn.nspname) || '.' || quote_ident(co.collname) FROM pg_collation co JOIN pg_namespace cn ON cn.oid = co.collnamespace JOIN pg_type t ON t.oid = a.atttypid WHERE co.oid = a.attcollation AND a.attcollation <> t.typcollation)
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = ${r.oid} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`);
    const checks = yield* this.rows(`SELECT quote_ident(conname), pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = ${r.oid} AND contype = 'c' AND conislocal ORDER BY conname`);
    const [[partOf, bound, key]] = yield* this.rows(`SELECT (SELECT string_agg(quote_ident(pn.nspname) || '.' || quote_ident(p.relname), ', ' ORDER BY i.inhseqno) FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhparent JOIN pg_namespace pn ON pn.oid = p.relnamespace WHERE i.inhrelid = c.oid), pg_get_expr(c.relpartbound, c.oid), CASE WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END FROM pg_class c WHERE c.oid = ${r.oid}`);
    const items = [
      ...columns.filter(([, , , , , local]) => local === "true" || bound).map(([name, type, value, required, generated, , , collation]) => `${name} ${type}${collation ? ` COLLATE ${collation}` : ""}${value === null ? "" : generated === "s" ? ` GENERATED ALWAYS AS ${value} STORED` : generated === "v" ? ` GENERATED ALWAYS AS ${value}` : ` DEFAULT ${value}`}${required === "true" ? " NOT NULL" : ""}`),
      ...checks.map(([name, definition]) => `CONSTRAINT ${name} ${definition}`),
    ];
    const sql = `CREATE ${r.unlogged ? "UNLOGGED " : ""}TABLE ${r.full} (${items.length > 0 ? `\n    ${items.join(",\n    ")}\n` : "\n"})${partOf && !bound ? `\nINHERITS (${partOf})` : ""}${key ? `\nPARTITION BY ${key}` : ""};\n${this.owned("TABLE", r.full, r.owner)}`.trimEnd() + "\n";
    const comments = columns.filter(([, , , , , , comment]) => comment !== null).map(([name, , , , , , comment]): Entry => ({ ...base, name: `COLUMN ${r.name}.${name}`, type: "COMMENT", sql: `COMMENT ON COLUMN ${r.full}.${name} IS ${literal(comment!)};\n` }));
    const attach: Entry[] = bound ? [{ ...base, type: "TABLE ATTACH", sql: `ALTER TABLE ONLY ${partOf} ATTACH PARTITION ${r.full} ${bound};\n` }] : [];
    return [{ ...base, type: "TABLE", sql, drop: `DROP TABLE ${r.full};` }, ...remark("TABLE"), ...comments, ...attach, ...extra];
  }

  private *data(relations: Relation[]): Running<string> {
    let text = "";
    const base = (r: Relation) => ({ name: r.name, schema: r.schema, owner: this.o.owner ? r.owner : "-" });
    const inOrder = [...relations].sort((a, b) => (`${a.schema}\0${a.name}` < `${b.schema}\0${b.name}` ? -1 : 1));
    const tables = inOrder.filter((x) => x.kind === "r");
    if (this.o.dataOnly) {
      // The foreign keys are there already: what they lead to goes first.
      const keys = yield* this.rows("SELECT conrelid::text, confrelid::text FROM pg_constraint WHERE contype = 'f' AND conrelid <> confrelid");
      const rank = (oid: string, depth = 0): number => (depth > tables.length ? depth : Math.max(0, ...keys.filter(([from]) => from === oid).map(([, to]) => rank(to!, depth + 1) + 1)));
      const ranks = new Map(tables.map((t) => [t.oid, rank(t.oid)]));
      tables.sort((a, b) => ranks.get(a.oid)! - ranks.get(b.oid)!);
    }
    for (const r of tables) {
      const columns = (yield* this.rows(`SELECT quote_ident(attname), format_type(CASE WHEN t.typbasetype = 0 THEN t.oid ELSE t.typbasetype END, NULL), attidentity::text, attgenerated::text FROM pg_attribute JOIN pg_type t ON t.oid = atttypid WHERE attrelid = ${r.oid} AND attnum > 0 AND NOT attisdropped ORDER BY attnum`)) as string[][];
      const names = columns.filter(([, , , generated]) => generated === "").map(([n]) => n).join(", ");
      text += heading({ ...base(r), type: "TABLE DATA", sql: "" }, true);
      if (!this.o.inserts) {
        const sql = `COPY ${r.full}${names ? ` (${names})` : ""} TO STDOUT`;
        const [result] = (yield* settled(this.session.query(sql))).results;
        if (result.error) throw new PgError(result.error);
        text += `${sql.replace("TO STDOUT", "FROM stdin")};\n${result.copied ?? ""}\\.\n\n\n`;
        continue;
      }
      const rows = names ? yield* this.rows(`SELECT ${columns.map(([n]) => n).join(", ")} FROM ONLY ${r.full}`) : [];
      const always = columns.some(([, , identity]) => identity === "a") ? " OVERRIDING SYSTEM VALUE" : "";
      const value = (cell: Cell, i: number) => (columns[i][3] !== "" ? "DEFAULT" : cell === null ? "NULL" : /^(?:smallint|integer|bigint|oid|real|double precision|numeric)$/.test(columns[i][1]) && /^[-\d.eE+]+$/.test(cell) ? cell : columns[i][1] === "boolean" ? (cell === "t" ? "true" : "false") : literal(cell));
      text += rows.map((row) => `INSERT INTO ${r.full}${this.o.columnInserts ? ` (${columns.map(([n]) => n).join(", ")})` : ""}${always} VALUES (${row.map(value).join(", ")});\n`).join("") + "\n\n";
    }
    for (const r of inOrder.filter((x) => x.kind === "S")) {
      const [[last, called]] = yield* this.rows(`SELECT last_value, is_called::text FROM ${r.full}`);
      text += `${heading({ ...base(r), type: "SEQUENCE SET", sql: "" })}SELECT pg_catalog.setval(${literal(r.full)}, ${last}, ${called});\n\n\n`;
    }
    return text;
  }

  /** What is quicker, or only possible, once the rows are there. */
  private *after(relations: Relation[]): Running<Entry[]> {
    const tables = relations.filter((r) => "rpm".includes(r.kind));
    if (tables.length === 0) return this.late;
    const ids = tables.map((t) => t.oid).join(", ");
    const of = (oid: Cell) => tables.find((t) => t.oid === oid)!;
    const entries: Entry[] = [];
    const add = (oid: Cell, name: string, type: string, sql: string, drop?: string) => entries.push({ name, type, schema: of(oid).schema, owner: of(oid).owner, sql: `${sql}\n`, drop });

    for (const [oid, column, sequence, name] of yield* this.rows(`SELECT t.oid::text, quote_ident(a.attname), quote_ident(n.nspname) || '.' || quote_ident(s.relname), s.relname FROM pg_depend d JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S' JOIN pg_namespace n ON n.oid = s.relnamespace JOIN pg_class t ON t.oid = d.refobjid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid WHERE d.classid = 'pg_class'::regclass AND d.deptype = 'a' AND t.oid IN (${ids}) ORDER BY 4`)) add(oid, name!, "SEQUENCE OWNED BY", `ALTER SEQUENCE ${sequence} OWNED BY ${of(oid).full}.${column};`);
    const constraint = (type: string) => (row: Cell[]) => {
      const [oid, name, definition, only] = row;
      add(oid, `${of(oid).name} ${name}`, type, `ALTER TABLE${only === "true" ? " ONLY" : ""} ${of(oid).full}\n    ADD CONSTRAINT ${quoted(name!)} ${definition};`, `ALTER TABLE${only === "true" ? " ONLY" : ""} ${of(oid).full} DROP CONSTRAINT ${quoted(name!)};`);
    };
    const constraints = (kinds: string, order: string) => `SELECT c.conrelid::text, c.conname, pg_get_constraintdef(c.oid), 'true' FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.conrelid IN (${ids}) AND c.contype IN (${kinds}) AND c.conparentid = 0 ORDER BY ${order}`;
    (yield* this.rows(constraints("'p', 'u', 'x'", "t.relname, c.conname"))).forEach(constraint("CONSTRAINT"));
    for (const [oid, name, definition] of yield* this.rows(`SELECT i.indrelid::text, c.relname, pg_get_indexdef(c.oid) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid IN (${ids}) AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = c.oid AND k.contype IN ('p', 'u', 'x')) AND NOT c.relispartition ORDER BY c.relname`)) add(oid, name!, "INDEX", `${definition};`, `DROP INDEX ${quoted(of(oid).schema)}.${quoted(name!)};`);
    entries.push(...this.late);
    for (const [oid, name, definition] of yield* this.rows(`SELECT tgrelid::text, tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (${ids}) ORDER BY tgname`)) add(oid, `${of(oid).name} ${name}`, "TRIGGER", `${definition};`, `DROP TRIGGER ${quoted(name!)} ON ${of(oid).full};`);
    (yield* this.rows(constraints("'f'", "t.relname, c.conname"))).forEach(constraint("FK CONSTRAINT"));
    for (const t of tables.filter((x) => x.kind === "m")) if (!this.o.schemaOnly) entries.push({ name: t.name, type: "MATERIALIZED VIEW DATA", schema: t.schema, owner: t.owner, sql: `REFRESH MATERIALIZED VIEW ${t.full};\n` });
    const secured = yield* this.rows(`SELECT 'the row security of ' || relname FROM pg_class WHERE relrowsecurity AND oid IN (${ids}) UNION ALL SELECT 'the rule ' || rulename FROM pg_rewrite WHERE rulename <> '_RETURN' AND ev_class IN (${ids})`);
    this.unknown.push(...secured.map(([x]) => x!));
    return entries;
  }
}

const quoted = (name: string) => (/^[a-z_][a-z0-9_]*$/.test(name) ? name : quoteName(name));


export const pgDump = (server: PgServer): Command => ({
  name: "pg_dump",
  description: "Write a database as the SQL that makes it again",
  ownHelp: true,
  execute: () => [],
  *run(args: string[], session: ShellSession, io: ProcessIO): Running<number | void> {
    const f = readOptions("pg_dump", args, SPEC, PG_DUMP_USAGE, session, io);
    if (!f) return;
    const fail = (text: string) => {
      complain(io, `pg_dump: error: ${text}`);
      return 1;
    };
    if (f.operands.length > 1) return fail(`too many command-line arguments (first is "${f.operands[1]}")\npg_dump: hint: Try "pg_dump --help" for more information.`);
    const format = f.get("F", "format") ?? "p";
    if (!["p", "plain"].includes(format)) return fail(/^(?:c|custom|d|directory|t|tar)$/.test(format) ? `the format "${format}" is not in this playground, only plain text` : `invalid output format "${format}" specified`);
    const [schemaOnly, dataOnly] = [f.has("s", "schema-only"), f.has("a", "data-only")];
    if (schemaOnly && dataOnly) return fail("options -s/--schema-only and -a/--data-only cannot be used together");
    if (dataOnly && f.has("c", "clean")) return fail("options -c/--clean and -a/--data-only cannot be used together");
    if (f.has("if-exists") && !f.has("c", "clean")) return fail("option --if-exists requires option -c/--clean");
    const [tables, schemas, without] = [f.all("t", "table"), f.all("n", "schema"), f.all("T", "exclude-table")].map((l) => l.map(matcher));

    const connection = yield* connect("pg_dump", session, server, f, f.get("d", "dbname") ?? f.operands[0], io);
    if (!connection) return 1;
    try {
      let found = false;
      const columnInserts = f.has("column-inserts", "attribute-inserts");
      const dump = new Dump(connection, {
        schemaOnly, dataOnly, columnInserts,
        owner: !f.has("O", "no-owner"),
        privileges: !f.has("x", "no-privileges", "no-acl"),
        clean: f.has("c", "clean"),
        ifExists: f.has("if-exists"),
        create: f.has("C", "create"),
        inserts: columnInserts || f.has("inserts"),
        partial: tables.length > 0 || schemas.length > 0,
        wanted: (schema, name) => {
          const chosen = (tables.length === 0 || tables.some((t) => t(schema, name))) && (schemas.length === 0 || schemas.some((s) => s("", schema)));
          found ||= chosen;
          return chosen && !without.some((t) => t(schema, name));
        },
      });
      const text = yield* dump.write();
      if (!found && (tables.length > 0 || schemas.length > 0)) return fail(`no matching ${tables.length > 0 ? "tables" : "schemas"} were found`);
      const file = f.get("f", "file");
      const problem = file === undefined ? null : session.openForWrite(file, false);
      if (problem) return fail(`could not open output file "${file}": ${problem}`);
      if (file === undefined) io.write([rawText(text)]);
      else session.append(session.resolvePath(file), text);
      if (dump.unknown.length > 0) io.write([noteLine(`This pg_dump leaves out what it cannot write yet: ${dump.unknown.join(", ")}.`)]);
      return 0;
    } catch (e) {
      if (e instanceof PgError) return fail(`query failed: ${problemOf(e.report)}`);
      if (e instanceof ConnectionLost) return fail("server closed the connection unexpectedly");
      throw e;
    } finally {
      void connection.close();
    }
  },
});
