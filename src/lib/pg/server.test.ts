import { afterAll, describe, expect, it } from "vitest";
import { compress, startPglite } from "./pglite";
import { ConnectionLost, LoadError, PgServer, PgSession, Saved, ServerOptions } from "./server";
import { SHOP, SHOP_SQL } from "./shop";

const memory = () => {
  let kept: Saved | null = null;
  return { load: async () => kept, save: async (saved: Saved) => void (kept = saved), size: () => kept?.data.size ?? 0 };
};
const servers: PgServer[] = [];
const open = (store = memory(), start: ServerOptions["start"] = startPglite) => {
  const server = new PgServer({ start, compress, store, seed: { database: SHOP, sql: SHOP_SQL } });
  servers.push(server);
  return server;
};
afterAll(() => Promise.all(servers.map((s) => s.close())));

const ask = async (session: PgSession, sql: string, data?: string) => (await session.query(sql, data)).results.map((r) => r.error?.message ?? (r.fields ? r.rows.map((row) => row.join("|")).join(",") : r.tag)).join(";");

describe("the server", { timeout: 60_000 }, () => {
  it("opens on the shop, and keeps it for the next visit", async () => {
    const store = memory();
    const server = open(store);
    const a = await server.connect("postgres", SHOP);
    expect(await ask(a, "SELECT count(*) FROM orders; SELECT current_user, current_database()")).toBe("300;postgres|shop");
    await ask(a, "DELETE FROM order_items; CREATE DATABASE other");
    await ask(a, "CREATE DATABASE other");
    await server.save();
    expect(store.size()).toBeLessThan(6_000_000);

    const again = open(store);
    const b = await again.connect("postgres", SHOP);
    expect(await ask(b, "SELECT count(*) FROM order_items; SELECT count(*) FROM pg_database")).toBe("600;5");
    await again.save();
    // Nothing changed since: nothing to keep.
    let saves = 0;
    store.save = async () => void saves++;
    await again.save();
    expect(saves).toBe(0);
  });

  it("gives each session its own user, settings and database", async () => {
    const server = open();
    const a = await server.connect("postgres", SHOP);
    await ask(a, "CREATE ROLE ana LOGIN");
    await ask(a, "GRANT SELECT ON products TO ana");
    await ask(a, "CREATE ROLE staff");
    await ask(a, "SET search_path TO pg_catalog, public");
    await ask(a, "SET work_mem TO '64MB'");
    const b = await server.connect("ana", SHOP);
    expect(await ask(b, "SHOW search_path; SHOW work_mem; SELECT session_user")).toBe('"$user", public;4MB;ana');
    expect(await ask(b, "SELECT * FROM orders")).toBe("permission denied for table orders");
    await ask(a, "SET ROLE staff");
    expect(await ask(a, "SELECT count(*) FROM orders")).toBe("permission denied for table orders");
    const c = await server.connect("postgres", "postgres");
    expect(await ask(c, "SELECT current_database(), current_user")).toBe("postgres|postgres");
    expect(await ask(a, "SHOW search_path; SHOW work_mem; SELECT current_user, session_user")).toBe("pg_catalog, public;64MB;staff|postgres");
    expect(await ask(c, "DROP DATABASE shop")).toBe('database "shop" is being accessed by other users');
    await expect(server.connect("nobody", SHOP)).rejects.toThrow('role "nobody" does not exist');
    await expect(server.connect("staff", SHOP)).rejects.toThrow('role "staff" is not permitted to log in');
    await expect(server.connect("ana", "nothing")).rejects.toThrow('database "nothing" does not exist');
    await Promise.all([a.close(), b.close(), c.close()]);
  });

  it("makes the others wait while one has a transaction open", async () => {
    const server = open();
    const [a, b] = [await server.connect("postgres", SHOP), await server.connect("postgres", SHOP)];
    const log: string[] = [];
    const begun = ask(a, "BEGIN").then(() => log.push("begun"));
    const waits = ask(b, "SELECT count(*) FROM orders WHERE status = 'pending'").then((r) => log.push(r));
    await begun;
    expect(b.blocked).toBe(true);
    await ask(a, "DELETE FROM orders WHERE status = 'pending'").then(() => log.push("deleted"));
    await ask(a, "COMMIT").then(() => log.push("committed"));
    await waits;
    expect(log).toEqual(["begun", "deleted", "committed", "0"]);
    await ask(a, "BEGIN");
    const cancelled = ask(b, "SELECT 1");
    await new Promise((done) => setTimeout(done));
    b.giveUp!();
    await expect(cancelled).rejects.toThrow("canceling statement due to user request");
    // A pane that closes leaves nothing half done.
    await ask(a, "DELETE FROM order_items");
    await a.close();
    expect(await ask(b, "SELECT count(*) > 0 FROM order_items")).toBe("t");
  });

  it("copies in and out, and starts again when it dies", async () => {
    let crash = false;
    const server = open(memory(), async (options) => {
      const backend = await startPglite(options);
      return {
        ...backend,
        exec: async (message) => {
          if (!crash) return backend.exec(message);
          crash = false;
          throw new Error("unreachable");
        },
      };
    });
    const a = await server.connect("postgres", SHOP);
    await ask(a, "CREATE TABLE t (a int, b text)");
    expect(await ask(a, "COPY t FROM STDIN", "1\tñandú\n2\t\\N\n")).toBe("COPY 2");
    const { results } = await a.query("COPY t TO STDOUT");
    expect(results[0]).toMatchObject({ tag: "COPY 2", copied: "1\tñandú\n2\t\\N\n" });
    // Without data it does not hang.
    expect(await ask(a, "COPY t FROM STDIN")).toMatch(/^COPY from stdin failed/);
    crash = true;
    await expect(ask(a, "SELECT 1")).rejects.toThrow(ConnectionLost);
    expect(await ask(a, "SELECT count(*) FROM t")).toBe("2");
    expect((await a.describe("SELECT 1 AS n, price FROM products")).results[0].fields).toMatchObject([{ name: "n", type: 23 }, { name: "price", type: 1700, modifier: 524294 }]);
  });

  it("can be ended in the middle of a query, and starts on what it kept", async () => {
    const killable: ServerOptions["start"] = async (options) => {
      const backend = await startPglite(options);
      let die: (e: Error) => void = () => {};
      const dead = new Promise<never>((_, no) => (die = no));
      dead.catch(() => {});
      return {
        ...backend,
        exec: (message) => (new TextDecoder().decode(message).includes("endless") ? dead : backend.exec(message)),
        dump: () => Promise.race([dead, backend.dump()]),
        kill: () => die(new Error("killed")),
      };
    };
    // Before anything is kept, it is a new one.
    const server = open(memory(), killable);
    const a = await server.connect("postgres", SHOP);
    for (const [change, after] of [["DELETE FROM order_items", "600"], ["DELETE FROM order_items", "0"]]) {
      if (after === "0") {
        await ask(a, change);
        await server.save();
      }
      const endless = ask(a, "SELECT 'endless'");
      setTimeout(() => server.kill(), 20);
      await expect(endless).rejects.toThrow(ConnectionLost);
      expect(await ask(a, "SELECT count(*) FROM order_items")).toBe(after);
    }
  });

  it("keeps the last change, though the save before it takes longer", async () => {
    const store = memory();
    let first = true;
    const slowOnce = async (data: Blob) => {
      const slow = first;
      first = false;
      if (slow) await new Promise((done) => setTimeout(done, 1500));
      return data;
    };
    const server = new PgServer({ start: startPglite, compress: slowOnce, store });
    servers.push(server);
    const a = await server.connect("postgres", "postgres");
    await ask(a, "CREATE TABLE t AS SELECT 1 AS n");
    const early = server.save();
    await ask(a, "UPDATE t SET n = 2");
    await Promise.all([early, server.save()]);
    const again = await open(store).connect("postgres", "postgres");
    expect(await ask(again, "SELECT n FROM t")).toBe("2");
  });

  it("says why it does not start, and can be asked again", async () => {
    let fail = true;
    const server = open(memory(), (options) => (fail ? Promise.reject(new Error("no memory")) : startPglite(options)));
    await expect(server.connect("postgres", SHOP)).rejects.toThrow(LoadError);
    expect(server.running).toBe(false);
    fail = false;
    expect(await ask(await server.connect("postgres", SHOP), "SELECT 1")).toBe("1");
  });
});
