import { describe, expect, it, vi } from "vitest";
import { DockerEngine } from "./DockerEngine";
import { DockerSession } from "./DockerSession";
import { isNote } from "./process";
import { dockerLessons } from "@/data/dockerLessons";

const fresh = () => new DockerSession(new DockerEngine());

/** Run a line; returns output text, error text and the plain prompt after it. */
const run = (s: DockerSession, line: string) => {
  const res = s.execute(line);
  const text = (t: string, info = false) => res.lines.filter((l) => l.type === t && !!l.info === info && !isNote(l)).map((l) => l.content).join("\n");
  return {
    out: [text("output"), text("output", true)].filter(Boolean).join("\n"),
    err: text("error"),
    /** What goes to stderr without being a failure: downloads, logs. */
    info: text("error", true),
    stream: res.stream,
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
      lesson.commands.forEach((cmd, i) => {
        const { out, info } = run(s, cmd);
        outputs.set(`${lesson.id}.${i + 1}`, `${info}${out}`);
      })
    );
    expect(outputs.get("2.1")).toBe("REPOSITORY   TAG   IMAGE ID   CREATED   SIZE");
    expect(outputs.get("3.1")).toContain("Unable to find image 'hello-world:latest' locally");
    expect(outputs.get("3.1")).toContain("Hello from Docker!");
    expect(outputs.get("3.3")).toMatch(/0\.0\.0\.0:8080->80\/tcp\s+my-nginx/);
    expect(outputs.get("4.3")).toMatch(/Exited \(0\)/);
    expect(outputs.get("6.2")).toContain('PRETTY_NAME="Ubuntu 22.04.3 LTS"');
    expect(outputs.get("6.5")).toBe("50x.html\nindex.html");
    expect(outputs.get("9.4")).toContain('"Subnet": "172.18.0.0/16"');
    expect(outputs.get("9.4")).toContain('"Name": "web"');
    expect(outputs.get("3.4")).toContain("Welcome to nginx!");
    expect(outputs.get("7.5")).toBe("Hello from my-app!");
    expect(outputs.get("10.3")).toContain("PING db (172.19.0.2)");
    expect(outputs.get("10.4")).toContain("database system is ready to accept connections");
    expect(outputs.get("11.4")).toContain("Deleted Networks:\nmy-network\nshop");
    expect(outputs.get("12.5")).toBe("Untagged: my-custom-nginx:latest");
    expect(outputs.get("12.6")).toBe("Loaded image: my-custom-nginx:latest");
  });
});

describe("docker run", () => {
  it("pulls a missing image, then reuses it", () => {
    const s = fresh();
    expect(run(s, "docker run -d nginx").info).toContain("Status: Downloaded newer image for nginx:latest");
    expect(run(s, "docker run -d nginx").info).not.toContain("Unable to find image");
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

  it("in the foreground it keeps the terminal until Ctrl+C, which stops it", () => {
    const s = fresh();
    const r = run(s, "docker run --name web nginx");
    expect(r.out).toContain("Configuration complete; ready for start up");
    expect(r.stream).toBeDefined();
    expect(run(new DockerSession(s.engine), "docker ps").out).toContain("web");
    const last = r.stream!.interrupt().map((l) => l.content).join("\n");
    expect(last).toContain("signal 3 (SIGQUIT) received, shutting down");
    expect(run(s, "docker ps -a").out).toMatch(/Exited \(0\).*web/);
  });

  it("a container lives as long as its command", () => {
    const s = fresh();
    run(s, "docker run -d --name a alpine echo hi");
    run(s, "docker run -d --name b alpine sleep 100");
    run(s, "docker run -d --name c alpine sh -c 'exit 3'");
    run(s, "docker run -dit --name d ubuntu");
    expect(run(s, "docker ps --filter name=a -a").out).toMatch(/Exited \(0\).*a$/m);
    expect(run(s, "docker ps").out).toMatch(/"sleep 100".*Up.*b$/m);
    expect(run(s, "docker ps -a").out).toMatch(/Exited \(3\).*c$/m);
    expect(run(s, "docker ps").out).toMatch(/Up.*d$/m);
    run(s, "docker run -d --name e alpine tail -f /dev/null");
    expect(run(s, "docker ps").out).toMatch(/Up.*e$/m);
    expect(run(s, "docker logs a").out).toBe("hi");
  });

  it("a command that does not listen to signals is killed: 137", () => {
    const s = fresh();
    run(s, "docker run -d --name a alpine sleep 100");
    expect(run(s, "docker stop a").note).toContain("waits 10 seconds");
    expect(run(s, "docker ps -a").out).toContain("Exited (137)");
    run(s, "docker run -d --name web nginx");
    expect(run(s, "docker stop web").note).toBe("");
    expect(run(s, "docker inspect -f '{{.State.ExitCode}}' web").out).toBe("0");
  });

  it("moves on by itself, and its log grows", () => {
    vi.useFakeTimers();
    try {
      const s = fresh();
      run(s, "docker run -d --name tick alpine sh -c 'for i in 1 2 3; do echo tick $i; sleep 1; done'");
      expect(run(s, "docker logs tick").out).toBe("tick 1");
      vi.advanceTimersByTime(2100);
      expect(run(s, "docker logs tick").out.split("\n")).toEqual(["tick 1", "tick 2", "tick 3"]);
      const follow = run(s, "docker logs -f --tail 1 tick");
      expect(follow.out).toBe("tick 3");
      vi.advanceTimersByTime(1000);
      expect(follow.stream!.tick().done).toBe(true);
      expect(run(s, "docker ps -a").out).toMatch(/Exited \(0\).*tick/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a container saved before logs were kept tells its start again, others do not", () => {
    const s = fresh();
    run(s, "docker run -d --name web nginx; docker run -d --name old nginx");
    const before = run(s, "docker logs web").out;
    const saved = JSON.parse(s.engine.serialize());
    delete saved.containers.find((c: { name: string }) => c.name === "old").logs;
    const again = new DockerSession(DockerEngine.deserialize(JSON.stringify(saved)));
    expect(run(again, "docker logs web").out).toBe(before);
    expect(run(again, "docker logs old 2>&1").out).toContain("start worker processes");
  });

  it("the exit status is the command's", () => {
    const s = fresh();
    run(s, "docker pull alpine");
    expect(run(s, "docker run alpine sh -c 'exit 7'; echo $?").out).toBe("7");
    expect(run(s, "docker run alpine nosuch; echo $?").out).toBe("127");
    expect(run(s, "docker run --rm alpine cat /nope || echo failed").out).toBe("failed");
  });

  it("databases need a password to start", () => {
    const s = fresh();
    run(s, "docker run -d --name pg postgres");
    expect(run(s, "docker ps -a").out).toMatch(/Exited \(1\).*pg/);
    expect(run(s, "docker logs pg").info).toContain("superuser password is not specified");
    run(s, "docker run -d --name my mysql");
    expect(run(s, "docker ps -a").out).toMatch(/Exited \(1\).*my/);
    run(s, "docker run -d --name ok -e POSTGRES_PASSWORD=x postgres");
    expect(run(s, "docker logs ok 2>&1 | tail -1").out).toContain("database system is ready to accept connections");
  });

  it("--entrypoint, -w, -u, -h and -e change how it runs", () => {
    const s = fresh();
    expect(run(s, "docker run --rm --entrypoint ls nginx /usr/share/nginx/html").out).toBe("50x.html\nindex.html");
    expect(run(s, "docker run --rm -w /srv/new alpine pwd").out).toBe("/srv/new");
    expect(run(s, "docker run --rm -u nobody alpine whoami").out).toBe("nobody");
    expect(run(s, "docker run --rm -h box alpine cat /etc/hostname").out).toBe("box");
    expect(run(s, "docker run --rm -e COLOR=red alpine sh -c 'echo $COLOR'").out).toBe("red");
    run(s, "printf 'A=1\\nB=two words\\n' > vars; export C=3");
    expect(run(s, "docker run --rm --env-file vars -e C alpine env | grep '^[ABC]='").out).toBe("A=1\nB=two words\nC=3");
  });

  it("-i reads what comes through a pipe", () => {
    const s = fresh();
    run(s, "docker pull alpine");
    expect(run(s, "echo hello | docker run -i --rm alpine tr a-z A-Z").out).toBe("HELLO");
    expect(run(s, "echo 'ls /etc/alpine-release; echo $((2+3))' | docker run -i --rm alpine sh").out).toBe("/etc/alpine-release\n5");
    expect(run(s, "echo x | docker run -it alpine sh").err).toBe("the input device is not a TTY");
  });
});

describe("inside a container", () => {
  it("-it attaches; exit stops a run container and returns to the host", () => {
    const s = fresh();
    run(s, "docker run -it --name box ubuntu bash");
    expect(s.prompt()).toMatch(/root@[0-9a-f]{12}:\/# /);
    expect(s.getStatus()).toBe("inside box");
    expect(run(s, "cd /etc").prompt).toMatch(/:\/etc# $/);
    const inside = run(s, "docker ps");
    expect(inside.err).toBe("docker: command not found");
    expect(inside.note).toContain("type exit to go back to the host");
    run(s, "exit 0");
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

  it("is a whole Linux of its own: files, pipes, users and processes", () => {
    const s = fresh();
    run(s, "docker run -it --name box ubuntu bash");
    run(s, "echo hola > /tmp/x && mkdir -p /srv/app");
    expect(run(s, "cat /tmp/x | tr a-z A-Z").out).toBe("HOLA");
    expect(run(s, "whoami; ls /home").out).toBe("root");
    expect(run(s, "ps aux | awk 'NR==2 {print $2, $11}'").out).toBe("1 bash");
    expect(run(s, "history | tail -1").out).toContain("history");
    expect(s.complete("cat /etc/os-re").options).toEqual(["/etc/os-release"]);
    run(s, "exit");
    // The host does not see any of it, and the container still has it.
    expect(run(s, "ls /tmp/x").err).toContain("No such file");
    run(s, "docker start box");
    expect(run(s, "docker exec box cat /tmp/x").out).toBe("hola");
  });

  it("goes on with the rest of the line after exit", () => {
    const s = fresh();
    run(s, "docker run -it --rm ubuntu bash && echo back");
    run(s, "false");
    expect(run(s, "exit 0").out).toBe("back");
    expect(run(s, "docker ps -aq").out).toBe("");
  });

  it("has only what its image brings, and installs the rest", () => {
    const s = fresh();
    run(s, "docker run -it --name box debian bash");
    const missing = run(s, "curl example.com");
    expect(missing.err).toBe("curl: command not found");
    expect(missing.note).toContain("apt-get update && apt-get install -y curl");
    expect(run(s, "apt-get install -y curl").err).toBe("E: Unable to locate package curl");
    run(s, "apt-get update && apt-get install -y curl");
    expect(run(s, "curl -s example.com | grep -c 'Example Domain'").out).not.toBe("0");
    run(s, "exit");
    run(s, "docker commit box with-curl");
    expect(run(s, "docker run --rm with-curl which curl").out).toBe("/usr/bin/curl");
    expect(run(s, "docker run --rm debian which curl; echo $?").out).toBe("1");
    expect(run(s, "docker run --rm alpine sh -c 'apk add curl > /dev/null && which curl'").out).toBe("/usr/bin/curl");
  });

  it("is saved with the page, and only what changed", () => {
    const s = fresh();
    run(s, "docker run -d --name web nginx");
    run(s, "docker exec web sh -c 'echo hi > /usr/share/nginx/html/index.html; rm /etc/nginx/mime.types'");
    const [saved] = JSON.parse(s.engine.serialize()).containers;
    expect(Object.keys(saved.changes).sort()).toEqual(["/etc/nginx/mime.types", "/usr/share/nginx/html/index.html"]);
    const again = new DockerSession(DockerEngine.deserialize(s.engine.serialize()));
    expect(run(again, "docker exec web cat /usr/share/nginx/html/index.html").out).toBe("hi");
    expect(run(again, "docker exec web ls /etc/nginx").out).toBe("conf.d\nnginx.conf");
    // It was running, so it still is, and it did not start twice.
    expect(run(again, "docker logs web").info.match(/start worker processes/g)).toHaveLength(1);
    expect(run(again, "docker stop web").note).toBe("");
  });
});

describe("volumes and folders of the host", () => {
  it("a volume outlives the containers that use it", () => {
    const s = fresh();
    run(s, "docker run --rm -v notes:/data alpine sh -c 'echo remember > /data/a.txt'");
    expect(run(s, "docker run --rm -v notes:/data alpine cat /data/a.txt").out).toBe("remember");
    expect(run(s, "sudo cat /var/lib/docker/volumes/notes/_data/a.txt").out).toBe("remember");
    const again = new DockerSession(DockerEngine.deserialize(s.engine.serialize()));
    expect(run(again, "docker run --rm -v notes:/data alpine cat /data/a.txt").out).toBe("remember");
    run(s, "docker volume rm notes");
    expect(run(s, "docker run --rm -v notes:/data alpine ls /data").out).toBe("");
  });

  it("two containers share one", () => {
    const s = fresh();
    run(s, "docker run -d --name a -v shared:/x alpine sleep 100");
    run(s, "docker run -d --name b -v shared:/y alpine sleep 100");
    run(s, "docker exec a sh -c 'echo ping > /x/f'");
    expect(run(s, "docker exec b cat /y/f").out).toBe("ping");
  });

  it("a new volume starts with what the image has there", () => {
    const s = fresh();
    run(s, "docker run -d --name web -v html:/usr/share/nginx/html nginx");
    expect(run(s, "sudo ls /var/lib/docker/volumes/html/_data").out).toContain("index.html");
  });

  it("a folder of the host is the same folder inside", () => {
    const s = fresh();
    run(s, "mkdir site && echo '<h1>mine</h1>' > site/index.html");
    run(s, "docker run -d --name web -v $(pwd)/site:/usr/share/nginx/html:ro nginx");
    expect(run(s, "docker exec web cat /usr/share/nginx/html/index.html").out).toBe("<h1>mine</h1>");
    run(s, "echo changed > site/index.html");
    expect(run(s, "docker exec web cat /usr/share/nginx/html/index.html").out).toBe("changed");
    expect(run(s, "docker exec web sh -c 'echo x > /usr/share/nginx/html/index.html'").err).toContain("Read-only file system");
    run(s, "docker run --rm -v ./site:/w alpine touch /w/made-inside");
    expect(run(s, "ls -l site | grep made").out).toContain("root root");
  });

  it("a database keeps its data in its volume", () => {
    const s = fresh();
    run(s, "docker run -d --name one -v pg:/var/lib/postgresql/data -e POSTGRES_PASSWORD=x postgres");
    run(s, "docker rm -f one");
    run(s, "docker run -d --name two -v pg:/var/lib/postgresql/data postgres");
    expect(run(s, "docker logs two").out).toContain("Skipping initialization");
    run(s, "docker run -d --name r -v cache:/data redis");
    expect(run(s, "docker exec r redis-cli set color green").out).toBe("OK");
    run(s, "docker rm -f r");
    run(s, "docker run -d --name r2 -v cache:/data redis");
    expect(run(s, "docker exec r2 redis-cli get color").out).toBe('"green"');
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
    expect(run(s, "docker images").out).not.toContain("<none>");
    run(s, "echo '// changed' >> server.js");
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
