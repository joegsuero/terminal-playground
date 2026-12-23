import { beforeEach, describe, expect, it } from "vitest";
import { DockerEngine } from "@/lib/DockerEngine";
import { DockerSession } from "@/lib/DockerSession";
import { isNote } from "@/lib/process";

let s: DockerSession;
const run = (line: string) => {
  const { lines, code } = s.execute(line);
  const text = (type: string) => lines.filter((l) => l.type === type && !l.info && !isNote(l)).map((l) => l.content).join("\n");
  return { out: text("output"), err: text("error"), code };
};
const ping = (network: string, host: string) => run(`docker run --rm ${network && `--network ${network}`} alpine sh -c 'ping -c 1 ${host} | tail -n +1'`);

beforeEach(() => {
  s = new DockerSession(new DockerEngine());
});

describe("from the host", () => {
  it("knows itself by localhost, by anything.localhost and by the names of /etc/hosts, and tells the server which one", () => {
    run("docker run -d --name web -p 80:80 nginx");
    run(`docker exec web sh -c "printf 'server { listen 80; server_name shop.local; return 200 shop; }\\nserver { listen 80 default_server; return 200 other; }' > /etc/nginx/conf.d/default.conf && nginx -s reload"`);
    expect(run("curl -s web.localhost").out).toBe("other");
    expect(run("curl shop.local").err + run("curl -s shop.local").out).not.toContain("shop\n");
    run("echo '127.0.0.1 shop.local # mine' | sudo tee -a /etc/hosts");
    expect(run("curl -s shop.local; curl -s -H 'Host: shop.local' localhost; wget -qO- shop.local").out).toBe("shopshopshop");
  });

  it("curl reaches a published port, and what nginx serves", () => {
    run("docker run -d --name web -p 8080:80 nginx");
    expect(run("curl -s localhost:8080").out).toContain("Welcome to nginx!");
    run("docker exec web sh -c 'echo mine > /usr/share/nginx/html/index.html'");
    expect(run("curl -s localhost:8080").out).toBe("mine");
    expect(run("curl -s -o /dev/null -w '%{http_code}' localhost:8080/nope").out).toBe("404");
    expect(run("docker logs web | tail -1").out).toMatch(/^172\.17\.0\.1 - - .*"GET \/nope HTTP\/1\.1" 404/);
    // The address of the container works too, and its own port.
    expect(run("curl -s 172.17.0.2").out).toBe("mine");
    run("docker stop web");
    expect(run("curl localhost:8080")).toMatchObject({ code: 7, err: expect.stringContaining("Failed to connect to localhost port 8080") });
  });

  it("a port nobody listens on inside, or only for itself, drops the connection", () => {
    run("docker run -d --name idle -p 5000:5000 alpine sleep 100");
    expect(run("curl localhost:5000")).toMatchObject({ code: 56, err: "curl: (56) Recv failure: Connection reset by peer" });
    run(`echo 'require("http").createServer((q, r) => r.end("hi")).listen(3000, "127.0.0.1")' > server.js && docker build -t app . && docker run -d --name app -p 3000:3000 app`);
    expect(run("curl -s localhost:3000").code).toBe(56);
    expect(run("docker exec app wget -qO- localhost:3000").out).toBe("hi");
    expect(run("docker exec app netstat -tln").out).toContain("127.0.0.1:3000");
  });

  it("a database is not a web server", () => {
    run("docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=x postgres");
    expect(run("curl localhost:5432").err).toBe("curl: (52) Empty reply from server");
  });

  it("--network host uses the ports of the host", () => {
    run("docker run -d --network host nginx");
    expect(run("curl -s localhost").out).toContain("Welcome to nginx!");
    expect(run("ss -tln").out).toContain("0.0.0.0:80");
  });
});

describe("between containers", () => {
  it("names work on a network of your own, and not on the default one", () => {
    run("docker network create shop");
    run("docker run -d --name db --network shop --network-alias database redis");
    expect(ping("shop", "db").out).toContain("64 bytes from 172.18.0.2: seq=0 ttl=64");
    expect(ping("shop", "database").out).toContain("1 packets received");
    expect(ping("", "db").err).toBe("ping: bad address 'db'");
    run("docker run -d --name old redis");
    expect(ping("", "old").err).not.toBe("");
    expect(ping("", "172.17.0.2").out).toContain("1 packets received");
    expect(run("docker run --rm --link old:cache redis redis-cli -h cache ping").out).toBe("PONG");
  });

  it("connect adds a network, disconnect takes it away", () => {
    run("docker network create a && docker network create b");
    run("docker run -d --name web --network a nginx");
    run("docker network connect --alias site b web");
    expect(run("docker run --rm --network a alpine wget -qO- web").out).toContain("nginx");
    expect(run("docker run --rm --network b alpine wget -qO- site").out).toContain("nginx");
    expect(Object.keys(JSON.parse(run("docker inspect -f '{{json .NetworkSettings.Networks}}' web").out))).toEqual(["a", "b"]);
    expect(run("docker network connect b web").err).toContain("already exists in network b");
    run("docker network disconnect b web");
    expect(run("docker run --rm --network b alpine wget -qO- site").err).toBe("wget: bad address 'site'");
    run("docker network disconnect a web");
    expect(run("docker network rm a b").out).toBe("a\nb");
  });

  it("an address belongs to one container at a time", () => {
    run("docker run -d --name a1 alpine sleep 9 && docker run -d --name b1 alpine sleep 9 && docker stop a1 && docker run -d --name c1 alpine sleep 9 && docker start a1");
    const ips = run("docker inspect -f '{{.NetworkSettings.IPAddress}}' a1 b1 c1").out.split("\n");
    expect(new Set(ips).size).toBe(3);
  });

  it("--network none and internal networks have no way out", () => {
    expect(ping("none", "example.com").err).not.toBe("");
    run("docker network create --internal closed");
    expect(ping("closed", "example.com").err).not.toBe("");
    expect(ping("", "example.com").out).toContain("1 packets received");
  });

  it("nginx passes requests on to an app, and says when it cannot", () => {
    run(`mkdir proxy && printf 'server {\\n  listen 80;\\n  location / {\\n    proxy_pass http://app:3000;\\n  }\\n}\\n' > proxy/default.conf`);
    run("docker network create shop && docker build -t my-app .");
    run("docker run -d --name early --network shop -v ./proxy:/etc/nginx/conf.d nginx");
    expect(run("docker logs early 2>&1 | tail -1").out).toContain('host not found in upstream "app" in /etc/nginx/conf.d/default.conf:4');
    run("docker run -d --name app --network shop my-app");
    run("docker run -d --name front --network shop -p 80:80 -v ./proxy:/etc/nginx/conf.d nginx");
    expect(run("curl -s localhost").out).toBe("Hello from my-app!");
    run("docker stop app");
    expect(run("curl -s localhost").out).toContain("502 Bad Gateway");
  });
});
