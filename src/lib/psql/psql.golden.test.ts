/**
 * Scripts that the real psql 16.16 ran against a PostgreSQL 16.16 with the same
 * database (`psql -X -f t.sql`), and what they printed. The PostgreSQL of the
 * playground is version 19: where its answer is another, the case has it in
 * `here` and says why.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PgServer } from "../pg/server";
import cases from "./__fixtures__/psql-cases.json";
import { openShell, shopCopies } from "./testing";

interface Case {
  name: string;
  sql: string;
  out: string;
  code: number;
  here?: string;
  why?: string;
}

/** Times and process ids are never the same. */
const steady = (text: string) => text.replace(/Time: \d+\.\d+ ms/g, "Time: N ms").replace(/with PID \d+/g, "with PID N").replace(/pg_temp_\d+/g, "pg_temp_N");

/** What current_date was when the real one ran them. */
const RECORDED = "2026-12-23";

describe("psql, compared with the real one", { timeout: 30_000 }, () => {
  let copy: () => PgServer;
  let shell: ReturnType<typeof openShell>;
  let clean: string;
  let today: string;
  /** Changes when a script leaves something behind. */
  const mark = async () => (await shell.run("psql -XAtc 'SELECT pg_snapshot_xmax(pg_current_snapshot())'")).text;

  const open = async () => {
    shell = openShell(copy());
    await shell.server.start();
    clean = await mark();
  };

  beforeAll(async () => {
    copy = await shopCopies();
    await open();
    today = (await shell.run("psql -XAtc 'SELECT current_date'")).text.trim();
  }, 60_000);
  afterAll(() => shell.server.close());

  it.each(cases as Case[])("$name", async ({ sql, out, code, here }) => {
    shell.session.vfs.writeFile("/home/user/t.sql", sql);
    const result = await shell.run("psql -X -f t.sql");
    const after = await mark();
    if (after !== clean) {
      await shell.server.close();
      await open();
    }
    expect(steady(result.text)).toBe(steady(here ?? out).replaceAll(RECORDED, today));
    expect(result.code).toBe(code);
  });
});
