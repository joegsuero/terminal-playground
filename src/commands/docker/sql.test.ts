import { describe, expect, it } from "vitest";
import { Database, Dialect, execute, splitStatements, SqlError } from "./sql";

const who = { user: "me", database: "shop", version: "1" };
const open = (dialect: Dialect = "postgres") => {
  const db: Database = {};
  const run = (sql: string) => execute(db, sql, dialect, who);
  /** The kind of mistake it makes. */
  const wrong = (sql: string) => {
    try {
      run(sql);
    } catch (e) {
      if (e instanceof SqlError) return e.kind;
      throw e;
    }
    return "fine";
  };
  return { db, run, rows: (sql: string) => run(sql).rows, wrong };
};

const shop = (dialect?: Dialect) => {
  const o = open(dialect);
  o.run(`create table users (id ${dialect === "mysql" ? "int auto_increment" : "serial"} primary key, name varchar(10) not null, age int default 18, mail text unique)`);
  o.run("create table orders (id int primary key, user_id int references users(id), total numeric(10,2))");
  o.run("insert into users (name, age) values ('Ana', 30), ('Luis', null), ('Eva', 25)");
  o.run("insert into users (name) values ('Pau')");
  o.run("insert into orders values (1, 1, 9.5), (2, 1, 20), (3, 2, 3)");
  return o;
};

describe("reading rows", () => {
  it.each<[string, unknown[][]]>([
    ["select 1 + 2 * 3", [[7]]],
    ["select 7 / 2, 7 % 2", [[3, 1]]],
    ["select 'it''s'", [["it's"]]],
    ["select name from users where age > 26 or name like 'P%'", [["Ana"], ["Pau"]]],
    ["select name from users where age is null", [["Luis"]]],
    ["select name from users where id in (1, 3) and not age = 30", [["Eva"]]],
    ["select name from users where age between 20 and 27", [["Eva"]]],
    ["select name from users order by age desc, name limit 2", [["Luis"], ["Ana"]]],
    ["select name from users order by id limit 1 offset 2", [["Eva"]]],
    ["select upper(name) as n from users where id = 1", [["ANA"]]],
    ["select count(*), count(age), min(age), max(age), sum(age) from users", [[4, 3, 18, 30, 73]]],
    ["select u.name, count(o.id) from users u left join orders o on o.user_id = u.id group by u.name order by 2 desc, 1", [["Ana", 2], ["Luis", 1], ["Eva", 0], ["Pau", 0]]],
    ["select user_id from orders group by user_id having count(*) > 1", [[1]]],
    ["select distinct user_id from orders order by user_id", [[1], [2]]],
    ["select case when age > 20 then 'old' else 'young' end from users where id = 4", [["young"]]],
    ["select coalesce(age, 0) from users where id = 2", [[0]]],
  ])("%s", (sql, rows) => {
    expect(shop().rows(sql)).toEqual(rows);
  });

  it("shows the digits a type has", () => {
    const { rows, run } = shop();
    expect(rows("select total from orders order by id")).toEqual([["9.50"], ["20.00"], ["3.00"]]);
    expect(rows("select sum(total) from orders")).toEqual([["32.50"]]);
    run("insert into users (name, age) values ('Ivo', 27)");
    expect(rows("select avg(age) from users")).toEqual([["25.0000000000000000"]]);
    expect(rows("select avg(id) from users where id < 3")).toEqual([["1.5000000000000000"]]);
    expect(rows("select round(avg(total), 2) from orders")).toEqual([["10.83"]]);
    expect(shop("mysql").rows("select avg(age) from users")).toEqual([["24.3333"]]);
  });

  it("puts what has no value last in Postgres and first in MySQL", () => {
    expect(shop().rows("select age from users order by age")!.at(-1)).toEqual([null]);
    expect(shop("mysql").rows("select age from users order by age")![0]).toEqual([null]);
  });
});

describe("changing rows", () => {
  it("updates, deletes and gives back", () => {
    const { run, rows } = shop();
    expect(run("update users set age = age + 1 where name = 'Ana' returning id, age").rows).toEqual([[1, 31]]);
    expect(run("delete from users where age is not null and id > 1").tag).toBe("DELETE 2");
    expect(rows("select name from users")).toEqual([["Ana"], ["Luis"]]);
    run("alter table users add column city text default 'Lugo'");
    expect(rows("select city from users where id = 1")).toEqual([["Lugo"]]);
    run("truncate orders");
    expect(rows("select count(*) from orders")).toEqual([[0]]);
    run("drop table orders");
    run("drop table if exists orders");
  });

  it.each<[string, string]>([
    ["selec 1", "syntax"],
    ["select * from", "syntax"],
    ["select * from nope", "noTable"],
    ["select nope from users", "noColumn"],
    ["select id from users u join orders o on o.user_id = u.id", "ambiguous"],
    ["select name, count(*) from users", "grouping"],
    ["select nope(1)", "noFunction"],
    ["select 1 / 0", "division"],
    ["create table users (id int)", "tableExists"],
    ["drop table nope", "noTable"],
    ["insert into users (name) values (null)", "null"],
    ["insert into users (id, name) values (1, 'x')", "duplicate"],
    ["insert into users (name) values ('much too long')", "tooLong"],
    ["insert into users (name, age) values ('x', 'y')", "badValue"],
    ["insert into users (name, age) values ('x')", "count"],
    ["insert into orders values (9, 99, 1)", "foreign"],
    ["delete from users where id = 1", "stillReferenced"],
    ["with x as (select 1) select * from x", "unsupported"],
    ["select * from (select 1) x", "unsupported"],
    ["create table t2 as select * from users", "unsupported"],
    ["select name, row_number() over (order by id) from users", "unsupported"],
    ["select 'as over (' frm users", "syntax"],
  ])("%s is wrong: %s", (sql, kind) => {
    const { db, wrong } = shop();
    const before = JSON.stringify(Object.values(db).map((t) => t.rows));
    expect(wrong(sql)).toBe(kind);
    expect(JSON.stringify(Object.values(db).map((t) => t.rows))).toBe(before);
  });
});

describe("splitStatements", () => {
  it("cuts at the semicolons that are not in a text", () => {
    expect(splitStatements("select ';'; select 2; sel").map((s) => [s.text.trim(), s.open])).toEqual([["select ';';", false], ["select 2;", false], ["sel", true]]);
  });
});
