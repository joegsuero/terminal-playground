import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stepMatches } from "@/lib/lessonCheck";
import type { PgServer } from "@/lib/pg/server";
import { openPane, shopServer } from "@/lib/psql/testing";
import { sqlLessons } from "./sqlLessons";

const screens = new Map<string, string>();
/** Lines of the prompt, and the line that is typed again when it does not fit. */
const answerOf = (screen: string, command: string) => screen.slice(screen.lastIndexOf(command.slice(-20)) + 20);

describe("the SQL lessons", { timeout: 30_000 }, () => {
  let server: PgServer;
  let pane: Awaited<ReturnType<typeof openPane>>;

  beforeAll(async () => {
    server = shopServer();
    // The terminal beside the guide, on a laptop.
    pane = await openPane(server, { columns: 96, rows: 36 });
  }, 60_000);
  afterAll(async () => {
    pane.dispose();
    await server.close();
  });

  it.each(sqlLessons)("lesson $id, $title: every step can be typed, in order", async ({ id, commands, commandExplanations, expectedOutputs }) => {
    expect(commandExplanations).toHaveLength(commands.length);
    expect(expectedOutputs).toHaveLength(commands.length);
    for (const [i, command] of commands.entries()) {
      pane.runs.length = 0;
      let screen = await pane.type(command);
      const paged = /(\(END\)|:)$/.test(screen);
      if (paged) screen += await pane.keys("q");
      const at = `step ${i + 1}: ${command}\n${screen.slice(-600)}`;
      expect(pane.runs, at).toHaveLength(1);
      expect(stepMatches("sql", pane.runs[0].line, command), at).toBe(true);
      expect(pane.runs[0].ok, at).toBe(!/\bfails?\b/.test(commandExplanations[i]));
      // Lesson 1 says how to leave the pager. After it, only the description of a table opens it.
      if (paged) expect(["1.3", "1.8", "5.1", "17.10"], at).toContain(`${id}.${i + 1}`);
      else expect(answerOf(screen, command).split("\n").length, at).toBeLessThan(36);
      screens.set(`${id}.${i + 1}`, screen);
    }
  });

  it("say what each step prints", () => {
    /** What the learner is told to look for, word for word. */
    const promised: [step: string, ...texts: string[]][] = [
      ["1.1", "customers", "order_totals", "orders_id_seq"],
      ["1.2", "(4 rows)"],
      ["1.3", "customers_pkey", "customers_email_key"],
      ["1.4", "Ana Torres", "Emma Novak", "(5 rows)"],
      ["1.5", "Expanded display is on."],
      ["1.6", "-[ RECORD 1 ]", "Brazil Santos 1 kg"],
      ["1.8", "Command:     SELECT", "Syntax:"],
      ["2.1", "(16 rows)"],
      ["2.2", "Moka pot", "Travel mug", "(4 rows)"],
      ["2.4", "Colombia Huila", "Decaf Peru", "(2 rows)"],
      ["2.5", "(6 rows)"],
      ["2.6", "10.20", "19.90", "(5 rows)"],
      ["2.7", "Ana Torres", "Adam Nowak", "(2 rows)"],
      ["2.9", "with_tax", "8.23", "10.16", "7.14"],
      ["3.4", "Nora Quist    | 2024-12-24"],
      ["3.7", "1140.00"],
      ["4.2", " 4.50 | 59.00 |   20.00"],
      ["4.4", 'ERROR:  column "products.category" must appear in the GROUP BY clause'],
      ["4.5", "shipped   |   245"],
      ["4.6", "(3 rows)"],
      ["4.7", "16"],
      ["4.8", "(13 rows)"],
      ["5.1", '"orders_customer_id_fkey" FOREIGN KEY (customer_id) REFERENCES customers(id)'],
      ["5.2", "  1 | Ines Costa"],
      ["5.3", "Colombia Huila", "Earl Grey", "Hand grinder", "(3 rows)"],
      ["5.4", "Will Turner |     16"],
      ["5.5", "Julia Weber", "Nora Quist", "(5 rows)"],
      ["5.6", "15278.30"],
      ["6.1", "INSERT 0 1"],
      ["6.3", "3.10", "UPDATE 1"],
      ["6.4", "(4 rows)"],
      ["6.5", "UPDATE 4"],
      ["6.6", "DELETE 1"],
      ["6.7", "    16\n"],
      ["7.4", '"reviews_stars_check"', '"reviews_product_id_fkey"'],
      ["7.7", "Colombia Huila 250 g |   4.5", "Moka pot 6 cups      |   3.0"],
      ["8.1", 'violates check constraint "reviews_stars_check"'],
      ["8.2", 'violates foreign key constraint "reviews_product_id_fkey"'],
      ["8.3", 'null value in column "product_id"', "violates not-null constraint"],
      ["8.4", 'invalid input syntax for type integer: "five"'],
      ["8.5", 'duplicate key value violates unique constraint "customers_email_key"'],
      ["8.6", "INSERT 0 0"],
      ["8.7", "is still referenced from table"],
      ["8.8", 'HINT:  Perhaps you meant to reference the column "products.name".'],
      ["9.1", "(5 rows)"],
      ["9.2", 'Null display is "(none)".'],
      ["9.3", "     0\n"],
      ["9.4", "    40 |    35"],
      ["9.5", "    30\n"],
      ["9.6", "    35\n"],
      ["9.7", "Diego Ruiz   | online"],
      ["9.8", " (none) |     5"],
      ["10.1", "(6 rows)"],
      ["10.2", "(5 rows)"],
      ["10.3", "Colombia Huila", "Moka pot", "(2 rows)"],
      ["10.4", "79.23 | 226.80"],
      ["10.6", "|     0", "(7 rows)"],
      ["11.1", "Digital scale         | 22.00 |       2.00"],
      ["11.3", "Travel mug", "Sencha green tea", "(4 rows)"],
      ["11.4", "113.70", "605.20"],
      ["11.5", "-389.80", "721.70"],
      ["12.1", "BEGIN\n", "shop=*# "],
      ["12.2", "UPDATE 16"],
      ["12.3", "118.00"],
      ["12.4", "ROLLBACK\n", "shop=# "],
      ["12.5", "59.00"],
      ["12.7", "    41\n"],
      ["12.8", "violates foreign key constraint", "shop=!# "],
      ["12.9", "current transaction is aborted"],
      ["12.11", "    42\n"],
      ["13.1", "SELECT 50000"],
      ["13.3", "Seq Scan on visits"],
      ["13.5", "Bitmap Index Scan on visits_customer_idx"],
      ["13.6", "rows=10", "Execution Time"],
      ["13.7", "Seq Scan on visits"],
      ["14.1", "Ines Costa", "113.70"],
      ["14.2", "CREATE OR REPLACE VIEW public.order_totals AS"],
      ["14.3", "Will Turner | 1487.50"],
      ["14.6", " Ceramic mug   |     5\n Digital scale |    20\n(2 rows)"],
      ["14.7", "SELECT 13"],
      ["14.8", "2025-03-01 | 2345.80"],
      ["15.1", '{"material": "steel"}'],
      ["15.3", "(3 rows)"],
      ["15.4", "Moka pot 6 cups  |  300", "French press 1 l | 1000"],
      ["15.5", "organic       |     4"],
      ["15.6", '"new": true'],
      ["16.1", "name,country,since"],
      ["16.3", "COPY 5"],
      ["16.4", "Santos Trading   | Brazil   | 2018-11-20"],
      ["16.5", "COPY 3"],
      ["16.6", "user@sql-playground:~$ "],
      ["16.7", "name,price\nEarl Grey tea,6.80\nRooibos tea,5.90\nSencha green tea,8.40\n"],
      ["16.8", "     5\n"],
      ["16.9", "Brazil\nColombia\nEthiopia\nJapan\nSweden\n"],
      ["16.10", "CREATE TABLE public.suppliers"],
      ["16.11", "shop=# "],
      ["17.3", "INSERT 0 4"],
      ["17.5", "UPDATE 16"],
      ["17.6", "     0\n"],
      ["17.9", "COMMIT\n"],
      ["17.10", "category_id", "products_category_id_fkey"],
    ];
    for (const [step, ...texts] of promised) for (const text of texts) expect(screens.get(step), step).toContain(text);
  });

  it("count a statement typed over several lines, and in another case", async () => {
    pane.runs.length = 0;
    await pane.type("select name, price");
    await pane.type("  from products");
    expect(pane.runs).toEqual([]);
    await pane.type("  where category = 'tea';");
    expect(pane.runs).toHaveLength(1);
    expect(stepMatches("sql", pane.runs[0].line, sqlLessons[1].commands[2])).toBe(true);
    // One that was given up leaves nothing behind.
    await pane.type("select oops");
    await pane.keys("\x03");
    await pane.type(sqlLessons[1].commands[2]);
    expect(pane.runs.at(-1)!.line).toBe(sqlLessons[1].commands[2]);
  });
});
