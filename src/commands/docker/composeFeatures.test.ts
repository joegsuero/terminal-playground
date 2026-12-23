import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Answer, answerOf, dockerShell } from "./testShell";

let d: ReturnType<typeof dockerShell>;
/** Type a line and give it the time it asks for. */
const run = (line: string, limit = 60_000): Answer => {
  const first = d.s.execute(line);
  const lines = [...first.lines];
  let { code } = first;
  let next: number | null = first.stream?.delay ?? null;
  for (let t = 0; first.stream && next !== null && t < limit; ) {
    vi.advanceTimersByTime(next);
    t += Math.max(next, 1);
    const step = first.stream.tick(null);
    lines.push(...step.lines);
    code = step.code ?? code;
    next = step.done ? null : step.next;
  }
  const a = answerOf({ lines, code });
  // eslint-disable-next-line no-control-regex
  return { ...a, out: a.out.replace(/\x1b\[\d*m/g, ""), info: a.info.replace(/\x1b\[\d*[mAJ]/g, "").replace(/ {2,}/g, "  ") };
};
const file = (text: string, name = "compose.yaml") => d.s.vfs.writeFile(`/home/user/app/${name}`, text);
const names = (format = "{{.Names}}") => run(`docker ps -a --format '${format}'`).out.split("\n").filter(Boolean).sort();

beforeEach(() => {
  vi.useFakeTimers();
  d = dockerShell();
});
afterEach(() => vi.useRealTimers());

describe("variables in compose.yaml", () => {
  const image = (value: string) => {
    file(`services:\n  web:\n    image: "${value}"\n`);
    const r = run("docker compose config --images");
    return r.err || r.out;
  };
  it("have defaults, alternatives and errors", () => {
    run("export TAG=7 EMPTY=");
    expect(image("redis:$TAG")).toBe("redis:7");
    expect(image("redis:${NOPE:-6}")).toBe("redis:6");
    expect(image("redis:${EMPTY-6}x")).toBe("redis:x");
    expect(image("redis:${EMPTY:-6}")).toBe("redis:6");
    expect(image("redis:${NOPE:-${TAG:-5}}")).toBe("redis:7");
    expect(image("redis${TAG:+:alpine}")).toBe("redis:alpine");
    expect(image("redis:$$TAG")).toBe("redis:$TAG");
    expect(image("redis:${NOPE:?set it}")).toBe("error while interpolating services.web.image: required variable NOPE is missing a value: set it");
    expect(image("redis:${NOPE?}")).toBe("error while interpolating services.web.image: required variable NOPE is missing a value");
    expect(image("redis:${TAG")).toBe('invalid interpolation format for services.web.image: "redis:${TAG". You may need to escape any $ with another $');
  });

  it("come from .env, --env-file and the shell, which wins", () => {
    file("# a comment\nTAG=6 # another\nNAME='a $b'\nFULL=\"v${TAG}\"\nexport X=1\n", ".env");
    file("services:\n  web:\n    image: redis:${TAG}\n    environment:\n      NAME: ${NAME}\n      FULL: ${FULL}\n      X:\n");
    expect(run("docker compose config").out).toContain("image: redis:6");
    expect(run("docker compose config").out).toMatch(/FULL: v6\n\s+NAME: a \$b\n\s+X: "1"/);
    expect(run("TAG=7 docker compose config --images").out).toBe("redis:7");
    file("TAG=5\n", "prod.env");
    expect(run("docker compose --env-file prod.env config --images").out).toBe("redis:5");
    expect(run("docker compose --env-file no.env config").err).toBe("couldn't find env file: /home/user/app/no.env");
  });

  it("env_file goes to the container, and environment wins", () => {
    file("COLOR=red\nSIZE=\"very big\"\n", "web.env");
    file("services:\n  web:\n    image: alpine\n    command: env\n    env_file:\n      - web.env\n      - path: no.env\n        required: false\n    environment:\n      COLOR: blue\n");
    const { out } = run("docker compose run --rm web");
    expect(out).toContain("COLOR=blue");
    expect(out).toContain("SIZE=very big");
    file("services:\n  web:\n    image: alpine\n    env_file: no.env\n");
    expect(run("docker compose up -d").err).toBe("env file /home/user/app/no.env not found: stat /home/user/app/no.env: no such file or directory");
  });
});

describe("profiles", () => {
  const FILE = "services:\n  web:\n    image: nginx\n  debug:\n    image: alpine\n    command: sleep 100\n    profiles: [tools]\n";
  it("stay out until someone asks for them", () => {
    file(FILE);
    run("docker compose up -d");
    expect(names()).toEqual(["app-web-1"]);
    expect(run("docker compose --profile tools config --services").out).toBe("web\ndebug");
    expect(run("docker compose config --profiles").out).toBe("tools");
    run("docker compose up -d debug");
    expect(names()).toEqual(["app-debug-1", "app-web-1"]);
    run("docker compose down");
    run("COMPOSE_PROFILES=tools docker compose up -d");
    expect(names()).toHaveLength(2);
    file(`${FILE}  app:\n    image: nginx\n    depends_on: [debug]\n`);
    expect(run("docker compose up -d").err).toBe('service "debug" is required by "app" but is disabled. Can be enabled by profiles [tools]');
  });
});

describe("a service has the settings of docker run", () => {
  it("limits, files, security, health and stopping", () => {
    file(`services:
  web:
    image: nginx:alpine
    ports: ["127.0.0.1:8080:80", "5353:53/udp"]
    read_only: true
    tmpfs: /tmp
    init: true
    cap_drop: [ALL]
    extra_hosts: ["db:10.0.0.9"]
    stop_grace_period: 3s
    expose: ["9000"]
    labels: { team: web }
    logging: { driver: json-file, options: { max-size: 1m } }
    healthcheck: { test: wget -qO- localhost, interval: 5s, retries: 2 }
    deploy: { resources: { limits: { cpus: "0.5", memory: 64M } } }
`);
    expect(run("docker compose up -d").err).toBe("");
    const f = (path: string) => d.inspect(path, "app-web-1");
    expect([f(".HostConfig.Memory"), f(".HostConfig.NanoCpus"), f(".HostConfig.ReadonlyRootfs"), f(".HostConfig.Init"), f(".Config.StopTimeout"), f(".HostConfig.LogConfig.Config")]).toEqual(["67108864", "500000000", "true", "true", "3", '{"max-size":"1m"}']);
    expect(run("docker compose exec web cat /etc/hosts").out).toContain("10.0.0.9\tdb");
    expect(run("docker compose port web 80").out).toBe("127.0.0.1:8080");
    expect(run("docker compose port --protocol udp web 53").out).toBe("0.0.0.0:5353");
    expect(run("docker compose port web 99").err).toContain("no port 99/tcp for container app-web-1");
    vi.advanceTimersByTime(5100);
    expect(run("docker compose ps").out).toContain("(healthy)");
    expect(run("docker compose ps --format '{{.Service}} {{.Health}}'").out).toBe("web healthy");
  });

  it("secrets and configs are files", () => {
    file("s3cret\n", "pw.txt");
    file(`services:
  app:
    image: alpine
    command: sleep 100
    secrets:
      - password
      - { source: token, target: tok }
    configs:
      - { source: conf, target: /etc/app.conf }
      - plain
secrets:
  password: { file: ./pw.txt }
  token: { environment: TOKEN }
configs:
  conf: { content: "name=\${NAME:-x}" }
  plain: { file: package.json }
`);
    expect(run("docker compose up -d").err).toBe('environment variable "TOKEN" required by secret "token" is not set');
    run("export TOKEN=abc; docker compose up -d");
    expect(run("docker compose exec app sh -c 'cat /run/secrets/password; cat /run/secrets/tok; echo; cat /etc/app.conf; echo; head -1 /plain'").out).toBe("s3cret\nabc\nname=x\n{");
    expect(run("docker compose exec app sh -c 'echo x > /run/secrets/password'").err).toContain("Read-only file system");
    file("services:\n  app:\n    image: alpine\n    secrets: [nope]\n");
    expect(run("docker compose up -d").err).toBe('service "app" refers to undefined secret nope: invalid compose project');
    file("services:\n  app:\n    image: alpine\n    secrets: [a]\nsecrets:\n  a: { file: ./no.txt }\n");
    expect(run("docker compose up -d").err).toContain("bind source path does not exist: /home/user/app/no.txt");
  });

  it("replicas, pull_policy, networks with addresses and external things", () => {
    file(`services:
  web:
    image: alpine
    command: sleep 100
    deploy: { replicas: 2 }
    networks: { lan: { aliases: [www] } }
  db:
    image: alpine
    command: sleep 100
    networks: { lan: { ipv4_address: 10.5.0.9 } }
    volumes: ["data:/d", "shared:/s"]
networks:
  lan: { ipam: { config: [{ subnet: 10.5.0.0/24 }] } }
volumes:
  data: { labels: { keep: "yes" } }
  shared: { external: true }
`);
    expect(run("docker compose up -d").err).toBe('external volume "shared" not found');
    run("docker volume create shared; docker compose up -d");
    expect(names()).toEqual(["app-db-1", "app-web-1", "app-web-2"]);
    expect(run("docker compose exec --index 2 web ping -c 1 db").out).toContain("(10.5.0.9)");
    expect(run("docker compose exec db ping -c 1 www").out).toContain("1 packets received");
    expect(run("docker volume ls -q -f label=keep").out).toBe("app_data");
    run("docker compose down -v");
    expect(run("docker volume ls -q").out).toBe("shared");
  });
});

describe("files on top of others", () => {
  it("-f, override, extends and include", () => {
    run("mkdir common more");
    file("services:\n  base:\n    image: alpine\n    environment: { A: 1, B: 1 }\n    volumes: ['./src:/src']\n", "common/base.yaml");
    file("services:\n  extra:\n    image: redis\n    env_file: extra.env\n", "more/compose.yaml");
    file("E=1\n", "more/extra.env");
    file("include: [more/compose.yaml]\nservices:\n  web:\n    extends: { file: common/base.yaml, service: base }\n    environment: { B: 2 }\n    ports: ['80:80']\n");
    file("services:\n  web:\n    ports: ['81:81']\n    environment: [C=3]\n    command: echo hi\n", "prod.yaml");
    const model = JSON.parse(run("docker compose -f compose.yaml -f prod.yaml config --format json").out);
    expect(model.services.web.environment).toEqual({ A: "1", B: "2", C: "3" });
    expect(model.services.web.ports.map((p: { published: string }) => p.published)).toEqual(["80", "81"]);
    expect(model.services.web.command).toEqual(["echo", "hi"]);
    expect(model.services.web.volumes[0]).toMatchObject({ type: "bind", source: "/home/user/app/common/src", target: "/src" });
    expect(model.services.extra.environment).toEqual({ E: "1" });
    expect(run("docker compose -f nope.yaml config").err).toBe("open /home/user/app/nope.yaml: no such file or directory");
    file("services:\n  web:\n    extends: nope\n");
    expect(run("docker compose config").err).toContain('cannot extend service "web" in /home/user/app/compose.yaml: service "nope" not found');
  });

  it("config writes everything in full", () => {
    file("services:\n  web:\n    build: .\n    ports: ['8080:80']\n    volumes: ['data:/d']\n    depends_on: [db]\n  db:\n    image: postgres\nvolumes:\n  data:\n");
    expect(run("docker compose config").out).toBe(`name: app
services:
  db:
    command: null
    entrypoint: null
    image: postgres
    networks:
      default: null
  web:
    build:
      context: /home/user/app
      dockerfile: Dockerfile
    command: null
    depends_on:
      db:
        condition: service_started
        required: true
    entrypoint: null
    networks:
      default: null
    ports:
      - mode: ingress
        target: 80
        published: "8080"
        protocol: tcp
    volumes:
      - type: volume
        source: data
        target: /d
        volume: {}
networks:
  default:
    name: app_default
volumes:
  data:
    name: app_data`);
    expect(run("docker compose config --hash web").out).toMatch(/^web [0-9a-f]{64}$/);
    expect(run("docker compose config -o full.yaml && docker compose -f full.yaml config -q").code).toBe(0);
    file('version: "3"\nservices:\n  web:\n    image: nginx\n');
    expect(run("docker compose config -q").info).toContain("the attribute `version` is obsolete, it will be ignored");
  });

  it.each([
    ["services:\n  web:\n    image: nginx\n    depends_on: { db: { condition: ready } }\n  db:\n    image: redis\n", "services.web.depends_on.db.condition must be one of the following"],
    ["services:\n  web:\n    image: nginx\n    depends_on: [db]\n", 'service "web" depends on undefined service "db": invalid compose project'],
    ["services:\n  web:\n    image: nginx\n    healthcheck: { test: [curl, localhost] }\n", "the first item must be either NONE, CMD or CMD-SHELL"],
    ["services:\n  web:\n    image: nginx\n    ports: ['a:b']\n", "invalid containerPort: a:b"],
    ["service:\n  web:\n    image: nginx\n", "(root) Additional property service is not allowed"],
    ["services:\n  web:\n    image: nginx\n    networks: [nope]\n", 'service "web" refers to undefined network nope'],
  ])("%j", (text, message) => {
    file(text);
    expect(run("docker compose up -d")).toMatchObject({ err: expect.stringContaining(message), code: 1 });
  });
});

describe("up, and what comes after", () => {
  it("--wait returns when all are healthy, or says who is not", () => {
    file("services:\n  web:\n    image: nginx:alpine\n    healthcheck: { test: 'test -f /ready', interval: 2s, retries: 3 }\n    command: sh -c 'sleep 4; touch /ready; sleep 100'\n");
    const ok = run("docker compose up --wait");
    expect(ok.code).toBe(0);
    expect(ok.info).toContain("Container app-web-1  Healthy");
    expect(run("docker compose ps").out).toContain("(healthy)");
    file("services:\n  web:\n    image: alpine\n    command: 'false'\n");
    expect(run("docker compose up --wait")).toMatchObject({ err: "container app-web-1 exited (1)", code: 1 });
  });

  it("--exit-code-from, --no-start, --no-recreate and --scale", () => {
    file("services:\n  test:\n    image: alpine\n    command: sh -c 'sleep 1; exit 5'\n  db:\n    image: redis\n");
    expect(run("docker compose up --exit-code-from test").code).toBe(5);
    expect(names("{{.Names}} {{.State}}")).toEqual(["app-db-1 exited", "app-test-1 exited"]);
    run("docker compose down; docker compose up --no-start");
    expect(names("{{.State}}")).toEqual(["created", "created"]);
    run("docker compose up -d --scale db=2");
    const id = run("docker compose ps -q db").out;
    run("docker compose up -d --scale db=2 --force-recreate db");
    expect(run("docker compose ps -q db").out).not.toBe(id);
    run("docker compose scale db=1");
    expect(names()).toEqual(["app-db-1", "app-test-1"]);
    expect(run("docker compose up -d --scale db=x").err).toContain("invalid --scale option");
    expect(run("docker compose up -d --abort-on-container-exit").err).toContain("incompatible");
  });

  it("a container made again keeps its volumes without a name, unless -V", () => {
    file("services:\n  db:\n    image: alpine\n    command: sleep 100\n    volumes: [/data]\n");
    run("docker compose up -d; docker compose exec db touch /data/kept");
    run("docker compose up -d --force-recreate");
    expect(run("docker compose exec db ls /data").out).toBe("kept");
    run("docker compose up -d --force-recreate -V");
    expect(run("docker compose exec db ls /data").out).toBe("");
  });

  it("cp, pause, kill, top, images, stats and wait", () => {
    file("services:\n  web:\n    image: nginx\n    deploy: { replicas: 2 }\n  job:\n    image: alpine\n    command: sh -c 'sleep 2; exit 3'\n");
    run("docker compose up -d && echo mine > i.html");
    expect(run("docker compose cp i.html web:/tmp/").info).toContain("app-web-2 copy i.html to app-web-2:/tmp/  Copied");
    expect(run("docker compose exec --index 2 web cat /tmp/i.html").out).toBe("mine");
    expect(run("docker compose cp web:/tmp/i.html back.html && cat back.html").out).toBe("mine");
    expect(run("docker compose cp nope:/x .").err).toBe("no such service: nope");
    expect(run("docker compose pause web").info).toContain("app-web-1  Paused");
    expect(run("docker compose ps web --format '{{.State}}'").out).toBe("paused\npaused");
    run("docker compose unpause");
    expect(run("docker compose wait job")).toMatchObject({ out: 'container "app-job-1" exited with status code 3', code: 3 });
    expect(run("docker compose top web").out).toMatch(/^app-web-1\nUID/);
    expect(run("docker compose images").out).toMatch(/CONTAINER\s+REPOSITORY\s+TAG\s+IMAGE ID\s+SIZE\napp-job-1\s+alpine\s+latest/);
    expect(run("docker compose stats --no-stream").out).toContain("app-web-2");
    expect(run("docker compose kill -s SIGKILL web").info).toContain("app-web-1  Killed");
    expect(run("docker compose ps -a --format '{{.Name}} {{.ExitCode}}' web").out).toBe("app-web-1 137\napp-web-2 137");
    expect(run("docker compose rm -f").info).toContain("app-web-1  Removed");
    expect(run("docker compose exec web ls").err).toBe('service "web" is not running');
  });

  it("logs with --tail, --since and no prefix", () => {
    file("services:\n  job:\n    image: alpine\n    command: sh -c 'for i in 1 2 3; do echo $$i; sleep 10; done'\n");
    run("docker compose up -d");
    vi.advanceTimersByTime(25_000);
    expect(run("docker compose logs -n 1 --no-log-prefix").out).toBe("3");
    expect(run("docker compose logs --since 20s job").out).toBe("job-1  | 2\njob-1  | 3");
    expect(run("docker compose logs -t -n 1").out).toMatch(/^job-1 {2}\| \d{4}-.*Z 3$/);
  });

  it("down --rmi and orphans", () => {
    file("services:\n  web:\n    build: .\n  db:\n    image: redis\n");
    run("docker compose up -d");
    file("services:\n  web:\n    build: .\n");
    expect(run("docker compose up -d").info).toContain("Found orphan containers ([app-db-1]) for this project.");
    expect(run("docker compose up -d --remove-orphans").info).toContain("Container app-db-1  Removed");
    expect(run("docker compose down --rmi local").info).toContain("Image app-web:latest  Removed");
    expect(run("docker images --format '{{.Repository}}'").out).toBe("redis");
    expect(run("docker compose down").info).toContain('No resource found to remove for project "app"');
    expect(run("docker compose down --rmi some").err).toBe('invalid value for --rmi: "some"');
  });

  it("a project goes by its name when its file is not here", () => {
    file("services:\n  web:\n    image: nginx\n");
    run("docker compose -p shop up -d; mkdir /tmp/x; cd /tmp/x");
    expect(run("docker compose ls").out).toMatch(/^NAME\s+STATUS\s+CONFIG FILES\nshop\s+running\(1\)/);
    expect(run("docker compose ps").err).toBe("no configuration file provided: not found");
    expect(run("docker compose -p shop ps --format '{{.Name}}'").out).toBe("shop-web-1");
    expect(run("docker compose -p shop down").info).toContain("Network shop_default  Removed");
    expect(run("docker compose -p nope ps").err).toBe("no configuration file provided: not found");
    expect(run("docker compose -p Shop ps").err).toContain('invalid project name "Shop"');
  });

  it("push needs a login, and dockerfile_inline builds without a file", () => {
    file("services:\n  web:\n    image: ana/web\n    build:\n      context: .\n      dockerfile_inline: |\n        FROM alpine\n        CMD echo inline\n");
    expect(run("docker compose run --rm web").out).toContain("inline");
    expect(run("docker compose push").err).toContain("denied");
    run("docker login -u ana -p x");
    expect(run("docker compose push").info).toContain("web  Pushed");
    expect(run("docker compose pull").code).toBe(0);
  });
});

describe("help", () => {
  it("each command has its own, and Tab reads it", () => {
    expect(run("docker compose up --help").out).toMatch(/^Usage:\s+docker compose up \[OPTIONS\] \[SERVICE\.\.\.\]\n\nCreate and start containers\n\nOptions:/);
    expect(run("docker compose").out).toContain("Define and run multi-container applications with Docker");
    expect(run("docker compose up --foo")).toMatchObject({ err: "unknown flag: --foo\nSee 'docker compose up --help'.", code: 125 });
    expect(run("docker compose watch").note).toContain("does not simulate it");
    expect(run("docker compose nope").err).toContain('unknown docker command: "compose nope"');
    expect(run("docker compose version").out).toBe("Docker Compose version v2.29.7");
    file("services:\n  web:\n    image: nginx\n");
    run("docker compose up -d");
    expect(d.s.complete("docker compose up --fo").options).toEqual(["--force-recreate"]);
    expect(d.s.complete("docker compose exec w").options).toEqual(["web"]);
    expect(d.s.complete("docker compose -f compose.yaml dow").options).toEqual(["down"]);
  });
});
