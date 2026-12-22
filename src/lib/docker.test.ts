import { describe, expect, it } from "vitest";
import { DockerEngine } from "./DockerEngine";
import { DockerSession } from "./DockerSession";
import { isNote } from "./process";
import { dockerLessons } from "@/data/dockerLessons";

const fresh = () => new DockerSession(new DockerEngine());

/** Run a line; returns output text, error text and the plain prompt after it. */
const run = (s: DockerSession, line: string) => {
  const res = s.execute(line);
  const text = (t: string) => res.lines.filter((l) => l.type === t && !isNote(l)).map((l) => l.content).join("\n");
  return {
    out: text("output"),
    err: text("error"),
    note: res.lines.filter((l) => l.segments?.[0]?.color === "note").map((l) => l.content).join("\n"),
    // eslint-disable-next-line no-control-regex
    prompt: s.prompt().replace(/\x1b\[[0-9;]*m/g, ""),
    exit: !!res.exit,
  };
};

describe("Docker lessons", () => {
  it("every step runs without an error, in order, on a fresh daemon", () => {
    const s = fresh();
    const failures: string[] = [];
    dockerLessons.forEach((lesson) =>
      lesson.commands.forEach((cmd, i) => {
        const r = run(s, cmd);
        if (r.err) failures.push(`lesson ${lesson.id} step ${i + 1} \`${cmd}\`: ${r.err}`);
      })
    );
    expect(failures).toEqual([]);
  });

  it("show what the lessons promise", () => {
    const s = fresh();
    const outputs = new Map<string, string>();
    dockerLessons.forEach((lesson) =>
      lesson.commands.forEach((cmd, i) => outputs.set(`${lesson.id}.${i + 1}`, run(s, cmd).out))
    );
    expect(outputs.get("2.1")).toBe("REPOSITORY   TAG   IMAGE ID   CREATED   SIZE");
    expect(outputs.get("3.1")).toContain("Unable to find image 'hello-world:latest' locally");
    expect(outputs.get("3.1")).toContain("Hello from Docker!");
    expect(outputs.get("3.3")).toMatch(/0\.0\.0\.0:8080->80\/tcp\s+my-nginx/);
    expect(outputs.get("4.3")).toMatch(/Exited \(0\)/);
    expect(outputs.get("6.2")).toContain('PRETTY_NAME="Ubuntu 22.04.3 LTS"');
    expect(outputs.get("6.5")).toBe("50x.html  index.html");
    expect(outputs.get("9.4")).toContain('"Subnet": "172.18.0.0/16"');
    expect(outputs.get("9.4")).toContain('"Name": "web"');
    expect(outputs.get("10.4")).toContain("Connecting to postgres at database:5432...");
    expect(outputs.get("11.4")).toContain("Deleted Networks:\nmy-network");
    expect(outputs.get("12.5")).toBe("Untagged: my-custom-nginx:latest");
    expect(outputs.get("12.6")).toBe("Loaded image: my-custom-nginx:latest");
  });
});

describe("docker run", () => {
  it("pulls a missing image, then reuses it", () => {
    const s = fresh();
    expect(run(s, "docker run -d nginx").out).toContain("Status: Downloaded newer image for nginx:latest");
    expect(run(s, "docker run -d nginx").out).not.toContain("Unable to find image");
  });

  it("refuses a name that is taken", () => {
    const s = fresh();
    run(s, "docker run -d --name web nginx");
    expect(run(s, "docker run -d --name web nginx").err).toContain('The container name "/web" is already in use');
  });

  it("refuses a host port that is taken, leaving the container Created", () => {
    const s = fresh();
    run(s, "docker run -d -p 8080:80 --name a nginx");
    expect(run(s, "docker run -d -p 8080:80 --name b nginx").err).toContain("Bind for 0.0.0.0:8080 failed: port is already allocated");
    expect(run(s, "docker ps -a").out).toMatch(/Created\s+b/);
  });

  it("does not know images that are not on Docker Hub", () => {
    expect(run(fresh(), "docker run my-made-up-image").err).toContain("pull access denied for my-made-up-image");
  });

  it("-d with a shell image exits at once, like the real thing", () => {
    const s = fresh();
    run(s, "docker run -d --name u ubuntu");
    expect(run(s, "docker ps").out).not.toContain(" u");
    expect(run(s, "docker ps -a").out).toMatch(/Exited \(0\).*\su$/m);
  });

  it("--rm removes the container when it exits", () => {
    const s = fresh();
    run(s, "docker run --rm alpine echo hi");
    expect(run(s, "docker ps -aq").out).toBe("");
  });

  it("runs a one-off command and prints its output", () => {
    expect(run(fresh(), "docker run alpine echo 'hello there'").out).toContain("hello there");
  });

  it("alpine has no bash", () => {
    const r = run(fresh(), "docker run -it alpine bash");
    expect(r.err).toContain('exec: "bash": executable file not found');
    expect(r.note).toContain("use sh");
  });

  it("a foreground service says what a real terminal would do", () => {
    const r = run(fresh(), "docker run nginx");
    expect(r.out).toContain("Configuration complete; ready for start up");
    expect(r.note).toContain("Ctrl+C");
  });

  it("postgres without a password exits with its real error in the logs", () => {
    const s = fresh();
    run(s, "docker run -d --name pg postgres");
    expect(run(s, "docker logs pg").out).toContain("superuser password is not specified");
  });
});

describe("inside a container", () => {
  it("-it attaches; exit stops a run container and returns to the host", () => {
    const s = fresh();
    run(s, "docker run -it --name box ubuntu bash");
    expect(s.prompt()).toMatch(/root@[0-9a-f]{12}:\/# /);
    expect(s.getStatus()).toBe("inside box");
    expect(run(s, "cd /etc").prompt).toMatch(/:\/etc# $/);
    expect(run(s, "docker ps").err).toBe("bash: docker: command not found");
    run(s, "exit");
    expect(s.prompt()).toContain("user@docker-playground");
    expect(run(s, "docker ps -a").out).toMatch(/Exited \(0\).*box/);
  });

  it("exit after exec leaves the container running", () => {
    const s = fresh();
    run(s, "docker run -d --name web nginx");
    run(s, "docker exec -it web bash");
    run(s, "exit");
    expect(run(s, "docker ps").out).toContain("web");
  });

  it("exec runs a single command without attaching", () => {
    const s = fresh();
    run(s, "docker run -d --name web nginx");
    expect(run(s, "docker exec web cat /usr/share/nginx/html/index.html").out).toContain("Welcome to nginx!");
    expect(s.prompt()).toContain("user@docker-playground");
  });

  it("exec into a stopped container fails", () => {
    const s = fresh();
    run(s, "docker run -d --name web nginx");
    run(s, "docker stop web");
    expect(run(s, "docker exec -it web bash").err).toContain("is not running");
  });

  it("a container stopped from another pane drops you back on the host", () => {
    const engine = new DockerEngine();
    const a = new DockerSession(engine);
    const b = new DockerSession(engine);
    run(a, "docker run -d --name web nginx");
    run(a, "docker exec -it web sh");
    run(b, "docker stop web");
    expect(run(a, "ls").note).toContain("back on the host");
    expect(a.prompt()).toContain("user@docker-playground");
  });

  it("a mounted volume shows up in the container", () => {
    const s = fresh();
    run(s, "docker run -it -v data:/srv/data --name box debian");
    expect(run(s, "ls /srv").out).toBe("data");
    expect(run(s, "exit").exit).toBe(false);
    expect(run(s, "docker volume ls").out).toContain("data");
  });
});

describe("images", () => {
  it("rmi refuses an image a container uses, unless the container goes first", () => {
    const s = fresh();
    run(s, "docker run hello-world");
    expect(run(s, "docker rmi hello-world").err).toContain("must force");
    run(s, "docker rm $(docker ps -aq)");
    expect(run(s, "docker rmi hello-world").out).toMatch(/^Untagged: hello-world:latest\nDeleted: sha256:/);
  });

  it("rmi by id refuses an image with two names", () => {
    const s = fresh();
    run(s, "docker pull nginx");
    run(s, "docker tag nginx mine/nginx:v1");
    const id = run(s, "docker images -q nginx").out;
    expect(run(s, `docker rmi ${id}`).err).toContain("referenced in multiple repositories");
    expect(run(s, `docker rmi -f ${id}`).out).toContain("Deleted:");
  });

  it("pull of an image you built yourself is denied", () => {
    const s = fresh();
    run(s, "docker build -t my-app .");
    expect(run(s, "docker pull my-app").err).toContain("pull access denied");
  });

  it("rebuilding a tag leaves the old image dangling", () => {
    const s = fresh();
    run(s, "docker build -t my-app .");
    run(s, "docker build -t my-app .");
    expect(run(s, "docker images").out).toMatch(/<none>\s+<none>/);
    expect(run(s, "docker image prune -f").out).toContain("Deleted Images:");
  });

  it("save > file and load < file work as redirects", () => {
    const s = fresh();
    run(s, "docker pull alpine");
    run(s, "docker save alpine > alpine.tar");
    expect(run(s, "ls").out).toContain("alpine.tar");
    run(s, "docker rmi alpine");
    expect(run(s, "docker load < alpine.tar").out).toBe("Loaded image: alpine:latest");
  });
});

describe("the Docker shell", () => {
  it("substitutes $(...) and backticks", () => {
    const s = fresh();
    run(s, "docker run -d --name a nginx");
    run(s, "docker run -d --name b nginx");
    expect(run(s, "docker stop $(docker ps -q)").out.split("\n")).toHaveLength(2);
    expect(run(s, "docker rm `docker ps -aq`").out.split("\n")).toHaveLength(2);
  });

  it("runs && only after success, ; always", () => {
    const s = fresh();
    expect(run(s, "docker stop nope && docker ps").out).toBe("");
    expect(run(s, "docker stop nope ; docker ps").out).toContain("CONTAINER ID");
  });

  it("inspect -f reads Go template paths and ranges", () => {
    const s = fresh();
    run(s, "docker run -d --name web nginx");
    expect(run(s, "docker inspect -f '{{.State.Status}}' web").out).toBe("running");
    expect(run(s, "docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' web").out).toBe("172.17.0.2");
  });

  it("ends with the status Docker ends with", () => {
    const s = fresh();
    expect(run(s, "docker stop nope; echo $?").out).toBe("1");
    expect(run(s, "docker run --bogus nginx; echo $?").out).toBe("125");
    expect(run(s, "docker run --name bad! nginx || echo failed").out).toBe("failed");
  });

  it("prune without -f says it answered for you", () => {
    const r = run(fresh(), "docker system prune");
    expect(r.out).toContain("Are you sure you want to continue? [y/N] y");
    expect(r.note).toContain("-f skips the question");
  });

  it("built-in networks cannot be removed; a busy custom one neither", () => {
    const s = fresh();
    expect(run(s, "docker network rm bridge").err).toContain("pre-defined network");
    run(s, "docker network create n1");
    run(s, "docker run -d --network n1 --name w nginx");
    expect(run(s, "docker network rm n1").err).toContain("has active endpoints");
  });

  it("completes container names after docker stop", () => {
    const s = fresh();
    run(s, "docker run -d --name my-nginx nginx");
    expect(s.complete("docker stop my").options).toEqual(["my-nginx"]);
  });
});

describe("the computer Docker runs on", () => {
  it("has a full shell: pipes, redirections, variables and history", () => {
    const s = fresh();
    run(s, "docker pull nginx");
    run(s, "docker pull alpine");
    expect(run(s, "docker images | tail -n +2 | wc -l").out).toBe("2");
    expect(run(s, "docker images | grep nginx | awk '{print $1}'").out).toBe("nginx");
    run(s, "for n in a b c; do docker run -d --name web-$n nginx; done");
    expect(run(s, "docker ps --filter name=web -q | wc -l").out).toBe("3");
    run(s, "docker ps -q > ids.txt");
    expect(run(s, "wc -l < ids.txt").out).toBe("3");
    expect(run(s, "history | tail -1").out).toContain("history | tail -1");
  });

  it("keeps the app's files, which can be changed and are saved", () => {
    const s = fresh();
    expect(run(s, "pwd").out).toBe("/home/user/app");
    expect(run(s, "echo *").out).toBe("Dockerfile package.json server.js");
    run(s, "echo '# mine' >> Dockerfile");
    const again = new DockerSession(DockerEngine.deserialize(s.engine.serialize()));
    expect(run(again, "tail -1 Dockerfile").out).toBe("# mine");
  });

  it("docker save writes a real file: it moves, lists and loads like one", () => {
    const s = fresh();
    run(s, "docker pull alpine");
    run(s, "docker save -o alpine.tar alpine");
    expect(run(s, "tar -tf alpine.tar").out).toContain("manifest.json");
    expect(run(s, "ls -lh alpine.tar").out).toContain("7.5M");
    run(s, "mkdir backup && mv alpine.tar backup/");
    expect(run(s, "docker load -i alpine.tar").err).toBe("open alpine.tar: no such file or directory");
    expect(run(s, "docker load -i backup/alpine.tar").out).toBe("Loaded image: alpine:latest");
    expect(run(s, "docker save alpine | gzip > a.tgz && gunzip -c a.tgz | docker load").out).toBe("Loaded image: alpine:latest");
    expect(run(s, "docker save alpine").err).toContain("cowardly refusing");
    expect(run(s, "docker load -i Dockerfile").err).not.toBe("");
  });

  it("completes files, commands and what docker knows", () => {
    const s = fresh();
    run(s, "docker run -d --name my-nginx nginx");
    expect(s.complete("cat Do").options).toEqual(["Dockerfile"]);
    expect(s.complete("dock").options).toEqual(["docker"]);
    expect(s.complete("docker images | gre").options).toEqual(["grep"]);
    expect(s.complete("echo; docker sto").options).toEqual(["stop"]);
    expect(s.complete("docker build -f Do").options).toEqual(["Dockerfile"]);
  });

  it("help is about docker, and --help about the subcommand", () => {
    const s = fresh();
    expect(run(s, "help").out).toContain("Management Commands:");
    expect(run(s, "docker run --help").out).toContain("--name string");
    expect(run(s, "docker --help").out).toContain("Usage:  docker");
  });
});

describe("DockerEngine", () => {
  it("starts empty, with the built-in networks", () => {
    const e = new DockerEngine();
    expect(e.containers).toEqual([]);
    expect(e.images).toEqual([]);
    expect(e.networks.map((n) => n.name)).toEqual(["bridge", "host", "none"]);
  });

  it("round-trips through serialize, and reads saves from before volumes and networks", () => {
    const s = fresh();
    run(s, "docker run -d -v v1:/data --name web nginx");
    const copy = DockerEngine.deserialize(s.engine.serialize());
    expect(copy.containers[0].name).toBe("web");
    expect(copy.volumes[0].name).toBe("v1");
    const old = DockerEngine.deserialize(JSON.stringify({ containers: [], images: [] }));
    expect(old.networks.map((n) => n.name)).toEqual(["bridge", "host", "none"]);
    expect(old.volumes).toEqual([]);
    expect(old.host.exists("/home/user/app/Dockerfile")).toBe(true);
  });

  it("turns the archives of older saves into files", () => {
    const image = { id: "sha256:abc", repository: "alpine", tag: "3", size: "7.8MB", created: "2026-01-01T00:00:00.000Z" };
    const s = new DockerSession(DockerEngine.deserialize(JSON.stringify({ containers: [], images: [], archives: { "a.tar": [image] } })));
    expect(run(s, "docker load -i a.tar").out).toBe("Loaded image: alpine:3");
  });
});
