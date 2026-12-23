/** The images that serve pages, documents and messages: httpd, caddy, mongo, rabbitmq, wordpress, adminer, registry. */
import { beforeEach, describe, expect, it } from "vitest";
import { show, unpack } from "./mongoShell";
import { dockerShell } from "./testShell";

let sh: ReturnType<typeof dockerShell>;
beforeEach(() => {
  sh = dockerShell();
});
const run = (line: string) => sh.run(line);
const curl = (what: string) => run(`curl -s ${what}`).out;
/** What a container has in its log, whatever stream it went to. */
const logs = (name: string) => {
  const r = run(`docker logs ${name}`);
  return `${r.out}\n${r.info}`;
};

describe("httpd", () => {
  it("serves its files, and says so as Apache does", () => {
    run("docker run -d --name web -p 8080:80 httpd");
    expect(curl("localhost:8080")).toBe("<html><body><h1>It works!</h1></body></html>");
    expect(curl("localhost:8080/nope")).toContain("<h1>Not Found</h1>\n<p>The requested URL was not found on this server.</p>");
    expect(logs("web")).toMatch(/AH00558: httpd: Could not reliably determine .* using 172\.17\.0\.2\. Set the 'ServerName'/);
    expect(logs("web")).toMatch(/\[mpm_event:notice\] \[pid 1:tid \d+\] AH00489: Apache\/2\.4\.58 \(Unix\) configured -- resuming normal operations/);
    expect(logs("web")).toMatch(/172\.17\.0\.1 - - \[.*\] "GET \/ HTTP\/1\.1" 200 45\n.*"GET \/nope HTTP\/1\.1" 404 196/);
    run("docker stop web");
    expect(logs("web")).toContain("AH00492: caught SIGWINCH, shutting down gracefully");
    expect(run("docker ps -a --format '{{.Status}}'").out).toMatch(/^Exited \(0\)/);
  });

  it("lists a directory without an index, and sends to the one with a slash", () => {
    run("mkdir -p site/docs");
    sh.write("site/docs/a.txt", "a");
    run("docker run -d -p 8080:80 -v ./site:/usr/local/apache2/htdocs httpd");
    expect(run("curl -i localhost:8080/docs").out).toMatch(/301 Moved Permanently[^]*\nLocation: http:\/\/localhost:8080\/docs\/\n/);
    expect(curl("-L localhost:8080/docs")).toContain('<h1>Index of /docs</h1>\n<ul><li><a href="../"> Parent Directory</a></li>\n<li><a href="a.txt"> a.txt</a></li>');
  });

  it("has the newest version of the series a tag names", () => {
    expect(run("docker run --rm httpd:2.4-alpine httpd -v").out).toContain("Server version: Apache/2.4.58 (Unix)");
  });

  it("does not start with a configuration it cannot read", () => {
    run("docker run --rm httpd cat /usr/local/apache2/conf/httpd.conf > my.conf");
    run("sed -i 's/^Listen 80/Listen 8000/' my.conf");
    run("docker run -d -p 90:8000 -v ./my.conf:/usr/local/apache2/conf/httpd.conf httpd");
    expect(curl("localhost:90")).toContain("It works!");
    run("echo Lissten 80 >> my.conf");
    const r = run("docker run --rm -v ./my.conf:/usr/local/apache2/conf/httpd.conf httpd httpd -t");
    expect(r.info).toMatch(/^Syntax error on line \d+ of \/usr\/local\/apache2\/conf\/httpd\.conf:\nInvalid command 'Lissten', perhaps misspelled/);
    expect(r.code).toBe(1);
  });
});

it.each(["php:8.2-fpm", "openjdk:17-jdk-slim", "elasticsearch:8.11.1"])("%s can be pulled", (image) => {
  expect(run(`docker pull -q ${image}`)).toMatchObject({ code: 0, err: "" });
});

describe("caddy", () => {
  const start = (...file: string[]) => {
    sh.write("Caddyfile", ...file);
    return run("docker run -d --name web -p 80:80 -v ./Caddyfile:/etc/caddy/Caddyfile caddy");
  };

  it("serves its page and logs in JSON", () => {
    run("docker run -d --name web -p 80:80 caddy");
    expect(curl("localhost")).toContain("<title>Caddy works!</title>");
    const first = JSON.parse(logs("web").trim().split("\n")[0]);
    expect(first).toMatchObject({ level: "info", msg: "using provided configuration", config_file: "/etc/caddy/Caddyfile" });
    expect(logs("web")).toContain('"msg":"serving initial configuration"');
  });

  it("follows the Caddyfile, and changes with a reload", () => {
    run("docker network create net");
    run("docker run -d --name api --network net httpd");
    start(":80 {", '\trespond /health "ok"', "\tredir /old /new permanent", "\thandle_path /api/* {", "\t\treverse_proxy api", "\t}", "\treverse_proxy /gone/* nowhere:3000", "}");
    run("docker network connect net web");
    expect(curl("localhost/health")).toBe("ok");
    expect(run("curl -I localhost/old").out).toMatch(/301 Moved Permanently[^]*\nLocation: \/new\n/);
    expect(curl("localhost/api/")).toContain("It works!");
    expect(run("curl -i localhost/gone/x").out).toContain("502 Bad Gateway");
    expect(logs("web")).toContain("dial tcp: lookup nowhere on 127.0.0.11:53: no such host");
    sh.write("Caddyfile", ":80 {", '\trespond "new"', "}");
    expect(curl("localhost/health")).toBe("ok");
    expect(run("docker exec -w /etc/caddy web caddy reload").code).toBe(0);
    expect(curl("localhost/health")).toBe("new");
  });

  it("says what is wrong in the file, and what this playground does not do", () => {
    start(":80 {", "\tfile_serve", "}");
    expect(run("docker ps -a --format '{{.Status}}'").out).toMatch(/^Exited \(1\)/);
    expect(logs("web")).toContain("Error: adapting config using caddyfile: /etc/caddy/Caddyfile:2: unrecognized directive: file_serve");
    run("docker rm web");
    start(":80 {", "\tphp_fastcgi app:9000", "}");
    expect(logs("web")).toContain("does not imitate php_fastcgi");
  });
});

describe("mongo", () => {
  const start = (more = "") => run(`docker run -d --name db -v data:/data/db ${more} mongo:7`);
  const eval_ = (text: string, options = "") => run(`docker exec db mongosh --quiet ${options} --eval '${text}'`);

  it("keeps the documents in its volume", () => {
    start();
    expect(eval_('db.users.insertMany([{_id:1,name:"Ana",age:30,tags:["a"]},{_id:2,name:"Luis",age:25}])', "shop").out).toBe("{ acknowledged: true, insertedIds: { '0': 1, '1': 2 } }");
    expect(eval_('db.users.updateOne({name:"Ana"},{$inc:{age:1},$push:{tags:"b"}})', "shop").out).toContain("matchedCount: 1,\n  modifiedCount: 1,");
    run("docker rm -f db");
    start();
    expect(eval_("db.users.find({age:{$gt:26}},{_id:0})", "shop").out).toBe("[ { name: 'Ana', age: 31, tags: [ 'a', 'b' ] } ]");
    expect(eval_("db.users.find().sort({age:1}).limit(1)", "shop").out).toBe("[ { _id: 2, name: 'Luis', age: 25 } ]");
    expect(eval_('db.users.aggregate([{$group:{_id:null,avg:{$avg:"$age"}}}])', "shop").out).toBe("[ { _id: null, avg: 28 } ]");
    expect(eval_("db.users.insertOne({_id:1})", "shop").err).toBe("MongoServerError: E11000 duplicate key error collection: shop.users index: _id_ dup key: { _id: 1 }");
    expect(eval_("db.users.deleteMany({})", "shop").out).toBe("{ acknowledged: true, deletedCount: 2 }");
  });

  it("asks who you are when it has a root user, and needs both variables", () => {
    const half = run("docker run --rm -e MONGO_INITDB_ROOT_USERNAME=root mongo");
    expect(half).toMatchObject({ code: 1 });
    expect(half.info).toContain("error: missing 'MONGO_INITDB_ROOT_USERNAME' or 'MONGO_INITDB_ROOT_PASSWORD'");
    start("-e MONGO_INITDB_ROOT_USERNAME=root -e MONGO_INITDB_ROOT_PASSWORD=secret");
    expect(eval_("db.users.find()").err).toContain("requires authentication");
    expect(eval_("db.users.find()", "-u root -p bad").err).toBe("MongoServerError: Authentication failed.");
    expect(eval_("db.users.countDocuments()", '"mongodb://root:secret@localhost:27017/shop?authSource=admin"').out).toBe("0");
    expect(eval_('db.adminCommand("ping").ok').out).toBe("1");
  });

  it("indexes: a unique one says no to the same value twice", () => {
    start();
    expect(eval_('db.users.insertMany([{_id:1,email:"a"},{_id:2,email:"b"}]); db.users.createIndex({email:1},{unique:true})').out).toContain("email_1");
    expect(eval_("db.users.getIndexes()").out).toBe("[\n  { v: 2, key: { _id: 1 }, name: '_id_' },\n  { v: 2, key: { email: 1 }, name: 'email_1', unique: true }\n]");
    const twice = 'MongoServerError: E11000 duplicate key error collection: test.users index: email_1 dup key: { email: "a" }';
    expect(eval_('db.users.insertOne({email:"a"})').err).toBe(twice);
    expect(eval_('db.users.updateOne({_id:2},{$set:{email:"a"}})').err).toBe(twice);
    expect(eval_('db.users.updateOne({_id:1},{$set:{age:3}})').out).toContain("modifiedCount: 1");
    expect(eval_('db.users.createIndex({age:1},{expireAfterSeconds:5})').note).toContain("expireAfterSeconds");
    expect(eval_("show collections").out).toBe("users");
    expect(eval_('db.users.dropIndex("email_1"); db.users.insertOne({_id:3,email:"a"})').out).toBe("{ nIndexesWas: 2, ok: 1 }\n{ acknowledged: true, insertedId: 3 }");
    expect(eval_("db.users.createIndex({email:1},{unique:true})").err).toMatch(/^MongoServerError: Index build failed: [\w-]+: Collection test\.users \( [\w-]+ \) :: caused by :: E11000 /);
  });

  it("runs the scripts of its directory once", () => {
    run("mkdir init");
    sh.write("init/a.js", 'db = db.getSiblingDB("app");', 'db.createCollection("logs");', 'db.users.insertOne({ name: "Eva" }); // the first one');
    start("-v ./init:/docker-entrypoint-initdb.d");
    expect(eval_("db.getCollectionNames()", "app").out).toBe("[ 'logs', 'users' ]");
    expect(logs("db")).toContain("running /docker-entrypoint-initdb.d/a.js");
    expect(run("docker exec db ls -l /data/db").out).not.toMatch(/ user /);
    run("docker restart db");
    expect(eval_("db.users.countDocuments()", "app").out).toBe("1");
  });

  it("is a shell at the keyboard", () => {
    start();
    const r = sh.type("docker exec -it db mongosh", "use shop", "db.items.insertOne({", "  _id: 7 })", "show collections", "db.items.find()", "for (let i = 0; i < 3; i++) {}", "nope", "exit");
    expect(r.out).toContain("switched to db shop");
    expect(r.out).toContain("{ acknowledged: true, insertedId: 7 }");
    expect(r.out).toContain("items\n[ { _id: 7 } ]");
    expect(r.err).toBe("ReferenceError: nope is not defined");
    expect(r.note).toContain("mongosh runs JavaScript, and this playground does not");
  });

  it("is reached by its name from another container", () => {
    run("docker network create net");
    start("--network net");
    expect(run("docker run --rm --network net mongo:7 mongosh --quiet mongodb://db/shop --eval 'db.getName()'").out).toBe("shop");
    expect(run("docker run --rm --network net mongo:7 mongosh --host nope --eval 1").err).toBe("MongoNetworkError: getaddrinfo ENOTFOUND nope");
  });

  // What util.inspect of Node 22, which mongosh uses, prints for the same values.
  it("shows values as Node does", () => {
    expect(show(unpack({ acknowledged: true, insertedId: { $oid: "65a0b1c2d3e4f5a6b7c8d9e0" } }))).toBe("{\n  acknowledged: true,\n  insertedId: ObjectId('65a0b1c2d3e4f5a6b7c8d9e0')\n}");
    expect(show({ a: { b: { c: {} } } })).toBe("{ a: { b: { c: {} } } }");
    expect(show({ a: { b: { c: { d: 1 } } } })).toBe("{\n  a: { b: { c: { d: 1 } } }\n}");
    expect(show([3070, 9201, 4101, 1121, 9834, 5189, 5554, 921, 1750, 3465, 7372])).toBe("[\n  3070, 9201, 4101,\n  1121, 9834, 5189,\n  5554,  921, 1750,\n  3465, 7372\n]");
    expect(show(["it's", 'a"b'])).toBe(`[ "it's", 'a"b' ]`);
  });
});

describe("rabbitmq", () => {
  it("makes its user, and keeps the ones added", () => {
    run("docker run -d --name mq --hostname mq -p 15672:15672 -v mq:/var/lib/rabbitmq -e RABBITMQ_DEFAULT_USER=app -e RABBITMQ_DEFAULT_PASS=pw rabbitmq:3-management");
    expect(logs("mq")).toMatch(/Server startup complete; 4 plugins started\./);
    expect(run("docker exec mq rabbitmqctl add_user eva x").out).toContain('Adding user "eva" ...');
    expect(run("docker exec mq rabbitmqctl add_user eva x")).toMatchObject({ code: 70, err: 'Error:\nUser "eva" already exists' });
    run("docker rm -f mq");
    run("docker run -d --name mq --hostname mq -v mq:/var/lib/rabbitmq rabbitmq:3");
    expect(run("docker exec mq rabbitmqctl list_users").out).toBe("Listing users ...\nuser\ttags\napp\t[administrator]\neva\t[]");
    // The data has the name of the computer: without --hostname each container begins again.
    run("docker run -d --name other -v mq:/var/lib/rabbitmq rabbitmq:3");
    expect(run("docker exec other rabbitmqctl -q list_users").out).toBe("user\ttags\nguest\t[administrator]");
    expect(run("docker exec mq rabbitmq-diagnostics -q ping").out).toBe("Ping succeeded");
  });

  it("has a page and an API with the management plugin alone", () => {
    run("docker run -d --name mq -p 15672:15672 rabbitmq:3");
    expect(run("curl localhost:15672").code).not.toBe(0);
    run("docker exec mq rabbitmq-plugins enable rabbitmq_management");
    expect(curl("localhost:15672")).toContain("<title>RabbitMQ Management</title>");
    expect(curl("localhost:15672/api/overview")).toBe('{"error":"not_authorized","reason":"Not_Authorized"}');
    expect(JSON.parse(curl("-u guest:guest localhost:15672/api/whoami"))).toEqual({ name: "guest", tags: ["administrator"] });
  });
});

describe("wordpress and adminer", () => {
  it("installs itself in the database of a compose file, and stays there", () => {
    sh.write(
      "compose.yaml", "services:", "  db:", "    image: mariadb:11", "    environment: { MARIADB_ROOT_PASSWORD: root, MARIADB_DATABASE: wp, MARIADB_USER: wp, MARIADB_PASSWORD: secret }", "    volumes: [db:/var/lib/mysql]",
      "  blog:", "    image: wordpress:6", "    ports: ['8080:80']", "    environment: { WORDPRESS_DB_HOST: db, WORDPRESS_DB_USER: wp, WORDPRESS_DB_PASSWORD: secret, WORDPRESS_DB_NAME: wp }", "volumes: { db: }"
    );
    run("docker compose up -d");
    expect(run("docker compose logs blog").out).toContain("WordPress not found in /var/www/html - copying now...");
    expect(run("curl -i localhost:8080").out).toMatch(/302 Found[^]*\nLocation: http:\/\/localhost:8080\/wp-admin\/install.php\n/);
    expect(curl('-d "weblog_title=Mi blog&user_name=ana&admin_email=a@example.com" "localhost:8080/wp-admin/install.php?step=2"')).toContain("<h1>Success!</h1>");
    expect(run("docker compose exec db mariadb -uwp -psecret wp -Ne 'select post_title from wp_posts'").out).toContain("Hello world!");
    run("docker compose down");
    run("docker compose up -d");
    expect(curl("localhost:8080")).toContain("<h1>Mi blog</h1>");
    run("docker compose stop db");
    expect(run("curl -i localhost:8080").out).toMatch(/500 Internal Server Error[\s\S]*Error establishing a database connection/);
    expect(run("docker compose logs blog").out).toContain("mysqli_real_connect(): php_network_getaddresses: getaddrinfo for db failed");
  });

  it("shows where Adminer asks who you are", () => {
    run("docker run -d --name adm -p 8080:8080 -e ADMINER_DEFAULT_SERVER=mysql adminer");
    expect(curl("localhost:8080")).toContain('name="auth[server]" value="mysql"');
    expect(logs("adm")).toMatch(/PHP 7\.4\.33 Development Server \(http:\/\/\[::\]:8080\) started\n[\s\S]*\[200\]: GET \//);
  });
});

describe("registry", () => {
  it("takes images, says which it has and gives them back", () => {
    const start = () => run("docker run -d --name registry -p 5000:5000 -v reg:/var/lib/registry registry:2");
    start();
    run("docker pull alpine");
    run("docker tag alpine localhost:5000/team/app:1");
    expect(run("docker push localhost:5000/team/app:1").out).toMatch(/The push refers to repository \[localhost:5000\/team\/app\][\s\S]*1: digest: sha256:/);
    run("docker rmi localhost:5000/team/app:1 alpine");
    run("docker rm -f registry");
    expect(run("docker pull localhost:5000/team/app:1").err).toContain("connection refused");
    start();
    expect(curl("localhost:5000/v2/_catalog")).toBe('{"repositories":["team/app"]}');
    expect(curl("localhost:5000/v2/team/app/tags/list")).toBe('{"name":"team/app","tags":["1"]}');
    expect(run("docker run --rm localhost:5000/team/app:1 echo back").out).toContain("back");
    expect(run("docker pull localhost:5000/team/app:2").err).toContain("manifest unknown");
  });
});

describe("redirects", () => {
  it("are followed by curl -L and by wget", () => {
    sh.write("site.conf", "server {", "  listen 80;", "  location /old { return 301 /new; }", '  location /new { return 200 "new\\n"; }', "  location /loop { return 302 /loop; }", "}");
    run("docker run -d -p 8080:80 -v ./site.conf:/etc/nginx/conf.d/default.conf nginx");
    // nginx does not know the port that -p published.
    expect(run("curl -I localhost:8080/old").out).toContain("Location: http://localhost/new\n");
    run("docker rm -f $(docker ps -q)");
    run("docker run -d -p 80:80 -v ./site.conf:/etc/nginx/conf.d/default.conf nginx");
    expect(curl("-L localhost/old")).toBe("new");
    expect(run("curl -L localhost/loop")).toMatchObject({ code: 47, err: "curl: (47) Maximum (50) redirects followed" });
    expect(run("wget localhost/old").info).toContain("Location: http://localhost/new [following]");
    expect(run("cat old").out).toBe("new");
  });
});
