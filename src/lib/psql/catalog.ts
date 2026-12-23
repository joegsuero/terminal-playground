/** What Tab knows about the database: names, looked up after each change so that completing does not have to wait. */
import type { PgSession } from "../pg/server";

const QUERY = `
SELECT 'relation', n.nspname, c.relname, c.relkind::text, pg_catalog.pg_table_is_visible(c.oid)::text,
  (SELECT string_agg(a.attname, E'\\n' ORDER BY a.attnum) FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped)
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'v', 'm', 'i', 'S', 'p', 'f') AND n.nspname !~ '^pg_toast' AND n.nspname <> 'information_schema'
UNION ALL SELECT 'database', NULL, datname, NULL, NULL, NULL FROM pg_catalog.pg_database WHERE datallowconn
UNION ALL SELECT 'role', NULL, rolname, NULL, NULL, NULL FROM pg_catalog.pg_roles
UNION ALL SELECT 'schema', NULL, nspname, NULL, NULL, NULL FROM pg_catalog.pg_namespace WHERE nspname !~ '^pg_(toast|temp)'
UNION ALL SELECT DISTINCT 'function', n.nspname, p.proname, NULL, NULL, NULL FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
ORDER BY 1, 3`;

export interface Relation {
  schema: string;
  name: string;
  /** r table, v view, m materialized view, i index, S sequence, p partitioned table, f foreign table. */
  kind: string;
  visible: boolean;
  columns: string[];
}

export class Catalog {
  relations: Relation[] = [];
  names: Record<"database" | "role" | "schema" | "function", string[]> = { database: [], role: [], schema: [], function: [] };

  /** Look again. In a transaction that failed there is no answer, and what was known stays. */
  async refresh(session: PgSession): Promise<void> {
    const rows = await session.rows(QUERY).catch(() => null);
    if (!rows) return;
    this.relations = rows.filter((r) => r[0] === "relation").map(([, schema, name, kind, visible, columns]) => ({ schema: schema!, name: name!, kind: kind!, visible: visible === "true", columns: columns?.split("\n") ?? [] }));
    for (const what of Object.keys(this.names) as (keyof Catalog["names"])[]) this.names[what] = rows.filter((r) => r[0] === what).map((r) => r[2]!);
  }
}
