import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DockerEngine } from "@/lib/DockerEngine";
import { DockerSession } from "@/lib/DockerSession";
import { isNote } from "@/lib/process";
import type { ExecResult } from "@/lib/repl";

let s: DockerSession;
const read = (lines: ExecResult["lines"], code = 0) => {
  // eslint-disable-next-line no-control-regex
  const text = (keep: (l: ExecResult["lines"][number]) => boolean) => lines.filter((l) => !isNote(l) && keep(l)).map((l) => l.content.replace(/\x1b\[\d*m/g, "").replace(/\n$/, "")).join("\n");
  return { out: text((l) => l.type === "output"), err: text((l) => l.type === "error" && !l.info), progress: text((l) => !!l.info).replace(/ {2,}/g, "  "), code };
};
/** Type a line and give it as long as it asks for. */
const run = (line: string, ms = 20_000) => {
  const first = s.execute(line);
  const lines = [...first.lines];
  let { code } = first;
  let next: number | null = first.stream?.delay ?? null;
  for (let t = 0; first.stream && next !== null && t < ms; ) {
    vi.advanceTimersByTime(next);
    t += Math.max(next, 1);
    const step = first.stream.tick(null);
    lines.push(...step.lines);
    code = step.code ?? code;
    next = step.done ? null : step.next;
  }
  return read(lines, code);
};
const write = (text: string, name = "compose.yaml") => s.createFile(`/home/user/app/${name}`, text);
const names = () => s.engine.containers.map((c) => `${c.name} ${c.status}`).sort();

beforeEach(() => {
  vi.useFakeTimers();
  s = new DockerSession(new DockerEngine());
});
afterEach(() => vi.useRealTimers());

const APP = `services:
  web:
    build: .
    ports: ["3000:3000"]
    depends_on:
      db:
        condition: service_healthy
  db:
    image: postgres:15
    environment:
      POSTGRES_PASSWORD: \${PASSWORD:-secret}
    volumes:
      - data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD", "pg_isready"]
      interval: 1s
volumes:
  data:
`;

describe("docker compose", () => {
  it("up builds, pulls, connects and starts in order; down takes it all away but the data", () => {
    write(APP);
    const { progress, code } = run("docker compose up -d");
    expect(code).toBe(0);
    for (const line of ["db  Pulled", "web  Built", "Network app_default  Created", 'Volume "app_data"  Created', "Container app-db-1  Healthy", "Container app-web-1  Started"]) expect(progress).toContain(line);
    expect(progress.indexOf("app-db-1  Healthy")).toBeLessThan(progress.indexOf("app-web-1  Started"));
    expect(run("curl -s localhost:3000").out).toBe("Hello from my-app!");
    expect(run("docker compose exec web ping -c 1 db").out).toContain("64 bytes from app-db-1.app_default");
    expect(run("docker compose ps --format '{{.Service}} {{.State}}'").out).toBe("db running\nweb running");

    expect(run("docker compose down").progress).toContain("Network app_default  Removed");
    expect(names()).toEqual([]);
    expect(run("docker volume ls -q").out).toBe("app_data");
    run("docker compose up -d");
    expect(run("docker compose down -v").progress).toContain("Volume app_data  Removed");
    expect(run("docker compose down").progress).toContain("No resource found");
  });

  it("up again only touches what changed", () => {
    write(APP);
    run("docker compose up -d");
    const db = s.engine.containers.find((c) => c.name === "app-db-1")!.id;
    expect(run("docker compose up -d").progress).toContain("app-web-1  Running");
    run("sed -i 's/Hello/Bye/' server.js");
    const web = () => s.engine.containers.find((c) => c.name === "app-web-1")!.id;
    const before = web();
    run("docker compose up -d");
    expect(web()).toBe(before);
    expect(run("docker compose up -d --build").progress).toContain("app-web-1  Started");
    expect(web()).not.toBe(before);
    expect(run("curl -s localhost:3000").out).toBe("Bye from my-app!");
    expect(s.engine.containers.find((c) => c.name === "app-db-1")!.id).toBe(db);
    write(APP.replace("3000:3000", "4000:3000"));
    run("docker compose up -d");
    expect(run("docker compose port web 3000").out).toBe("0.0.0.0:4000");
  });

  it("without -d it shows every log together, and Ctrl+C stops it all", () => {
    write('services:\n  web:\n    image: nginx\n  once:\n    image: alpine\n    command: sh -c "echo hi; sleep 1; exit 3"\n');
    const first = s.execute("docker compose up");
    const lines = [...first.lines];
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(200);
      lines.push(...first.stream!.tick(null).lines);
    }
    const { out } = read(lines);
    expect(out).toContain("Attaching to once-1, web-1");
    expect(out).toContain("once-1  | hi");
    expect(out).toContain("web-1   | ");
    expect(out).toContain("once-1 exited with code 3");
    expect(read(first.stream!.interrupt()).out).toContain("Gracefully stopping...");
    expect(names()).toEqual(["app-once-1 stopped", "app-web-1 stopped"]);
    expect(run("docker compose logs once").out).toBe("once-1  | hi");

    // The second time it only shows what is new.
    const again = run("docker compose up --abort-on-container-exit");
    expect(again.out.match(/once-1 {2}\| hi/g)).toHaveLength(1);
    expect(again.out).toContain("Aborting on container exit...");
    expect(again.code).toBe(3);
  });

  it("waits for what depends_on asks, and says when it never comes", () => {
    write("services:\n  job:\n    image: alpine\n    command: sh -c 'sleep 2; exit 1'\n  web:\n    image: nginx\n    depends_on:\n      job:\n        condition: service_completed_successfully\n");
    expect(run("docker compose up -d").err).toBe(`service "job" didn't complete successfully: exit 1`);
    expect(names()).toEqual(["app-job-1 stopped", "app-web-1 created"]);
    write("services:\n  db:\n    image: alpine\n    command: sleep 100\n    healthcheck:\n      test: exit 1\n      retries: 2\n  web:\n    image: nginx\n    depends_on: { db: { condition: service_healthy } }\n");
    expect(run("docker compose up -d", 90_000).err).toBe("dependency failed to start: container app-db-1 is unhealthy");
  });

  it("scale, stop, start, restart, run and rm", () => {
    write("services:\n  cache:\n    image: redis\n");
    run("docker compose up -d --scale cache=3");
    expect(run("docker compose ps -q").out.split("\n")).toHaveLength(3);
    run("docker compose up -d");
    expect(names()).toEqual(["app-cache-1 running"]);
    run("docker compose stop");
    expect(run("docker compose ps -q").out).toBe("");
    expect(run("docker compose exec cache ls").err).toBe('service "cache" is not running');
    run("docker compose start");
    expect(run("docker compose restart cache").progress).toContain("app-cache-1  Started");
    expect(run("docker compose run --rm cache redis-cli -h cache ping").out).toBe("PONG");
    expect(names()).toEqual(["app-cache-1 running"]);
    expect(run("docker compose rm -sf").progress).toContain("app-cache-1  Removed");
  });

  it("reads .env, env_file, a file on top and another project name", () => {
    write("TAG=7\n", ".env");
    write("COLOR=red\nSIZE=1\n", "web.env");
    write("services:\n  web:\n    image: redis:${TAG}\n    env_file: web.env\n    environment:\n      - SIZE=2\n");
    write("services:\n  web:\n    environment:\n      EXTRA: $NOPE\n", "compose.override.yaml");
    const up = run("docker compose -p shop up -d");
    expect(up.progress).toContain('The "NOPE" variable is not set. Defaulting to a blank string.');
    expect(run("docker compose -p shop exec web env").out).toMatch(/COLOR=red[\s\S]*SIZE=2/);
    expect(run("docker ps --format '{{.Names}} {{.Image}}'").out).toBe("shop-web-1 redis:7");
    expect(run("docker compose ls").out).toMatch(/shop\s+running\(1\)\s+\/home\/user\/app\/compose.yaml/);
    expect(run("mkdir deep && cd deep && docker compose -p shop ps --services").out).toBe("web");
  });

  it("explains what is wrong with the file", () => {
    const problem = (text: string) => {
      write(text);
      return run("docker compose up -d").err;
    };
    expect(run("docker compose up").err).toBe("no configuration file provided: not found");
    expect(problem("services:\n  web:\n    imagen: nginx\n")).toBe("validating /home/user/app/compose.yaml: services.web additional properties 'imagen' not allowed");
    expect(problem("services:\n  web:\n    ports: ['80:80']\n")).toContain('service "web" has neither an image nor a build context specified');
    expect(problem("services:\n  web:\n    image: nginx\n    volumes: ['data:/x']\n")).toBe('service "web" refers to undefined volume data: invalid compose project');
    expect(problem("services:\n  a:\n    image: nginx\n    depends_on: [b]\n  b:\n    image: nginx\n    depends_on: [a]\n")).toContain("dependency cycle detected: a -> b -> a");
    expect(problem("services:\n  web:\n    image: nginx\n   ports: []\n")).toBe("yaml: line 4: mapping values are not allowed in this context");
    expect(problem("services:\n  web:\n    image: not-an-image\n")).toContain("pull access denied for not-an-image");
    expect(problem("services:\n  a:\n    image: nginx\n    ports: ['80:80']\n  b:\n    image: nginx\n    ports: ['80:80']\n")).toContain("port is already allocated");
    expect(run("docker compose up nope").err).toBe("no such service: nope");
  });
});
