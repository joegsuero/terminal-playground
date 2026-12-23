import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DockerEngine } from "@/lib/DockerEngine";
import { DockerSession } from "@/lib/DockerSession";
import type { ExecResult } from "@/lib/repl";
import { isNote } from "@/lib/process";
import { applyFormat } from "./template";

let s: DockerSession;
const read = (lines: ExecResult["lines"], code: number) => {
  const text = (type: string) => lines.filter((l) => l.type === type && !l.info && !isNote(l)).map((l) => l.content).join("\n");
  return { out: text("output"), err: text("error"), code };
};
const run = (line: string) => {
  const { lines, code } = s.execute(line);
  return read(lines, code);
};

beforeEach(() => {
  vi.useFakeTimers();
  s = new DockerSession(new DockerEngine());
});
afterEach(() => vi.useRealTimers());

describe("--format", () => {
  it("reads Go templates", () => {
    const data = { Name: "web", Ports: ["80", "443"], Env: { A: "1", B: "2" }, State: { Running: true } };
    expect(applyFormat("{{.Name}} {{upper .Name}} {{.Name | json}} {{len .Ports}}", data)).toBe('web WEB "web" 2');
    expect(applyFormat("{{range .Ports}}[{{.}}]{{end}} {{range $k, $v := .Env}}{{$k}}={{$v}} {{end}}", data)).toBe("[80][443] A=1 B=2 ");
    expect(applyFormat("{{if .State.Running}}up{{else}}down{{end}} {{index .Env \"B\"}} {{join .Ports \"+\"}}", data)).toBe("up 2 80+443");
    expect(applyFormat("a {{- .Name -}} b", data)).toBe("awebb");
    expect(applyFormat("{{.Env}} {{.Nope}}", data)).toBe("map[A:1 B:2] <no value>");
    expect(() => applyFormat("{{range .Ports}}x", data)).toThrow("unexpected EOF");
    expect(() => applyFormat("{{.Name", data)).toThrow("unclosed action");
    expect(() => applyFormat("{{shout .Name}}", data)).toThrow('function "shout" not defined');
  });

  it("works on the lists", () => {
    run("docker run -d --name web --label app=shop -p 8080:80 nginx");
    expect(run("docker ps --format '{{.Names}} {{.Image}} {{.Ports}}'").out).toBe("web nginx 0.0.0.0:8080->80/tcp");
    expect(run("docker ps --format 'table {{.Names}}\\t{{.Image}}'").out).toBe("NAMES     IMAGE\nweb       nginx");
    expect(JSON.parse(run("docker ps --format json").out)).toMatchObject({ Names: "web", State: "running", Labels: "app=shop" });
    // The list puts the line break in first, so the text between quotes is cut in two. To `inspect` it is what it looks like.
    expect(run("docker ps --format '{{\"\\n\"}}'").err).toBe("template parsing error: template: :1: unterminated quoted string");
    expect(run("docker inspect -f '{{.Name}}{{\"\\n\"}}' web").out).toBe("/web\n");
    expect(run("docker inspect -f '{{.Name}}\\n' web").out).toBe("/web\\n");
    expect(run("docker ps --format '{{.Foo}}'").err).toContain("can't evaluate field Foo");
    expect(run("docker images --format '{{.Repository}}:{{.Tag}}'").out).toBe("nginx:latest");
    expect(run("docker network ls --format '{{.Name}}'").out).toBe("bridge\nhost\nnone");
    expect(run("docker inspect -f '{{range $n, $v := .NetworkSettings.Networks}}{{$n}} {{$v.IPAddress}}{{end}}' web").out).toBe("bridge 172.17.0.2");
  });
});

describe("--filter", () => {
  it("takes several, and the same one twice means either", () => {
    run("docker run -d --name web --label app=shop nginx; docker run -d --name db redis; docker run --name old alpine sh -c 'exit 3'");
    const names = (filters: string) => run(`docker ps -a --format '{{.Names}}' ${filters}`).out.split("\n").filter(Boolean);
    expect(names("-f name=web -f name=db")).toEqual(["db", "web"]);
    expect(names("-f label=app -f status=running")).toEqual(["web"]);
    expect(names("-f exited=3")).toEqual(["old"]);
    expect(names("-f ancestor=redis")).toEqual(["db"]);
    expect(run("docker ps -f colour=red").err).toContain("invalid filter 'colour'");
  });
});

describe("prune asks", () => {
  const prune = (answer: string | null) => {
    run("docker rm -f old; docker run --name old alpine true");
    const first = s.execute("docker container prune");
    expect(first.ask?.prompt).toContain("Are you sure you want to continue? [y/N] ");
    const last = first.stream!.tick(answer);
    return read(last.lines, last.code ?? 0).out;
  };

  it("and only y goes ahead", () => {
    expect(prune("")).toBe("");
    expect(prune("n")).toBe("");
    expect(s.engine.containers).toHaveLength(1);
    expect(prune("y")).toContain("Deleted Containers:");
    expect(s.engine.containers).toHaveLength(0);
  });

  it("the answer can come through a pipe, and -f skips it", () => {
    run("docker run --name old alpine true");
    expect(run("echo n | docker system prune").out).not.toContain("Deleted");
    expect(run("echo y | docker system prune").out).toContain("Deleted Containers:");
    expect(run("docker volume create data && docker volume prune -af").out).toContain("Deleted Volumes:\ndata");
  });
});

describe("docker stats", () => {
  it("draws the table again every second until Ctrl+C", () => {
    run("docker run -d --name web nginx");
    const first = s.execute("docker stats");
    expect(first.lines[0].content).toContain("\x1b[2J\x1b[HCONTAINER ID");
    run("docker run -d --name db redis");
    vi.advanceTimersByTime(1000);
    const next = first.stream!.tick();
    expect(next.done).toBeFalsy();
    expect(next.next).toBe(1000);
    expect(next.lines[0].content).toContain("db");
    first.stream!.interrupt();
  });

  it("once when nobody is watching", () => {
    run("docker run -d --name web nginx");
    expect(run("docker stats --no-stream").out.split("\n")).toHaveLength(2);
    expect(run("docker stats | wc -l").out.trim()).toBe("2");
  });
});

describe("--restart", () => {
  const field = (f: string, name: string) => run(`docker inspect -f '{{.${f}}}' ${name}`).out;

  it("on-failure gives up after the tries it was given", () => {
    run("docker run -d --name crash --restart on-failure:2 alpine sh -c 'echo try; exit 3'");
    expect(run("docker ps").out).toContain("Restarting (3)");
    vi.advanceTimersByTime(5000);
    expect(run("docker logs crash").out).toBe("try\ntry\ntry");
    expect([field("RestartCount", "crash"), field("State.Status", "crash"), field("State.ExitCode", "crash")]).toEqual(["2", "exited", "3"]);
  });

  it("always comes back, until docker stop", () => {
    run("docker run -d --name loop --restart always alpine sh -c 'sleep 1'");
    vi.advanceTimersByTime(1300);
    expect(field("State.Status", "loop")).toBe("running");
    run("docker stop loop");
    vi.advanceTimersByTime(60_000);
    expect(field("State.Status", "loop")).toBe("exited");
    expect(run("docker run --restart sometimes alpine").err).toContain("invalid restart policy 'sometimes'");
    expect(run("docker run --rm --restart always alpine").err).toContain("conflicting options: --restart and --rm");
  });
});

describe("cp, diff, rename, top, wait and push", () => {
  it("cp works both ways, also with a stopped container", () => {
    run("docker run -d --name web -p 8080:80 nginx");
    run("echo mine > index.html && docker cp index.html web:/usr/share/nginx/html/");
    expect(run("curl -s localhost:8080").out).toBe("mine");
    run("docker stop web && docker cp web:/etc/nginx/conf.d conf");
    expect(run("cat conf/default.conf").out).toContain("listen");
    expect(run("rm -r conf").err).toBe("");
    expect(run("docker cp nope web:/tmp").err).toBe("lstat /home/user/app/nope: no such file or directory");
    expect(run("docker cp web:/nope .").err).toContain("Could not find the file /nope in container web");
    expect(run("docker cp a b").err).toContain("must specify at least one container source");
  });

  it("diff lists what a container changed", () => {
    run("docker run --name c1 alpine sh -c 'echo x > /tmp/a; echo y >> /etc/hostname; rm /etc/os-release'");
    const { out } = run("docker diff c1");
    expect(out).toContain("A /tmp/a");
    expect(out).toContain("D /etc/os-release");
    expect(out).toContain("C /etc\n");
  });

  it("rename, top, wait and push", () => {
    run("docker run -d --name a1 alpine sh -c 'exit 4'; docker run -d --name b1 redis");
    expect(run("docker wait a1").out).toBe("4");
    expect(run("docker rename a1 b1").err).toContain('Conflict. The container name "/b1" is already in use');
    run("docker rename a1 z1");
    expect(run("docker ps -a --format '{{.Names}}'").out).toBe("b1\nz1");
    expect(run("docker top b1").out).toMatch(/UID\s+PID[\s\S]*redis-server/);
    expect(run("docker top z1").err).toContain("is not running");
    expect(run("docker push redis").err).toBe("denied: requested access to the resource is denied");
    expect(run("docker push nope").err).toContain("does not exist locally");
  });
});
