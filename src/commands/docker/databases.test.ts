import { beforeEach, describe, expect, it } from "vitest";
import { dockerShell } from "./testShell";

let sh: ReturnType<typeof dockerShell>;
beforeEach(() => {
  sh = dockerShell();
});
const run = (line: string) => sh.run(line);
/** The last thing a session at the keyboard printed. */
const typed = (line: string, ...answers: string[]) => sh.type(line, ...answers, null).out;

describe("postgres", () => {
  const start = (more = "") => run(`docker run -d --name db -e POSTGRES_PASSWORD=secret -v pg:/var/lib/postgresql/data ${more} postgres:16`);
  const sql = (text: string, options = "-U postgres") => run(`docker exec db psql ${options} -c "${text}"`);

  it("needs a password to be made", () => {
    const r = run("docker run --rm postgres");
    expect(r.info).toContain('For example, "-e POSTGRES_PASSWORD=password" on "docker run".');
    expect(r.code).toBe(1);
    run("docker run -d --name open -e POSTGRES_HOST_AUTH_METHOD=trust postgres");
    expect(run("docker exec open pg_isready").out).toBe("/var/run/postgresql:5432 - accepting connections");
  });

  it("keeps the rows in its volume", () => {
    start();
    expect(run("docker exec db ls -l /var/lib/postgresql/data").out).not.toMatch(/ user /);
    expect(sql("create table t (id serial primary key, name text)").out).toBe("CREATE TABLE");
    expect(sql("insert into t (name) values ('Ana'), ('Luis')").out).toBe("INSERT 0 2");
    expect(sql("update t set name = 'Eva' where id = 1").out).toBe("UPDATE 1");
    expect(sql("delete from t where id = 2").out).toBe("DELETE 1");
    run("docker rm -f db");
    start();
    expect(run("docker logs db").out).toContain("PostgreSQL Database directory appears to contain a database; Skipping initialization");
    expect(sql("select * from t").out).toBe(" id | name \n----+------\n  1 | Eva\n(1 row)\n");
  });

  it("makes the user, the database and what the scripts say", () => {
    run("mkdir init");
    sh.write("init/2.sh", "echo from a script");
    sh.write("init/1.sql", "create table t (x int);", "insert into t values (7);");
    start("-e POSTGRES_USER=app -e POSTGRES_DB=shop -v ./init:/docker-entrypoint-initdb.d");
    expect(run("docker logs db").out).toMatch(/running \/docker-entrypoint-initdb.d\/1.sql\nCREATE TABLE\nINSERT 0 1[\s\S]*from a script/);
    expect(sql("select x from t", "-U app -d shop -tA").out).toBe("7");
    expect(sql("select 1", "-U postgres").err).toBe('psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: FATAL:  role "postgres" does not exist');
    expect(sql("select 1", "-U app -d nope").err).toContain('FATAL:  database "nope" does not exist');
  });

  it("stops when a script is wrong", () => {
    run("mkdir init");
    sh.write("init/1.sql", "create tabel t (x int);");
    start("-v ./init:/docker-entrypoint-initdb.d");
    expect(run("docker ps -a --format '{{.Status}}'").out).toMatch(/^Exited \(3\)/);
    expect(run("docker logs db").info).toContain('psql:/docker-entrypoint-initdb.d/1.sql:1: ERROR:  syntax error at or near "tabel"\nLINE 1: create tabel t');
  });

  it("takes a command after a statement on the same line", () => {
    start();
    const { out } = sh.type("docker exec -it db psql -U postgres", "create table t (id int); \\d t", "select 5; select 6;", "\\q");
    expect(out).toMatch(/CREATE TABLE\n +Table "public.t"\n[^]* 5\n[^]* 6\n/);
  });

  it("asks other containers for the password", () => {
    run("docker network create shop");
    start("--network shop");
    const from = (options: string) => run(`docker run --rm --network shop ${options} postgres:16 psql -h db -U postgres -tAc 'select 1'`);
    expect(from("").err).toContain("fe_sendauth: no password supplied");
    expect(from("-e PGPASSWORD=bad").err).toContain('FATAL:  password authentication failed for user "postgres"');
    expect(from("-e PGPASSWORD=secret").out).toBe("1");
    expect(run("docker run --rm postgres:16 psql -h db -U postgres").err).toBe('psql: error: could not translate host name "db" to address: Name or service not known');
  });

  it("does what psql does at the keyboard", () => {
    start();
    const out = typed("docker exec -it db psql -U postgres", "create table t (id int primary key,", "  name text);", "\\dt", "\\d t", "\\x", "select 1 as a;", "\\q");
    expect(out).toContain("psql (16.1 (Debian 16.1-1.pgdg120+1))");
    expect(out).toContain(" public | t    | table | postgres");
    expect(out).toContain('"t_pkey" PRIMARY KEY, btree (id)');
    expect(out).toContain("-[ RECORD 1 ]\na | 1");
    const wrong = sh.type("docker exec -it db psql -U postgres", "select * from nope;", "\\nope", "with x as (select 1) select 1;", "\\q");
    expect(wrong.err).toContain('ERROR:  relation "nope" does not exist\nLINE 1: select * from nope;\n                      ^');
    expect(wrong.err).toContain("invalid command \\nope");
    expect(wrong.note).toContain("the SQL engine of this playground does not do WITH");
  });

  it("goes back with ROLLBACK, and dumps what psql can read", () => {
    start();
    run("docker exec db psql -U postgres -c 'create table t (n numeric(6,2))' -c 'insert into t values (1.5)'");
    expect(run("docker exec db psql -U postgres -c 'begin' -c 'delete from t' -c 'rollback' -c 'select n from t' -tA").out).toMatch(/1\.50$/);
    run("docker exec db pg_dump -U postgres postgres > dump.sql; docker exec db psql -U postgres -c 'create database copy'");
    run("docker exec -i db psql -U postgres copy < dump.sql");
    expect(sql("select n from t", "-U postgres -d copy -tA").out).toBe("1.50");
  });

  it("does not read the files of another version, nor run as root", () => {
    start();
    run("docker rm -f db");
    const old = run("docker run --name old -e POSTGRES_PASSWORD=x -v pg:/var/lib/postgresql/data postgres:15");
    expect(old.info).toContain("FATAL:  database files are incompatible with server");
    expect(old.code).toBe(1);
    expect(run("docker run --rm --entrypoint postgres postgres").err).toContain('"root" execution of the PostgreSQL server is not permitted.');
  });
});

describe.each([
  { image: "mysql", client: "mysql", variable: "MYSQL", product: "MySQL" },
  { image: "mariadb", client: "mariadb", variable: "MARIADB", product: "MariaDB" },
])("$image", ({ image, client, variable, product }) => {
  const start = (more = "") => run(`docker run -d --name db -e ${variable}_ROOT_PASSWORD=secret -v my:/var/lib/mysql ${more} ${image}`);
  const sql = (text: string, options = "-uroot -psecret") => run(`docker exec db ${client} ${options} -e "${text}"`);

  it("needs a password to be made", () => {
    const r = run(`docker run --rm ${image}`);
    expect(r.info).toContain(`[ERROR] [Entrypoint]: Database is uninitialized and password option is not specified`);
    expect(r.info).toContain(`- ${variable}_ROOT_PASSWORD`);
    expect(r.code).toBe(1);
  });

  it("keeps the rows in its volume", () => {
    start(`-e ${variable}_DATABASE=shop`);
    sql("create table t (id int auto_increment primary key, name varchar(5)); insert into t (name) values ('Ana'), ('Luis'); update t set name = 'Eva' where id = 1; delete from t where id = 2", "-uroot -psecret shop");
    run("docker rm -f db");
    start();
    expect(run("docker logs db").out).not.toContain("Initializing database files");
    expect(sql("select * from shop.t").note + sql("select * from t", "-uroot -psecret shop").out).toContain("id\tname\n1\tEva");
  });

  it("lets a user into its database and no other", () => {
    start(`-e ${variable}_DATABASE=shop -e ${variable}_USER=app -e ${variable}_PASSWORD=pw`);
    expect(run("docker logs db").out).toContain("Giving user app access to schema shop");
    expect(sql("show databases", "-uapp -ppw").out).toBe("Database\ninformation_schema\nshop");
    expect(sql("create database other", "-uapp -ppw").err).toBe("ERROR 1044 (42000) at line 1: Access denied for user 'app'@'%' to database 'other'");
    expect(sql("select 1", "-uapp -pbad").err).toBe("ERROR 1045 (28000): Access denied for user 'app'@'localhost' (using password: YES)");
    expect(sql("select 1", "-uapp").err).toContain("(using password: NO)");
  });

  it("draws boxes at the keyboard, and asks for the password", () => {
    start();
    const r = sh.type(`docker exec -it db ${client} -uroot -p`, "secret", "create database shop;", "use shop", "create table t (id int, price decimal(6,2));", "insert into t values (1, 2.5);", "select * from t;", "select * from t\\G", "select COUNT(*) from t;", "select * from t where id = 2;", "exit");
    expect(r.out).toContain("+------+-------+\n| id   | price |\n+------+-------+\n|    1 |  2.50 |\n+------+-------+\n1 row in set (0.00 sec)");
    expect(r.out).toContain("*************************** 1. row ***************************\n   id: 1\nprice: 2.50");
    expect(r.out).toContain("| COUNT(*) |");
    expect(r.out).toContain("Empty set");
    expect(r.out).toMatch(/Bye$/);
  });

  it("numbers its errors", () => {
    start(`-e ${variable}_DATABASE=shop`);
    const error = (text: string, database = "shop") => sql(text, `-uroot -psecret ${database}`).err;
    sql("create table t (id int primary key, name varchar(3) not null)", "-uroot -psecret shop");
    expect(error("select * from t", "")).toBe("ERROR 1046 (3D000) at line 1: No database selected");
    expect(error("select 1", "nope")).toBe("ERROR 1049 (42000): Unknown database 'nope'");
    expect(error("create table t (id int)")).toContain("ERROR 1050 (42S01) at line 1: Table 't' already exists");
    expect(error("select nope from t")).toContain("ERROR 1054 (42S22) at line 1: Unknown column 'nope' in 'field list'");
    expect(error("select * from nope")).toContain("ERROR 1146 (42S02) at line 1: Table 'shop.nope' doesn't exist");
    expect(error("insert into t values (1, null)")).toContain("ERROR 1048 (23000)");
    expect(error("insert into t values (1, 'long')")).toContain("ERROR 1406 (22001)");
    expect(error("insert into t values (1, 'a'), (1, 'b')")).toContain("ERROR 1062 (23000) at line 1: Duplicate entry '1' for key");
    expect(error("selec 1")).toContain(`check the manual that corresponds to your ${product} server version for the right syntax to use near 'selec 1' at line 1`);
  });

  it("answers its other programs", () => {
    start(`-e ${variable}_DATABASE=shop`);
    const [dump, admin] = image === "mysql" ? ["mysqldump", "mysqladmin"] : ["mariadb-dump", "mariadb-admin"];
    expect(run(`docker exec db ${admin} -uroot -psecret ping`).out).toBe("mysqld is alive");
    sql("create table t (n decimal(6,2), s text); insert into t values (1, 'it''s')", "-uroot -psecret shop");
    run(`docker exec db ${dump} -uroot -psecret shop > dump.sql`);
    expect(run("cat dump.sql").out).toContain("INSERT INTO `t` VALUES (1.00,'it\\'s');");
    sql("create database copy");
    run(`docker exec -i db ${client} -uroot -psecret copy < dump.sql`);
    expect(sql("select s from t", "-uroot -psecret copy").out).toBe("s\nit's");
    run("docker stop db; docker start db");
    expect(run(`docker run --rm ${image} ${client} -h nohost -uroot -px`).err).toMatch(/ERROR 2005 \(HY000\): Unknown (MySQL )?server host 'nohost' \(-2\)/);
  });
});

describe("mariadb", () => {
  it("has the names of MySQL only in its old versions", () => {
    expect(run("docker run --rm mariadb mysql --version").err + run("docker run --rm mariadb mysql --version").info).toContain("mysql: not found");
    expect(run("docker run --rm mariadb:10.11 mysql --version").out).toMatch(/^mysql {2}Ver 10\.11\.6-MariaDB/);
  });
});

describe("redis", () => {
  const cli = (command: string) => run(`docker exec cache redis-cli ${command}`).out;
  /** What the client shows to someone who types it. */
  const answers = (...commands: string[]) => {
    const first = sh.s.execute.bind(sh.s);
    sh.s.size = { columns: 100, rows: 30 };
    const { stream } = first("docker exec -it cache redis-cli");
    const said = commands.map((c) => stream!.tick(c).lines.map((l) => l.content).join("\n"));
    stream!.tick("exit");
    sh.s.size = {};
    return said;
  };
  beforeEach(() => {
    run("docker run -d --name cache -v data:/data redis");
  });

  it("keeps the keys in its volume", () => {
    expect(cli("set color green")).toBe("OK");
    cli("rpush list a b");
    run("docker rm -f cache; docker run -d --name cache -v data:/data redis");
    expect(cli("get color")).toBe("green");
    expect(cli("lrange list 0 -1")).toBe("a\nb");
    expect(run("docker logs cache").out).toContain("Done loading RDB, keys loaded: 2, keys expired: 0.");
  });

  it("opens the data of an older save", () => {
    const db = sh.s.engine.processes.values().next().value!.session.vfs;
    db.writeFile("/data/dump.rdb", 'REDIS0011{"color":"red","n":"3"}');
    expect(cli("get color")).toBe("red");
    expect(cli("incr n")).toBe("4");
  });

  it("shows the kind of each answer at the keyboard", () => {
    expect(answers("set n 5", "get n", "incr n", "get nope", "keys nope", "rpush l a b", "lrange l 0 -1", "echo 'a \"b\"'", "scan 0 match l", "info keyspace")).toEqual([
      "OK", '"5"', "(integer) 6", "(nil)", "(empty array)", "(integer) 2", '1) "a"\n2) "b"', '"a \\"b\\""', '1) "0"\n2) 1) "l"', "# Keyspace\ndb0:keys=2,expires=0,avg_ttl=0\n",
    ]);
  });

  it.each<[string[], string[]]>([
    [["mset a 1 b 2", "mget a b c", "append a 23", "strlen a", "getrange a 0 1", "decrby a 3", "incrbyfloat a 0.5", "getset a x", "getdel a", "exists a b"], ["OK", "1\n2\n", "3", "3", "12", "120", "120.5", "120.5", "x", "1"]],
    [["set a 1 nx", "set a 2 nx", "set a 3 xx get", "get a", "setnx a 9", "rename a b", "type b", "del a b"], ["OK", "", "1", "3", "0", "OK", "string", "1"]],
    [["set a 1 ex 100", "ttl a", "persist a", "ttl a", "expire a 50", "ttl a", "ttl nope", "expire a -1", "get a"], ["OK", "100", "1", "-1", "1", "50", "-2", "1", ""]],
    [["rpush l b c", "lpush l a", "llen l", "lindex l -1", "lset l 0 z", "ltrim l 0 1", "lrange l 0 -1", "lrem l 0 z", "lpop l", "rpop l", "exists l"], ["2", "3", "3", "c", "OK", "OK", "z\nb", "1", "b", "", "0"]],
    [["sadd s a b", "sadd s b c", "scard s", "sismember s a", "sadd t b", "sinter s t", "sdiff s t", "sunion s t", "srem s a z"], ["2", "1", "3", "1", "1", "b", "a\nc", "a\nb\nc", "1"]],
    [["hset h a 1 b 2", "hset h a 3", "hget h a", "hgetall h", "hkeys h", "hvals h", "hlen h", "hexists h z", "hincrby h b 5", "hdel h a", "hmget h a b"], ["2", "0", "3", "a\n3\nb\n2", "a\nb", "3\n2", "2", "0", "7", "1", "\n7"]],
    [["zadd z 3 c 1 a 2 b", "zrange z 0 -1", "zrevrange z 0 0 withscores", "zscore z b", "zrank z c", "zrangebyscore z (1 +inf", "zincrby z 5 a", "zcount z 3 9", "zrem z a", "zcard z"], ["3", "a\nb\nc", "c\n3", "2", "2", "b\nc", "6", "2", "1", "2"]],
  ])("does %j", (commands, expected) => {
    // From a file, so that the signs do not go through the shell.
    const said = commands.map((c) => {
      sh.write("in", c);
      return run("docker exec -i cache redis-cli < in").out;
    });
    expect(said).toEqual(expected);
  });

  it("says what is wrong", () => {
    expect(answers("set s text", "lpush s a", "incr s", "get", "foo a b", "set s 1 zz", "select 99", "zadd z x a", "exec", "xadd s * a 1", 'set "a')).toEqual([
      "OK",
      "(error) WRONGTYPE Operation against a key holding the wrong kind of value",
      "(error) ERR value is not an integer or out of range",
      "(error) ERR wrong number of arguments for 'get' command",
      "(error) ERR unknown command 'foo', with args beginning with: 'a' 'b' ",
      "(error) ERR syntax error",
      "(error) ERR DB index is out of range",
      "(error) ERR value is not a valid float",
      "(error) ERR EXEC without MULTI",
      expect.stringContaining("XADD exists in redis, but this playground does not simulate it"),
      "Invalid argument(s)",
    ]);
    expect(run("docker run --rm redis redis-cli -h nope ping").err).toBe("Could not connect to Redis at nope:6379: Name or service not known");
    expect(run("docker run --rm redis redis-cli ping").err).toBe("Could not connect to Redis at 127.0.0.1:6379: Connection refused");
    expect(run("docker run --rm redis redis-cli --nope").err).toBe("Unrecognized option or bad number of args for: '--nope'");
    expect(run("docker exec cache redis-cli -e incr").code).toBe(1);
  });

  it("runs MULTI together, and keeps databases apart", () => {
    expect(answers("multi", "set a 1", "incr a", "exec", "multi", "del a", "discard", "get a", "select 1", "get a", "set b 1", "flushdb", "select 0", "dbsize")).toEqual(["OK", "QUEUED", "QUEUED", "1) OK\n2) (integer) 2", "OK", "QUEUED", "OK", '"2"', "OK", "(nil)", "OK", "OK", "OK", "(integer) 1"]);
  });

  it("asks for the password it was given", () => {
    run("docker run -d --name safe redis redis-server --requirepass pw --appendonly yes");
    const ask = (options: string) => run(`docker exec ${options}`);
    expect(ask("safe redis-cli ping").out).toContain("NOAUTH Authentication required.");
    expect(ask("safe redis-cli -a pw ping")).toMatchObject({ out: "PONG", info: "Warning: Using a password with '-a' or '-u' option on the command line interface may not be safe." });
    expect(ask("safe redis-cli -a pw --no-auth-warning ping").info).toBe("");
    expect(ask("safe redis-cli -a bad ping").info).toContain("AUTH failed: WRONGPASS invalid username-password pair or user is disabled.");
    expect(ask("-e REDISCLI_AUTH=pw safe redis-cli config get appendonly").out).toBe("appendonly\nyes");
    expect(ask("safe redis-cli -u redis://:pw@localhost:6379/2 --no-auth-warning dbsize").out).toBe("0");
  });

  it("reads a configuration file, and refuses what is not one", () => {
    sh.write("redis.conf", "# mine", "requirepass abc");
    run("docker run -d --name mine -v ./redis.conf:/etc/redis.conf redis /etc/redis.conf");
    expect(run("docker exec mine redis-cli -a abc ping").out).toBe("PONG");
    expect(run("docker run --rm redis redis-server /nope.conf").info).toBe("Fatal error, can't open config file '/nope.conf': No such file or directory");
    expect(run("docker run --rm redis --nope 1").info).toContain("Bad directive or wrong number of arguments");
  });

  it("shows itself as the real one", () => {
    expect(run("docker top cache").out).toMatch(/^redis .*redis-server \*:6379$/m);
    run("docker stop cache");
    expect(run("docker logs cache").out).toMatch(/User requested shutdown[\s\S]*Redis is now ready to exit, bye bye\.\.\.$/);
    expect(run("docker run --rm redis:6 redis-cli --version").out).toBe("redis-cli 6.2.14");
  });
});
