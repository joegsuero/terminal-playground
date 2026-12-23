/**
 * \d and its family, after describe.c of PostgreSQL 16: the same questions to
 * the catalog, so the answers are laid out as in the real one. Where the
 * catalog changed since (\l, \dO), the question is that of a later psql.
 */
import type { Running } from "../process";
import type { Table } from "./print";
import { isRight, Psql } from "./psql";
import type { Arguments } from "./scan";

/** A string of SQL. */
const text = (s: string) => (s.includes("\\") ? `E'${s.replace(/\\/g, "\\\\").replace(/'/g, "''")}'` : `'${s.replace(/'/g, "''")}'`);

/** The parts of a pattern (database, schema, name) as regular expressions. */
const regexps = (pattern: string): string[] => {
  const parts = [""];
  let quoted = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '"') {
      if (quoted && pattern[i + 1] === '"') parts[parts.length - 1] += pattern[i++];
      else quoted = !quoted;
    } else if (c === "." && !quoted) parts.push("");
    else {
      const special = quoted ? /[|*+?()[\]{}.^$\\]/.test(c) : c === "$";
      parts[parts.length - 1] += special ? `\\${c}` : quoted ? c : c === "*" ? ".*" : c === "?" ? "." : c.toLowerCase();
    }
  }
  return parts.map((p) => `^(${p})$`);
};

interface Names {
  /** The columns a pattern is compared with. */
  name: string;
  other?: string;
  schema?: string;
  /** What tells whether it is found without its schema. */
  visible?: string;
}

/** Conditions for a pattern, and whether it was one. */
const matching = (pattern: string | undefined, n: Names): string[] => {
  const parts = pattern === undefined ? [] : regexps(pattern);
  const name = parts.pop();
  const schema = parts.pop();
  const like = (column: string, regexp: string) => `${column} OPERATOR(pg_catalog.~) ${text(regexp)} COLLATE pg_catalog.default`;
  const where: string[] = [];
  if (name && name !== "^(.*)$") where.push(n.other ? `(${like(n.name, name)}\n        OR ${like(n.other, name)})` : like(n.name, name));
  if (schema && n.schema && schema !== "^(.*)$") where.push(like(n.schema, schema));
  if (!schema && n.visible) where.push(n.visible);
  return where;
};

const EXCLUDED = ["n.nspname <> 'pg_catalog'", "n.nspname <> 'information_schema'"];
const whereClause = (conditions: string[]) => (conditions.length > 0 ? `WHERE ${conditions.join("\n  AND ")}\n` : "");

/** What follows the letters of a command: \dtS+x. */
interface Flags {
  system: boolean;
  verbose: boolean;
  /** Other letters: the n of \dfn. */
  kinds: string;
}

/** One of the simple lists: a query and a title. */
interface List {
  title: string;
  select: (f: Flags) => string[];
  from: (f: Flags) => string;
  where?: (f: Flags) => string[];
  names: Names;
  order?: string;
  /** The objects of PostgreSQL itself are left out unless asked for. */
  hides?: boolean;
}

const acl = (column: string) => `pg_catalog.array_to_string(${column}, E'\\n') AS "Access privileges"`;
const owner = (column: string) => `pg_catalog.pg_get_userbyid(${column}) AS "Owner"`;
const NAMESPACE = (column: string) => `     LEFT JOIN pg_catalog.pg_namespace n ON n.oid = ${column}`;

const FUNCTION_KINDS: Record<string, string> = { a: "p.prokind = 'a'", w: "p.prokind = 'w'", p: "p.prokind = 'p'", t: "p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype" };

const LISTS: Record<string, List> = {
  df: {
    title: "List of functions",
    select: ({ verbose }) => [
      `n.nspname as "Schema"`,
      `p.proname as "Name"`,
      `pg_catalog.pg_get_function_result(p.oid) as "Result data type"`,
      `pg_catalog.pg_get_function_arguments(p.oid) as "Argument data types"`,
      `CASE p.prokind\n  WHEN 'a' THEN 'agg'\n  WHEN 'w' THEN 'window'\n  WHEN 'p' THEN 'proc'\n  ELSE 'func'\n END as "Type"`,
      ...(verbose
        ? [
            `CASE\n  WHEN p.provolatile = 'i' THEN 'immutable'\n  WHEN p.provolatile = 's' THEN 'stable'\n  WHEN p.provolatile = 'v' THEN 'volatile'\n END as "Volatility"`,
            `CASE\n  WHEN p.proparallel = 'r' THEN 'restricted'\n  WHEN p.proparallel = 's' THEN 'safe'\n  WHEN p.proparallel = 'u' THEN 'unsafe'\n END as "Parallel"`,
            owner("p.proowner"),
            `CASE WHEN prosecdef THEN 'definer' ELSE 'invoker' END AS "Security"`,
            acl("p.proacl"),
            `l.lanname as "Language"`,
            `CASE WHEN l.lanname IN ('internal', 'c') THEN p.prosrc END as "Internal name"`,
            `pg_catalog.obj_description(p.oid, 'pg_proc') as "Description"`,
          ]
        : []),
    ],
    from: ({ verbose }) => `pg_catalog.pg_proc p\n${NAMESPACE("p.pronamespace")}${verbose ? "\n     LEFT JOIN pg_catalog.pg_language l ON l.oid = p.prolang" : ""}`,
    where: ({ kinds }) => {
      if (!kinds) return [];
      const others = Object.entries(FUNCTION_KINDS).filter(([k]) => !kinds.includes(k)).map(([, sql]) => `NOT ${sql}`);
      return kinds.includes("n") ? others : [`(${[...kinds].map((k) => FUNCTION_KINDS[k]).join("\n       OR ")})`];
    },
    names: { name: "p.proname", schema: "n.nspname", visible: "pg_catalog.pg_function_is_visible(p.oid)" },
    order: "1, 2, 4",
    hides: true,
  },
  da: {
    title: "List of aggregate functions",
    select: () => [
      `n.nspname as "Schema"`,
      `p.proname AS "Name"`,
      `pg_catalog.format_type(p.prorettype, NULL) AS "Result data type"`,
      `CASE WHEN p.pronargs = 0\n    THEN CAST('*' AS pg_catalog.text)\n    ELSE pg_catalog.pg_get_function_arguments(p.oid)\n  END AS "Argument data types"`,
      `pg_catalog.obj_description(p.oid, 'pg_proc') as "Description"`,
    ],
    from: () => `pg_catalog.pg_proc p\n${NAMESPACE("p.pronamespace")}`,
    where: () => ["p.prokind = 'a'"],
    names: { name: "p.proname", schema: "n.nspname", visible: "pg_catalog.pg_function_is_visible(p.oid)" },
    order: "1, 2, 4",
    hides: true,
  },
  do: {
    title: "List of operators",
    select: ({ verbose }) => [
      `n.nspname as "Schema"`,
      `o.oprname AS "Name"`,
      `CASE WHEN o.oprkind='l' THEN NULL ELSE pg_catalog.format_type(o.oprleft, NULL) END AS "Left arg type"`,
      `CASE WHEN o.oprkind='r' THEN NULL ELSE pg_catalog.format_type(o.oprright, NULL) END AS "Right arg type"`,
      `pg_catalog.format_type(o.oprresult, NULL) AS "Result type"`,
      ...(verbose ? [`o.oprcode AS "Function"`] : []),
      `coalesce(pg_catalog.obj_description(o.oid, 'pg_operator'),\n           pg_catalog.obj_description(o.oprcode, 'pg_proc')) AS "Description"`,
    ],
    from: () => `pg_catalog.pg_operator o\n${NAMESPACE("o.oprnamespace")}`,
    names: { name: "o.oprname", schema: "n.nspname", visible: "pg_catalog.pg_operator_is_visible(o.oid)" },
    order: "1, 2, 3, 4",
    hides: true,
  },
  dn: {
    title: "List of schemas",
    select: ({ verbose }) => [`n.nspname AS "Name"`, owner("n.nspowner"), ...(verbose ? [acl("n.nspacl"), `pg_catalog.obj_description(n.oid, 'pg_namespace') AS "Description"`] : [])],
    from: () => "pg_catalog.pg_namespace n",
    names: { name: "n.nspname" },
  },
  dT: {
    title: "List of data types",
    select: ({ verbose }) => [
      `n.nspname as "Schema"`,
      `pg_catalog.format_type(t.oid, NULL) AS "Name"`,
      ...(verbose
        ? [
            `t.typname AS "Internal name"`,
            `CASE WHEN t.typrelid != 0\n      THEN CAST('tuple' AS pg_catalog.text)\n    WHEN t.typlen < 0\n      THEN CAST('var' AS pg_catalog.text)\n    ELSE CAST(t.typlen AS pg_catalog.text)\n  END AS "Size"`,
            `pg_catalog.array_to_string(\n      ARRAY(\n          SELECT e.enumlabel\n          FROM pg_catalog.pg_enum e\n          WHERE e.enumtypid = t.oid\n          ORDER BY e.enumsortorder\n      ),\n      E'\\n'\n  ) AS "Elements"`,
            owner("t.typowner"),
            acl("t.typacl"),
          ]
        : []),
      `pg_catalog.obj_description(t.oid, 'pg_type') as "Description"`,
    ],
    from: () => `pg_catalog.pg_type t\n${NAMESPACE("t.typnamespace")}`,
    where: () => ["(t.typrelid = 0 OR (SELECT c.relkind = 'c' FROM pg_catalog.pg_class c WHERE c.oid = t.typrelid))", "NOT EXISTS(SELECT 1 FROM pg_catalog.pg_type el WHERE el.oid = t.typelem AND el.typarray = t.oid)"],
    names: { name: "t.typname", other: "pg_catalog.format_type(t.oid, NULL)", schema: "n.nspname", visible: "pg_catalog.pg_type_is_visible(t.oid)" },
    order: "1, 2",
    hides: true,
  },
  dD: {
    title: "List of domains",
    select: ({ verbose }) => [
      `n.nspname as "Schema"`,
      `t.typname as "Name"`,
      `pg_catalog.format_type(t.typbasetype, t.typtypmod) as "Type"`,
      `(SELECT c.collname FROM pg_catalog.pg_collation c, pg_catalog.pg_type bt\n        WHERE c.oid = t.typcollation AND bt.oid = t.typbasetype AND t.typcollation <> bt.typcollation) as "Collation"`,
      `CASE WHEN t.typnotnull THEN 'not null' END as "Nullable"`,
      `t.typdefault as "Default"`,
      // A later server also keeps NOT NULL as a constraint, which has its own column here.
      `pg_catalog.array_to_string(ARRAY(\n         SELECT pg_catalog.pg_get_constraintdef(r.oid, true) FROM pg_catalog.pg_constraint r WHERE t.oid = r.contypid AND r.contype = 'c'\n       ), ' ') as "Check"`,
      ...(verbose ? [acl("t.typacl"), `pg_catalog.obj_description(t.oid, 'pg_type') as "Description"`] : []),
    ],
    from: () => `pg_catalog.pg_type t\n${NAMESPACE("t.typnamespace")}`,
    where: () => ["t.typtype = 'd'"],
    names: { name: "t.typname", schema: "n.nspname", visible: "pg_catalog.pg_type_is_visible(t.oid)" },
    order: "1, 2",
    hides: true,
  },
  dp: {
    title: "Access privileges",
    select: () => [
      `n.nspname as "Schema"`,
      `c.relname as "Name"`,
      `CASE c.relkind WHEN 'r' THEN 'table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'S' THEN 'sequence' WHEN 'f' THEN 'foreign table' WHEN 'p' THEN 'partitioned table' END as "Type"`,
      acl("c.relacl"),
      `pg_catalog.array_to_string(ARRAY(\n    SELECT attname || E':\\n  ' || pg_catalog.array_to_string(attacl, E'\\n  ')\n    FROM pg_catalog.pg_attribute a\n    WHERE attrelid = c.oid AND NOT attisdropped AND attacl IS NOT NULL\n  ), E'\\n') AS "Column privileges"`,
      `pg_catalog.array_to_string(ARRAY(
    SELECT polname
    || CASE WHEN NOT polpermissive THEN E' (RESTRICTIVE)' ELSE '' END
    || CASE WHEN polcmd != '*' THEN E' (' || polcmd::pg_catalog.text || E'):' ELSE E':' END
    || CASE WHEN polqual IS NOT NULL THEN E'\\n  (u): ' || pg_catalog.pg_get_expr(polqual, polrelid) ELSE E'' END
    || CASE WHEN polwithcheck IS NOT NULL THEN E'\\n  (c): ' || pg_catalog.pg_get_expr(polwithcheck, polrelid) ELSE E'' END
    || CASE WHEN polroles <> '{0}' THEN E'\\n  to: ' || pg_catalog.array_to_string(ARRAY(SELECT rolname FROM pg_catalog.pg_roles WHERE oid = ANY (polroles) ORDER BY 1), E', ') ELSE E'' END
    FROM pg_catalog.pg_policy pol
    WHERE polrelid = c.oid), E'\\n')
    AS "Policies"`,
    ],
    from: () => `pg_catalog.pg_class c\n${NAMESPACE("c.relnamespace")}`,
    where: () => ["c.relkind IN ('r','v','m','S','f','p')"],
    names: { name: "c.relname", schema: "n.nspname", visible: "pg_catalog.pg_table_is_visible(c.oid)" },
    order: "1, 2",
    hides: true,
  },
  ddp: {
    title: "Default access privileges",
    select: () => [owner("d.defaclrole"), `n.nspname AS "Schema"`, `CASE d.defaclobjtype WHEN 'r' THEN 'table' WHEN 'S' THEN 'sequence' WHEN 'f' THEN 'function' WHEN 'T' THEN 'type' WHEN 'n' THEN 'schema' END AS "Type"`, acl("d.defaclacl")],
    from: () => `pg_catalog.pg_default_acl d\n${NAMESPACE("d.defaclnamespace")}`,
    names: { name: "pg_catalog.pg_get_userbyid(d.defaclrole)", schema: "n.nspname" },
    order: "1, 2, 3",
  },
  drg: {
    title: "List of role grants",
    select: () => [`m.rolname AS "Role name"`, `r.rolname AS "Member of"`, `pg_catalog.concat_ws(', ',\n    CASE WHEN pam.admin_option THEN 'ADMIN' END,\n    CASE WHEN pam.inherit_option THEN 'INHERIT' END,\n    CASE WHEN pam.set_option THEN 'SET' END\n  ) AS "Options"`, `g.rolname AS "Grantor"`],
    from: () => `pg_catalog.pg_roles m\n     JOIN pg_catalog.pg_auth_members pam ON (pam.member = m.oid)\n     LEFT JOIN pg_catalog.pg_roles r ON (pam.roleid = r.oid)\n     LEFT JOIN pg_catalog.pg_roles g ON (pam.grantor = g.oid)`,
    names: { name: "m.rolname" },
    order: "1, 2, 4",
  },
  dx: {
    title: "List of installed extensions",
    select: () => [`e.extname AS "Name"`, `e.extversion AS "Version"`, `n.nspname AS "Schema"`, `c.description AS "Description"`],
    from: () => `pg_catalog.pg_extension e LEFT JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace LEFT JOIN pg_catalog.pg_description c ON c.objoid = e.oid AND c.classoid = 'pg_catalog.pg_extension'::pg_catalog.regclass`,
    names: { name: "e.extname" },
  },
  db: {
    title: "List of tablespaces",
    select: ({ verbose }) => [
      `spcname AS "Name"`,
      owner("spcowner"),
      `pg_catalog.pg_tablespace_location(oid) AS "Location"`,
      ...(verbose ? [acl("spcacl"), `spcoptions AS "Options"`, `pg_catalog.pg_size_pretty(pg_catalog.pg_tablespace_size(oid)) AS "Size"`, `pg_catalog.shobj_description(oid, 'pg_tablespace') AS "Description"`] : []),
    ],
    from: () => "pg_catalog.pg_tablespace",
    names: { name: "spcname" },
  },
  dL: {
    title: "List of languages",
    select: ({ verbose }) => [
      `l.lanname AS "Name"`,
      owner("l.lanowner"),
      `l.lanpltrusted AS "Trusted"`,
      ...(verbose ? [`NOT l.lanispl AS "Internal language"`, `l.lanplcallfoid::pg_catalog.regprocedure AS "Call handler"`, `l.lanvalidator::pg_catalog.regprocedure AS "Validator"`, `l.laninline::pg_catalog.regprocedure AS "Inline handler"`, acl("l.lanacl")] : []),
      `d.description AS "Description"`,
    ],
    from: () => "pg_catalog.pg_language l\nLEFT JOIN pg_catalog.pg_description d\n  ON d.classoid = l.tableoid AND d.objoid = l.oid\n  AND d.objsubid = 0",
    where: ({ system }) => (system ? [] : ["l.lanplcallfoid != 0"]),
    names: { name: "l.lanname" },
  },
  dA: {
    title: "List of access methods",
    select: ({ verbose }) => [`amname AS "Name"`, `CASE amtype WHEN 'i' THEN 'Index' WHEN 't' THEN 'Table' END AS "Type"`, ...(verbose ? [`amhandler AS "Handler"`, `pg_catalog.obj_description(oid, 'pg_am') AS "Description"`] : [])],
    from: () => "pg_catalog.pg_am",
    names: { name: "amname" },
  },
  dO: {
    title: "List of collations",
    select: ({ verbose }) => [
      `n.nspname AS "Schema"`,
      `c.collname AS "Name"`,
      `CASE c.collprovider WHEN 'd' THEN 'default' WHEN 'b' THEN 'builtin' WHEN 'c' THEN 'libc' WHEN 'i' THEN 'icu' END AS "Provider"`,
      `c.collcollate AS "Collate"`,
      `c.collctype AS "Ctype"`,
      `c.colllocale AS "Locale"`,
      `c.collicurules AS "ICU Rules"`,
      `CASE WHEN c.collisdeterministic THEN 'yes' ELSE 'no' END AS "Deterministic?"`,
      ...(verbose ? [`pg_catalog.obj_description(c.oid, 'pg_collation') AS "Description"`] : []),
    ],
    from: () => `pg_catalog.pg_collation c\n${NAMESPACE("c.collnamespace")}`,
    where: () => ["c.collencoding IN (-1, pg_catalog.pg_char_to_encoding(pg_catalog.getdatabaseencoding()))"],
    names: { name: "c.collname", schema: "n.nspname", visible: "pg_catalog.pg_collation_is_visible(c.oid)" },
    order: "1, 2",
    hides: true,
  },
  dF: {
    title: "List of text search configurations",
    select: () => [`n.nspname as "Schema"`, `c.cfgname as "Name"`, `pg_catalog.obj_description(c.oid, 'pg_ts_config') as "Description"`],
    from: () => `pg_catalog.pg_ts_config c\n${NAMESPACE("c.cfgnamespace")}`,
    names: { name: "c.cfgname", schema: "n.nspname", visible: "pg_catalog.pg_ts_config_is_visible(c.oid)" },
    order: "1, 2",
  },
  dy: {
    title: "List of event triggers",
    select: ({ verbose }) => [
      `evtname as "Name"`,
      `evtevent as "Event"`,
      owner("e.evtowner"),
      `case evtenabled when 'O' then 'enabled'  when 'R' then 'replica'  when 'A' then 'always'  when 'D' then 'disabled' end as "Enabled"`,
      `e.evtfoid::pg_catalog.regproc as "Function"`,
      `pg_catalog.array_to_string(array(select x from pg_catalog.unnest(evttags) as t(x)), ', ') as "Tags"`,
      ...(verbose ? [`pg_catalog.obj_description(e.oid, 'pg_event_trigger') as "Description"`] : []),
    ],
    from: () => "pg_catalog.pg_event_trigger e",
    names: { name: "evtname" },
  },
  l: {
    title: "List of databases",
    select: ({ verbose }) => [
      `d.datname as "Name"`,
      owner("d.datdba"),
      `pg_catalog.pg_encoding_to_char(d.encoding) as "Encoding"`,
      `CASE d.datlocprovider WHEN 'b' THEN 'builtin' WHEN 'c' THEN 'libc' WHEN 'i' THEN 'icu' END AS "Locale Provider"`,
      `d.datcollate as "Collate"`,
      `d.datctype as "Ctype"`,
      `d.datlocale as "Locale"`,
      `d.daticurules as "ICU Rules"`,
      acl("d.datacl"),
      ...(verbose
        ? [
            `CASE WHEN pg_catalog.has_database_privilege(d.datname, 'CONNECT')\n       THEN pg_catalog.pg_size_pretty(pg_catalog.pg_database_size(d.datname))\n       ELSE 'No Access'\n  END as "Size"`,
            `t.spcname as "Tablespace"`,
            `pg_catalog.shobj_description(d.oid, 'pg_database') as "Description"`,
          ]
        : []),
    ],
    from: ({ verbose }) => `pg_catalog.pg_database d${verbose ? "\n  JOIN pg_catalog.pg_tablespace t on d.dattablespace = t.oid" : ""}`,
    names: { name: "d.datname" },
  },
};

/** The commands with these letters, and what may follow them. */
export const DESCRIBES: Record<string, string> = {
  d: "tables, views and sequences, or one in detail", dt: "tables", di: "indexes", dv: "views", dm: "materialized views", ds: "sequences", dE: "foreign tables", du: "roles", dg: "roles", dconfig: "configuration parameters",
  ...Object.fromEntries(Object.entries(LISTS).map(([name, l]) => [name, l.title.replace(/^List of /, "").toLowerCase()])),
};

/** Run one of the lists with the pattern and the flags that were typed. */
export function* describeObjects(psql: Psql, args: Arguments, rest: string, body: (pattern: string | undefined, flags: Flags) => Running<boolean>, kinds = ""): Running<boolean> {
  const pattern = args.text("pattern");
  const parts = pattern === undefined ? [] : regexps(pattern);
  if (parts.length > 3) return psql.fail(`improper qualified name (too many dotted names): ${pattern}`);
  if (parts.length === 3 && parts[0] !== `^(${psql.session!.database})$`) return psql.fail(`cross-database references are not implemented: ${pattern}`);
  const before = psql.print.expanded;
  if (rest.includes("x")) psql.print.expanded = "on";
  try {
    return yield* body(pattern, { system: rest.includes("S"), verbose: rest.includes("+"), kinds });
  } finally {
    psql.print.expanded = before;
  }
}

const RELATION_LETTERS: Record<string, string> = { t: "rp", i: "iI", v: "v", m: "m", s: "S", E: "f" };

/** The body of \\dt, \\dfn+, \\d orders... and what may follow its letters; undefined when there is no such command. */
export const findDescribe = (name: string): ((psql: Psql, args: Arguments) => Running<boolean>) | undefined => {
  const relations = name.match(/^d([tivmsE]+)([S+x]*)$/);
  if (relations) return (psql, args) => describeObjects(psql, args, relations[2], (pattern, flags) => listRelations(psql, [...relations[1]].map((l) => RELATION_LETTERS[l]).join(""), pattern, flags));
  const functions = name.match(/^df([anptw]+)([S+x]*)$/);
  if (functions) return (psql, args) => describeObjects(psql, args, functions[2], (pattern, flags) => list(psql, LISTS.df, pattern, flags), functions[1]);
  const plain = name.replace(/^z/, "dp").replace(/^list/, "l");
  // The longest that fits: \dx is not \d with an x.
  const letters = Object.keys(DESCRIBES).filter((d) => plain.startsWith(d) && /^[S+x]*$/.test(plain.slice(d.length))).sort((a, b) => b.length - a.length)[0];
  if (letters === undefined) return undefined;
  const rest = plain.slice(letters.length);
  return (psql, args) =>
    describeObjects(psql, args, rest, (pattern, flags) => {
      if (letters === "d") return pattern === undefined ? listRelations(psql, "rpvmSf", pattern, flags) : describeRelations(psql, pattern, flags);
      if (letters === "du" || letters === "dg") return listRoles(psql, pattern, flags);
      if (letters === "dconfig") return listSettings(psql, pattern, flags);
      return list(psql, LISTS[letters], pattern, flags);
    });
};

/** The answer of a query of psql's own, printed as a table. */
function* print(psql: Psql, sql: string, title: string): Running<boolean> {
  const result = yield* psql.lookUp(sql);
  if (!result) return false;
  const fields = result.fields!;
  yield* psql.show({ title, headers: fields.map((f) => f.name), right: fields.map(isRight), rows: result.rows });
  return true;
}

function* list(psql: Psql, l: List, pattern: string | undefined, flags: Flags): Running<boolean> {
  const hidden = l.hides && !flags.system && pattern === undefined ? EXCLUDED : [];
  const schemas = l === LISTS.dn && !flags.system && pattern === undefined ? ["n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'"] : [];
  const roles = l === LISTS.drg && !flags.system && pattern === undefined ? ["m.rolname !~ '^pg_'"] : [];
  const where = [...(l.where?.(flags) ?? []), ...hidden, ...schemas, ...roles, ...matching(pattern, l.names)];
  return yield* print(psql, `SELECT ${l.select(flags).join(",\n  ")}\nFROM ${l.from(flags)}\n${whereClause(where)}ORDER BY ${l.order ?? "1"};`, l.title);
}

function* listSettings(psql: Psql, pattern: string | undefined, { verbose }: Flags): Running<boolean> {
  const name = pattern?.toLowerCase();
  const where = pattern === undefined ? ["s.source <> 'default' AND\n      s.setting IS DISTINCT FROM s.boot_val"] : matching(name, { name: "pg_catalog.lower(s.name)" });
  const more = verbose ? `, s.vartype AS "Type", s.context AS "Context", ${acl("p.paracl")}` : "";
  const join = verbose ? "\n  LEFT JOIN pg_catalog.pg_parameter_acl p\n  ON pg_catalog.lower(s.name) = p.parname" : "";
  return yield* print(psql, `SELECT s.name AS "Parameter", pg_catalog.current_setting(s.name) AS "Value"${more}\nFROM pg_catalog.pg_settings s${join}\n${whereClause(where)}ORDER BY 1;`, pattern === undefined ? "List of non-default configuration parameters" : "List of configuration parameters");
}

const KIND = "CASE c.relkind WHEN 'r' THEN 'table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'i' THEN 'index' WHEN 'S' THEN 'sequence' WHEN 't' THEN 'TOAST table' WHEN 'f' THEN 'foreign table' WHEN 'p' THEN 'partitioned table' WHEN 'I' THEN 'partitioned index' END";
const RELATION: Names = { name: "c.relname", schema: "n.nspname", visible: "pg_catalog.pg_table_is_visible(c.oid)" };

function* listRelations(psql: Psql, kinds: string, pattern: string | undefined, { verbose, system }: Flags): Running<boolean> {
  const indexes = kinds.includes("i");
  const methods = !psql.variables.is("HIDE_TABLEAM") && /[rmi]/.test(kinds);
  const all = [...kinds, ...(system || pattern !== undefined ? [...(kinds.includes("r") ? ["t"] : []), ...(/[rS]/.test(kinds) ? ["s"] : [])] : [])];
  const select = [
    `n.nspname as "Schema"`,
    `c.relname as "Name"`,
    `${KIND} as "Type"`,
    `pg_catalog.pg_get_userbyid(c.relowner) as "Owner"`,
    ...(indexes ? [`c2.relname as "Table"`] : []),
    ...(verbose
      ? [
          `CASE c.relpersistence WHEN 'p' THEN 'permanent' WHEN 't' THEN 'temporary' WHEN 'u' THEN 'unlogged' END as "Persistence"`,
          ...(methods ? [`am.amname as "Access method"`] : []),
          `pg_catalog.pg_size_pretty(pg_catalog.pg_table_size(c.oid)) as "Size"`,
          `pg_catalog.obj_description(c.oid, 'pg_class') as "Description"`,
        ]
      : []),
  ];
  const from = [
    "pg_catalog.pg_class c",
    NAMESPACE("c.relnamespace"),
    ...(methods ? ["     LEFT JOIN pg_catalog.pg_am am ON am.oid = c.relam"] : []),
    ...(indexes ? ["     LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = c.oid", "     LEFT JOIN pg_catalog.pg_class c2 ON i.indrelid = c2.oid"] : []),
  ];
  const hidden = system || pattern !== undefined ? [] : [EXCLUDED[0], "n.nspname !~ '^pg_toast'", EXCLUDED[1]];
  const where = [`c.relkind IN (${all.map((k) => `'${k}',`).join("")}'')`, ...hidden, ...matching(pattern, RELATION)];
  const result = yield* psql.lookUp(`SELECT ${select.join(",\n  ")}\nFROM ${from.join("\n")}\n${whereClause(where)}ORDER BY 1,2;`);
  if (!result) return false;
  if (result.rows.length === 0 && !psql.variables.is("QUIET")) {
    psql.fail(pattern === undefined ? "Did not find any relations." : `Did not find any relation named "${pattern}".`);
    return true;
  }
  yield* psql.show({ title: "List of relations", headers: result.fields!.map((f) => f.name), right: result.fields!.map(isRight), rows: result.rows });
  return true;
}

function* listRoles(psql: Psql, pattern: string | undefined, { verbose, system }: Flags): Running<boolean> {
  const where = [...(!system && pattern === undefined ? ["r.rolname !~ '^pg_'"] : []), ...matching(pattern, { name: "r.rolname" })];
  const rows = yield* psql.lookUp(`SELECT r.rolname, r.rolsuper, r.rolinherit,
  r.rolcreaterole, r.rolcreatedb, r.rolcanlogin,
  r.rolconnlimit, r.rolvaliduntil,
  r.rolreplication, r.rolbypassrls${verbose ? ", pg_catalog.shobj_description(r.oid, 'pg_authid') AS description" : ""}
FROM pg_catalog.pg_roles r
${whereClause(where)}ORDER BY 1;`);
  if (!rows) return false;
  yield* psql.show({
    title: "List of roles",
    headers: ["Role name", "Attributes", ...(verbose ? ["Description"] : [])],
    right: [false, false, false],
    footers: [],
    rows: rows.rows.map(([name, superuser, inherit, createRole, createDb, login, limit, until, replication, bypass, description]) => {
      const attributes = [superuser === "t" && "Superuser", inherit !== "t" && "No inheritance", createRole === "t" && "Create role", createDb === "t" && "Create DB", login !== "t" && "Cannot login", replication === "t" && "Replication", bypass === "t" && "Bypass RLS"].filter(Boolean).join(", ");
      const n = Number(limit);
      const lines = [attributes, ...(n === 0 ? ["No connections"] : n > 0 ? [`${n} connection${n === 1 ? "" : "s"}`] : []), ...(until ? [`Password valid until ${until}`] : [])];
      return [name, lines.join("\n").replace(/^\n/, "\n"), ...(verbose ? [description] : [])];
    }),
  });
  return true;
}

// ---- One relation in detail ---------------------------------------------------------

function* describeRelations(psql: Psql, pattern: string, flags: Flags): Running<boolean> {
  const where = matching(pattern, RELATION);
  const found = yield* psql.lookUp(`SELECT c.oid,\n  n.nspname,\n  c.relname\nFROM pg_catalog.pg_class c\n${NAMESPACE("c.relnamespace")}\n${whereClause(where)}ORDER BY 2, 3;`);
  if (!found) return false;
  if (found.rows.length === 0) return psql.fail(`Did not find any relation named "${pattern}".`);
  for (const [oid, schema, name] of found.rows) if (!(yield* describeRelation(psql, oid!, `${schema}.${name}`, flags.verbose))) return false;
  return true;
}

const TITLES: Record<string, string> = { r: "Table", v: "View", m: "Materialized view", S: "Sequence", i: "Index", I: "Partitioned index", t: "TOAST table", c: "Composite type", f: "Foreign table", p: "Partitioned table" };
const STORAGE: Record<string, string> = { p: "plain", m: "main", x: "extended", e: "external" };
const COMPRESSION: Record<string, string> = { p: "pglz", l: "lz4" };
type Row = (string | null)[];

function* describeRelation(psql: Psql, oid: string, name: string, verbose: boolean): Running<boolean> {
  let broken = false;
  function* ask(sql: string): Running<Row[]> {
    const result = broken ? null : yield* psql.lookUp(sql);
    if (!result) broken = true;
    return result?.rows ?? [];
  }
  const id = `'${oid}'`;
  const [about] = yield* ask(`SELECT c.relchecks, c.relkind, c.relhasindex, c.relhasrules, c.relhastriggers, c.relrowsecurity, c.relforcerowsecurity, c.relispartition, ${verbose ? "pg_catalog.array_to_string(c.reloptions || array(select 'toast.' || x from pg_catalog.unnest(tc.reloptions) x), ', ')" : "''"}, c.reltablespace, CASE WHEN c.reloftype = 0 THEN '' ELSE c.reloftype::pg_catalog.regtype::pg_catalog.text END, c.relpersistence, c.relreplident, am.amname
FROM pg_catalog.pg_class c
 LEFT JOIN pg_catalog.pg_class tc ON (c.reltoastrelid = tc.oid)
LEFT JOIN pg_catalog.pg_am am ON (c.relam = am.oid)
WHERE c.oid = ${id};`);
  if (!about) return psql.fail(`Did not find any relation with OID ${oid}.`);
  const [checks, kind, hasIndex, hasRules, hasTriggers, rowSecurity, forced, isPartition, options, , ofType, persistence, replica, method] = about as string[];
  const on = (value: string | null) => value === "t";
  const title = `${persistence === "u" ? `Unlogged ${TITLES[kind][0].toLowerCase()}${TITLES[kind].slice(1)}` : TITLES[kind]} "${name}"`;
  const footers: string[] = [];

  if (kind === "S") {
    const [sequence] = yield* ask(`SELECT pg_catalog.format_type(seqtypid, NULL) AS "Type",\n       seqstart AS "Start",\n       seqmin AS "Minimum",\n       seqmax AS "Maximum",\n       seqincrement AS "Increment",\n       CASE WHEN seqcycle THEN 'yes' ELSE 'no' END AS "Cycles?",\n       seqcache AS "Cache"\nFROM pg_catalog.pg_sequence\nWHERE seqrelid = ${id};`);
    const [owned] = yield* ask(`SELECT pg_catalog.quote_ident(nspname) || '.' ||\n   pg_catalog.quote_ident(relname) || '.' ||\n   pg_catalog.quote_ident(attname),\n   d.deptype\nFROM pg_catalog.pg_class c\nINNER JOIN pg_catalog.pg_depend d ON c.oid=d.refobjid\nINNER JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace\nINNER JOIN pg_catalog.pg_attribute a ON (\n a.attrelid=c.oid AND\n a.attnum=d.refobjsubid)\nWHERE d.classid='pg_catalog.pg_class'::pg_catalog.regclass\n AND d.refclassid='pg_catalog.pg_class'::pg_catalog.regclass\n AND d.objid=${id}\n AND d.deptype IN ('a', 'i')`);
    if (broken) return false;
    if (owned) footers.push(owned[1] === "a" ? `Owned by: ${owned[0]}` : `Sequence for identity column: ${owned[0]}`);
    yield* psql.show({ title, headers: ["Type", "Start", "Minimum", "Maximum", "Increment", "Cycles?", "Cache"], right: [false, true, true, true, true, false, true], rows: [sequence], footers });
    return true;
  }

  const isIndex = kind === "i" || kind === "I";
  const plain = "rpmvfc".includes(kind);
  const compression = verbose && "rpm".includes(kind) && !psql.variables.is("HIDE_TOAST_COMPRESSION");
  const statistics = verbose && "riImfp".includes(kind);
  const columns = yield* ask(`SELECT a.attname,
  pg_catalog.format_type(a.atttypid, a.atttypmod),
  ${
    isIndex
      ? `CASE WHEN a.attnum <= (SELECT i.indnkeyatts FROM pg_catalog.pg_index i WHERE i.indexrelid = ${id}) THEN 'yes' ELSE 'no' END AS is_key,\n  pg_catalog.pg_get_indexdef(a.attrelid, a.attnum, TRUE) AS indexdef, NULL, NULL, NULL`
      : `(SELECT pg_catalog.pg_get_expr(d.adbin, d.adrelid, true)
   FROM pg_catalog.pg_attrdef d
   WHERE d.adrelid = a.attrelid AND d.adnum = a.attnum AND a.atthasdef),
  a.attnotnull,
  (SELECT c.collname FROM pg_catalog.pg_collation c, pg_catalog.pg_type t
   WHERE c.oid = a.attcollation AND t.oid = a.atttypid AND a.attcollation <> t.typcollation) AS attcollation,
  a.attidentity,
  a.attgenerated`
  },
  a.attstorage, a.attcompression, a.attstattarget, pg_catalog.col_description(a.attrelid, a.attnum)
FROM pg_catalog.pg_attribute a
WHERE a.attrelid = ${id} AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum;`);
  if (broken) return false;

  const headers = ["Column", "Type", ...(isIndex ? ["Key?", "Definition"] : plain ? ["Collation", "Nullable", "Default"] : []), ...(verbose ? ["Storage", ...(compression ? ["Compression"] : []), ...(statistics ? ["Stats target"] : []), ...("rvmfcp".includes(kind) ? ["Description"] : [])] : [])];
  const right = headers.map((h) => h === "Stats target");
  const rows = columns.map(([column, type, a, b, collation, identity, generated, storage, compressed, target, description]) => {
    const value = identity === "a" ? "generated always as identity" : identity === "d" ? "generated by default as identity" : generated === "s" ? `generated always as (${a}) stored` : generated === "v" ? `generated always as (${a})` : a;
    return [
      column,
      type,
      ...(isIndex ? [a, b] : plain ? [collation, on(b) ? "not null" : null, value] : []),
      ...(verbose ? [STORAGE[storage!] ?? "???", ...(compression ? [COMPRESSION[compressed!] ?? null] : []), ...(statistics ? [target === "-1" ? null : target] : []), ...("rvmfcp".includes(kind) ? [description] : [])] : []),
    ];
  });
  // What the real one leaves out is empty, not null: \pset null does not show in it.
  const table: Table = { title, headers, right, rows: rows.map((r) => r.map((c) => c ?? "")), footers };

  if (isIndex) {
    const [index] = yield* ask(`SELECT i.indisunique, i.indisprimary, i.indisclustered, i.indisvalid,
  (NOT i.indimmediate) AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = i.indrelid AND conindid = i.indexrelid AND contype IN ('p','u','x') AND condeferrable) AS condeferrable,
  (NOT i.indimmediate) AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = i.indrelid AND conindid = i.indexrelid AND contype IN ('p','u','x') AND condeferred) AS condeferred,
i.indisreplident,
i.indnullsnotdistinct,
  a.amname, c2.relname, pg_catalog.pg_get_expr(i.indpred, i.indrelid, true), n.nspname
FROM pg_catalog.pg_index i, pg_catalog.pg_class c, pg_catalog.pg_class c2, pg_catalog.pg_am a, pg_catalog.pg_namespace n
WHERE i.indexrelid = c.oid AND c.oid = ${id} AND c.relam = a.oid
AND i.indrelid = c2.oid AND n.oid = c2.relnamespace;`);
    if (!index) return false;
    const [unique, primary, clustered, valid, deferrable, deferred, identity, notDistinct, amname, of, predicate, schema] = index;
    footers.push(
      `${on(primary) ? "primary key, " : on(unique) ? `unique${on(notDistinct) ? " nulls not distinct" : ""}, ` : ""}${amname}, for table "${schema}.${of}"${predicate ? `, predicate (${predicate})` : ""}${on(clustered) ? ", clustered" : ""}${on(valid) ? "" : ", invalid"}${on(deferrable) ? ", deferrable" : ""}${on(deferred) ? ", initially deferred" : ""}${on(identity) ? ", replica identity" : ""}`
    );
  } else if (kind === "v" || kind === "m") {
    if (verbose) {
      const [[definition] = [""]] = yield* ask(`SELECT pg_catalog.pg_get_viewdef('${oid}'::pg_catalog.oid, true);`);
      footers.push("View definition:", ...definition!.split("\n"));
    }
  }
  if ("rmfpIt".includes(kind)) yield* tableFooters();
  else if (kind === "v") yield* rules("r.rulename != '_RETURN'");
  if (on(hasTriggers)) yield* triggers();
  if ("rmfp".includes(kind)) yield* family();
  if (verbose && options) footers.push(`Options: ${options}`);
  if (broken) return false;
  yield* psql.show(table);
  return true;

  function* tableFooters(): Running<void> {
    if (on(isPartition)) {
      const [parent] = yield* ask(`SELECT inhparent::pg_catalog.regclass,\n  pg_catalog.pg_get_expr(c.relpartbound, c.oid),\n  inhdetachpending, ${verbose ? "pg_catalog.pg_get_partition_constraintdef(c.oid)" : "NULL"}\nFROM pg_catalog.pg_class c JOIN pg_catalog.pg_inherits i ON c.oid = inhrelid\nWHERE c.oid = ${id};`);
      if (parent) footers.push(`Partition of: ${parent[0]} ${parent[1]}${on(parent[2]) ? " DETACH PENDING" : ""}`, ...(verbose ? [parent[3] ? `Partition constraint: ${parent[3]}` : "No partition constraint"] : []));
    }
    if (kind === "p") {
      const [key] = yield* ask(`SELECT pg_catalog.pg_get_partkeydef('${oid}'::pg_catalog.oid);`);
      if (key) footers.push(`Partition key: ${key[0]}`);
    }
    if (on(hasIndex)) {
      const indexes = yield* ask(`SELECT c2.relname, i.indisprimary, i.indisunique, i.indisclustered, i.indisvalid, pg_catalog.pg_get_indexdef(i.indexrelid, 0, true),
  pg_catalog.pg_get_constraintdef(con.oid, true), contype, condeferrable, condeferred, i.indisreplident, c2.reltablespace
FROM pg_catalog.pg_class c, pg_catalog.pg_class c2, pg_catalog.pg_index i
  LEFT JOIN pg_catalog.pg_constraint con ON (conrelid = i.indrelid AND conindid = i.indexrelid AND contype IN ('p','u','x'))
WHERE c.oid = ${id} AND c.oid = i.indrelid AND i.indexrelid = c2.oid
ORDER BY i.indisprimary DESC, c2.relname;`);
      if (indexes.length > 0) footers.push("Indexes:");
      for (const [index, primary, unique, clustered, valid, definition, constraint, type, deferrable, deferred, identity] of indexes) {
        const what =
          type === "x"
            ? ` ${constraint}`
            : `${on(primary) ? " PRIMARY KEY," : on(unique) ? (type === "u" ? " UNIQUE CONSTRAINT," : " UNIQUE,") : ""} ${definition!.replace(/^.*? USING /s, "")}${on(deferrable) ? " DEFERRABLE" : ""}${on(deferred) ? " INITIALLY DEFERRED" : ""}`;
        footers.push(`    "${index}"${what}${on(clustered) ? " CLUSTER" : ""}${on(valid) ? "" : " INVALID"}${on(identity) ? " REPLICA IDENTITY" : ""}`);
      }
    }
    if (Number(checks) > 0) {
      const constraints = yield* ask(`SELECT r.conname, pg_catalog.pg_get_constraintdef(r.oid, true)\nFROM pg_catalog.pg_constraint r\nWHERE r.conrelid = ${id} AND r.contype = 'c'\nORDER BY 1;`);
      if (constraints.length > 0) footers.push("Check constraints:", ...constraints.map(([c, definition]) => `    "${c}" ${definition}`));
    }
    const ancestors = on(isPartition) || kind === "p";
    const keys = yield* ask(
      ancestors
        ? `SELECT conrelid = ${id}::pg_catalog.regclass AS sametable,\n       conname,\n       pg_catalog.pg_get_constraintdef(oid, true) AS condef,\n       conrelid::pg_catalog.regclass AS ontable\n  FROM pg_catalog.pg_constraint,\n       pg_catalog.pg_partition_ancestors(${id})\n WHERE conrelid = relid AND contype = 'f' AND conparentid = 0\nORDER BY sametable DESC, conname;`
        : `SELECT true as sametable, conname,\n  pg_catalog.pg_get_constraintdef(r.oid, true) as condef,\n  conrelid::pg_catalog.regclass AS ontable\nFROM pg_catalog.pg_constraint r\nWHERE r.conrelid = ${id} AND r.contype = 'f'\n     AND conparentid = 0\nORDER BY conname`
    );
    if (keys.length > 0) footers.push("Foreign-key constraints:", ...keys.map(([same, c, definition, table]) => (on(same) ? `    "${c}" ${definition}` : `    TABLE "${table}" CONSTRAINT "${c}" ${definition}`)));
    const references = yield* ask(`SELECT conname, conrelid::pg_catalog.regclass AS ontable,
       pg_catalog.pg_get_constraintdef(oid, true) AS condef
  FROM pg_catalog.pg_constraint c
 WHERE confrelid IN (SELECT pg_catalog.pg_partition_ancestors(${id})
                     UNION ALL VALUES (${id}::pg_catalog.regclass))
       AND contype = 'f' AND conparentid = 0
ORDER BY conname;`);
    if (references.length > 0) footers.push("Referenced by:", ...references.map(([c, table, definition]) => `    TABLE "${table}" CONSTRAINT "${c}" ${definition}`));
    yield* policies();
    yield* extendedStatistics();
    if (on(hasRules) && kind !== "m") yield* rules();
  }

  function* policies(): Running<void> {
    const list = yield* ask(`SELECT pol.polname, pol.polpermissive,
  CASE WHEN pol.polroles = '{0}' THEN NULL ELSE pg_catalog.array_to_string(array(select rolname from pg_catalog.pg_roles where oid = any (pol.polroles) order by 1),',') END,
  pg_catalog.pg_get_expr(pol.polqual, pol.polrelid),
  pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid),
  CASE pol.polcmd
    WHEN 'r' THEN 'SELECT'
    WHEN 'a' THEN 'INSERT'
    WHEN 'w' THEN 'UPDATE'
    WHEN 'd' THEN 'DELETE'
    END AS cmd
FROM pg_catalog.pg_policy pol
WHERE pol.polrelid = ${id} ORDER BY 1;`);
    if (on(rowSecurity)) footers.push(`Policies${on(forced) ? " (forced row security enabled)" : list.length === 0 ? " (row security enabled)" : ""}:${list.length === 0 ? " (none)" : ""}`);
    else if (list.length > 0) footers.push("Policies (row security disabled):");
    for (const [policy, permissive, roles, using, check, command] of list) {
      const lines = [`    POLICY "${policy}"${on(permissive) ? "" : " AS RESTRICTIVE"}${command ? ` FOR ${command}` : ""}`, ...(roles ? [`      TO ${roles}`] : []), ...(using ? [`      USING (${using})`] : []), ...(check ? [`      WITH CHECK (${check})`] : [])];
      footers.push(...lines);
    }
  }

  function* extendedStatistics(): Running<void> {
    const list = yield* ask(`SELECT oid, stxrelid::pg_catalog.regclass, stxnamespace::pg_catalog.regnamespace::pg_catalog.text AS nsp, stxname,
pg_catalog.pg_get_statisticsobjdef_columns(oid) AS columns,
  'd' = any(stxkind) AS ndist_enabled,
  'f' = any(stxkind) AS deps_enabled,
  'm' = any(stxkind) AS mcv_enabled
FROM pg_catalog.pg_statistic_ext
WHERE stxrelid = ${id}
ORDER BY nsp, stxname;`);
    if (list.length > 0) footers.push("Statistics objects:");
    for (const [, table, schema, statistic, of, distinct, dependencies, common] of list) {
      const kinds = [on(distinct) && "ndistinct", on(dependencies) && "dependencies", on(common) && "mcv"].filter(Boolean);
      footers.push(`    "${schema}.${statistic}"${kinds.length < 3 ? ` (${kinds.join(", ")})` : ""} ON ${of} FROM ${table}`);
    }
  }

  function* rules(condition = ""): Running<void> {
    if (!on(hasRules)) return;
    const list = yield* ask(`SELECT r.rulename, trim(trailing ';' from pg_catalog.pg_get_ruledef(r.oid, true)), ev_enabled\nFROM pg_catalog.pg_rewrite r\nWHERE r.ev_class = ${id}${condition ? ` AND ${condition}` : ""} ORDER BY 1;`);
    for (const [states, heading] of [["O", "Rules:"], ["D", "Disabled rules:"], ["A", "Rules firing always:"], ["R", "Rules firing on replica only:"]]) {
      const some = list.filter(([, , state]) => state === states);
      if (some.length > 0) footers.push(heading, ...some.map(([, definition]) => `    ${definition!.replace(/^CREATE RULE /, "")}`));
    }
  }

  function* triggers(): Running<void> {
    const list = yield* ask(`SELECT t.tgname, pg_catalog.pg_get_triggerdef(t.oid, true), t.tgenabled, t.tgisinternal,
  CASE WHEN t.tgparentid != 0 THEN
    (SELECT u.tgrelid::pg_catalog.regclass
     FROM pg_catalog.pg_trigger AS u,
          pg_catalog.pg_partition_ancestors(t.tgrelid) WITH ORDINALITY AS a(relid, depth)
     WHERE u.tgname = t.tgname AND u.tgrelid = a.relid
           AND u.tgparentid = 0
     ORDER BY a.depth LIMIT 1)
  END AS parent
FROM pg_catalog.pg_trigger t
WHERE t.tgrelid = ${id} AND (NOT t.tgisinternal OR (t.tgisinternal AND t.tgenabled = 'D'))
ORDER BY 1;`);
    const groups: [string, (state: string, internal: boolean) => boolean][] = [
      ["Triggers:", (s) => s === "O"],
      ["Disabled user triggers:", (s, internal) => s === "D" && !internal],
      ["Disabled internal triggers:", (s, internal) => s === "D" && internal],
      ["Triggers firing always:", (s) => s === "A"],
      ["Triggers firing on replica only:", (s) => s === "R"],
    ];
    for (const [heading, test] of groups) {
      const some = list.filter(([, , state, internal]) => test(state!, on(internal)));
      if (some.length > 0) footers.push(heading, ...some.map(([, definition, , , parent]) => `    ${definition!.slice(definition!.indexOf(" TRIGGER ") + 9)}${parent ? `, ON TABLE ${parent}` : ""}`));
    }
  }

  /** What it inherits from and what inherits from it, and the last lines. */
  function* family(): Running<void> {
    const parents = yield* ask(`SELECT c.oid::pg_catalog.regclass\nFROM pg_catalog.pg_class c, pg_catalog.pg_inherits i\nWHERE c.oid = i.inhparent AND i.inhrelid = ${id}\n  AND c.relkind != 'p' AND c.relkind != 'I'\nORDER BY inhseqno;`);
    if (parents.length > 0) footers.push(...parents.map(([p], i) => `${i === 0 ? "Inherits: " : " ".repeat(10)}${p}${i < parents.length - 1 ? "," : ""}`));
    const children = yield* ask(`SELECT c.oid::pg_catalog.regclass, c.relkind, inhdetachpending, pg_catalog.pg_get_expr(c.relpartbound, c.oid)\nFROM pg_catalog.pg_class c, pg_catalog.pg_inherits i\nWHERE c.oid = i.inhrelid AND i.inhparent = ${id}\nORDER BY pg_catalog.pg_get_expr(c.relpartbound, c.oid) = 'DEFAULT', c.oid::pg_catalog.regclass::pg_catalog.text;`);
    const partitioned = kind === "p";
    if (partitioned && children.length === 0) footers.push("Number of partitions: 0");
    else if (children.length > 0 && !verbose) footers.push(`Number of ${partitioned ? "partitions" : "child tables"}: ${children.length} (Use \\d+ to list them.)`);
    else if (children.length > 0) {
      const heading = partitioned ? "Partitions" : "Child tables";
      footers.push(
        ...children.map(([child, childKind, pending, bound], i) => `${i === 0 ? `${heading}: ` : " ".repeat(heading.length + 2)}${child}${partitioned ? ` ${bound}` : ""}${childKind === "p" || childKind === "I" ? ", PARTITIONED" : childKind === "f" ? ", FOREIGN" : ""}${on(pending) ? " (DETACH PENDING)" : ""}${i < children.length - 1 ? "," : ""}`)
      );
    }
    if (ofType) footers.push(`Typed table of type: ${ofType}`);
    if (verbose && "rm".includes(kind) && replica !== "d" && replica !== "i") footers.push(`Replica Identity: ${replica === "f" ? "FULL" : replica === "n" ? "NOTHING" : "???"}`);
    if (verbose && "rmp".includes(kind) && method && !psql.variables.is("HIDE_TABLEAM")) footers.push(`Access method: ${method}`);
  }
}

// ---- \sf and \sv ------------------------------------------------------------------------

/** The text that makes a function or a view. With `quiet` it is returned, not printed. */
export function* showSource(psql: Psql, command: string, name: string, quiet = false): Running<string | boolean> {
  const view = command.startsWith("sv");
  if (!name) {
    if (quiet) return view ? "CREATE VIEW  AS\n SELECT \n  -- something...\n" : "CREATE FUNCTION  ( )\n RETURNS \n LANGUAGE \n -- common options:  IMMUTABLE  STABLE  STRICT  SECURITY DEFINER\nAS $function$\n\n$function$\n";
    return psql.fail(view ? "view name is required" : "function name is required");
  }
  const found = yield* psql.lookUp(`SELECT ${text(name)}::pg_catalog.${view ? "regclass" : name.includes("(") ? "regprocedure" : "regproc"}::pg_catalog.oid`, true);
  if (!found) return false;
  const oid = found.rows[0][0];
  const result = yield* psql.lookUp(
    view
      ? `SELECT 'CREATE OR REPLACE VIEW ' || pg_catalog.quote_ident(nspname) || '.' || pg_catalog.quote_ident(relname) || E' AS\\n' || pg_catalog.pg_get_viewdef(c.oid, true), relkind, nspname || '.' || relname FROM pg_catalog.pg_class c LEFT JOIN pg_catalog.pg_namespace n ON c.relnamespace = n.oid WHERE c.oid = ${oid}`
      : `SELECT pg_catalog.pg_get_functiondef(${oid})`
  );
  if (!result) return false;
  if (view && result.rows[0][1] !== "v") return psql.fail(`"${result.rows[0][2]}" is not a view`);
  const source = result.rows[0][0]!.replace(/;?\n?$/, "\n");
  if (quiet) return source;
  let n = view ? 1 : 0;
  // The numbers are those of the body of the function.
  const numbered = source.replace(/\n$/, "").split("\n").map((l) => {
    if (!view && n === 0 && /^(?:AS |BEGIN |RETURN )/.test(l)) n = 1;
    return n === 0 ? `        ${l}\n` : `${String(n++).padEnd(7)} ${l}\n`;
  });
  yield* psql.page(command.endsWith("+") ? numbered.join("") : source);
  return true;
}
