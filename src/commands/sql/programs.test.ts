import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PgServer } from "@/lib/pg/server";
import { openPane, openShell, shopCopies } from "@/lib/psql/testing";

describe("the programs of PostgreSQL", { timeout: 30_000 }, () => {
  let shell: ReturnType<typeof openShell>;
  let copy: () => PgServer;
  const say = async (line: string) => (await shell.run(line)).text;

  beforeAll(async () => {
    copy = await shopCopies();
    shell = openShell(copy());
  }, 60_000);
  afterAll(() => shell.server.close());

  it("have a manual page and their own help", async () => {
    for (const name of ["psql", "createdb", "dropdb", "pg_dump"]) {
      expect(await say(`man ${name} | cat`), name).toContain("EXAMPLES");
      expect(await say(`${name} --help`), name).toMatch(/Usage:\n {2}/);
    }
  });

  it("sudo -u postgres is the way in of every tutorial", async () => {
    await shell.server.start();
    expect(await say("sudo -u postgres psql -Atc 'select current_user'")).toBe("postgres\n");
    expect(await say("sudo -i -u postgres pwd")).toBe("/var/lib/postgresql\n");
    expect(await say("psql -Atc 'select 1 from pg_sleep(9)'")).toMatch(/^This PostgreSQL .* pg_sleep comes back at once.*\n1\n$/);
  });

  it("creates a database and drops it", async () => {
    await shell.server.start();
    expect(await shell.run("createdb practice")).toEqual({ text: "", code: 0 });
    expect(await say("createdb practice")).toBe('createdb: error: database creation failed: ERROR:  database "practice" already exists\n');
    expect(await say("psql -d practice -c '\\dt'")).toMatch(/^Did not find any (relations|tables)\.\n$/);
    expect(await say("dropdb practice && psql -Atc \"SELECT count(*) FROM pg_database WHERE datname = 'practice'\"")).toBe("0\n");
    expect(await say("dropdb practice")).toBe('dropdb: error: database removal failed: ERROR:  database "practice" does not exist\n');
  });

  it("dumps a database that another one can be made from", async () => {
    const dump = await say("pg_dump shop | tee shop.sql | grep -c '^COPY'");
    expect(dump).toBe("4\n");
    await say("createdb twin && psql -q -d twin -f shop.sql");
    const ask = "SELECT (SELECT count(*) FROM orders), (SELECT sum(total) FROM order_totals), (SELECT count(*) FROM pg_constraint WHERE connamespace = 'public'::regnamespace)";
    expect(await say(`psql -At -d twin -c "${ask}"`)).toBe(await say(`psql -At -d shop -c "${ask}"`));
    expect(await say("dropdb twin")).toBe("");
  });

  it("opens in psql, and goes back to the shell", async () => {
    const server = copy();
    const pane = await openPane(server);
    expect(pane.opening).toMatch(/Starting PostgreSQL… [^]*Type "help" for help\.\n\nshop=# $/);
    expect(await pane.type("SELECT 1 AS n;")).toContain(" n \n---\n 1\n(1 row)\n");
    expect(await pane.type("\\q")).toMatch(/user@sql-playground:~\$ $/);
    pane.dispose();
    await server.close();
  });
});
