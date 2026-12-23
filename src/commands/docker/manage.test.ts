import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DockerEngine } from "@/lib/DockerEngine";
import { dockerShell } from "./testShell";

let d: ReturnType<typeof dockerShell>;
const run = (line: string) => d.run(line);

beforeEach(() => {
  vi.useFakeTimers();
  d = dockerShell();
});
afterEach(() => vi.useRealTimers());

describe("pause and unpause", () => {
  it("nothing moves in a paused container, and it answers nobody", () => {
    run("docker run -d --name clock alpine sh -c 'while true; do echo tick; sleep 1; done'; docker run -d --name web -p 8080:80 nginx");
    run("docker pause clock web");
    const ticks = run("docker logs clock").out;
    vi.advanceTimersByTime(5000);
    expect(run("docker logs clock").out).toBe(ticks);
    expect(run("docker ps --format '{{.State}} {{.Status}}' -f name=clock").out).toBe("paused Up 5 seconds (Paused)");
    expect(run("curl -m 1 localhost:8080").err).toContain("curl: (28)");
    expect(run("docker exec clock ls").err).toMatch(/^Error response from daemon: Container [0-9a-f]{64} is paused, unpause the container before exec$/);
    expect(run("docker rm clock").err).toContain("container is paused and must be unpaused first");
    expect(run("docker unpause clock web").out).toBe("clock\nweb");
    vi.advanceTimersByTime(3000);
    expect(run("docker logs clock").out.length).toBeGreaterThan(ticks.length);
    expect(run("curl -s localhost:8080").out).toContain("nginx");
  });

  it("says why it cannot", () => {
    run("docker run --name old alpine true; docker run -d --name web nginx; docker pause web");
    expect(run("docker pause old").err).toMatch(/container [0-9a-f]{64} is not running/);
    expect(run("docker pause web").err).toMatch(/container [0-9a-f]{64} is already paused/);
    expect(run("docker unpause old").err).toMatch(/Container [0-9a-f]{64} is not paused/);
    expect(run("docker pause nope")).toMatchObject({ err: "Error response from daemon: No such container: nope", code: 1 });
  });
});

describe("docker update", () => {
  it("changes the limits and the restart policy of a container that runs", () => {
    run("docker run -d --name one -m 100m polinux/stress stress --vm 1 --vm-bytes 50M");
    expect(run("docker update -m 80m --memory-swap 200m --cpus 1.5 --restart always one").out).toBe("one");
    expect(run("docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.NanoCpus}} {{.HostConfig.RestartPolicy.Name}}' one").out).toBe("83886080 1500000000 always");
    expect(run("docker update -m 1m one").err).toContain("Cannot update container");
    expect(run("docker update one").err).toBe("you must provide one or more flags when using this command");
    expect(run("docker update --restart never one").err).toContain("invalid restart policy 'never'");
  });
});

describe("docker events", () => {
  it("tells what happened, filtered and with a format", () => {
    run("docker network create lan; docker run -d --name web --network lan -v data:/data --label app=shop nginx; docker exec web ls; docker stop web; docker rm web; docker rmi nginx");
    const actions = (filters: string) => run(`docker events --since 1h --until 0s ${filters} --format '{{.Type}} {{.Action}}'`).out.split("\n");
    expect(actions("")).toEqual([
      "network create", "image pull", "volume create", "container create", "volume mount", "network connect", "container start", "container exec_create: ls", "container exec_start: ls", "container exec_die",
      "container kill", "container die", "network disconnect", "volume unmount", "container stop", "container destroy", "image untag", "image delete",
    ]);
    expect(actions("-f type=container -f event=start -f event=die")).toEqual(["container start", "container die"]);
    expect(actions("-f label=app=shop -f event=stop")).toEqual(["container stop"]);
    expect(run("docker events --since 1h --until 0s -f event=start").out).toMatch(/^\d{4}-\d\d-\d\dT[\d:]+\.\d{9}Z container start [0-9a-f]{64} \(app=shop, image=nginx, name=web\)$/);
    expect(JSON.parse(run("docker events --since 1h --until 0s -f event=die --format json").out)).toMatchObject({ status: "die", Type: "container", Actor: { Attributes: { exitCode: "0", name: "web" } } });
  });

  it("stays, and shows what happens while it is open", () => {
    const first = d.s.execute("docker events");
    expect(first.lines).toEqual([]);
    run("docker volume create data");
    vi.advanceTimersByTime(200);
    expect(first.stream!.tick().lines.map((l) => l.content).join()).toContain("volume create data (driver=local)");
    first.stream!.interrupt();
  });

  it("knows a bad filter or time", () => {
    expect(run("docker events --until 0s -f colour=red").err).toContain("invalid filter 'colour'");
    expect(run("docker events --since yesterday").err).toContain('failed to parse value as time or duration: "yesterday"');
  });
});

describe("export and import", () => {
  it("a container becomes a file, and the file an image without its past", () => {
    run("docker run --name one -e A=1 alpine sh -c 'echo kept > /kept'; docker export -o one.tar one");
    expect(run("tar tf one.tar").out).toContain("kept");
    expect(run("docker import -c 'CMD [\"cat\", \"/kept\"]' -m 'from a file' one.tar flat:1").out).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(run("docker run --rm flat:1").out).toBe("kept");
    expect(run("docker inspect -f '{{.Comment}} {{.Config.Env}}' flat:1").out).toMatch(/^from a file \[PATH=[^ ]+\]$/);
    expect(run("cat one.tar | docker import - piped && docker run --rm piped cat /kept").out).toContain("kept");
    expect(run("docker run flat:2").err).toContain("pull access denied");
  });

  it("says what is wrong", () => {
    expect(run("docker export nope").err).toMatch(/cowardly refusing to save to a terminal/);
    expect(run("docker export -o x.tar nope").err).toBe("Error response from daemon: No such container: nope");
    expect(run("docker import nope.tar").err).toBe("open nope.tar: no such file or directory");
    run("docker run --name one alpine; docker export -o one.tar one");
    expect(run("docker import -c 'RUN ls' one.tar").err).toContain("run is not a valid change command");
    // A saved image is not the same as an exported container.
    expect(run("docker load -i one.tar").err).not.toBe("");
  });
});

describe("docker cp with an archive", () => {
  it("- is standard output or input, never a file with that name", () => {
    run("docker run -d --name web nginx");
    expect(run("docker cp web:/etc/nginx - | tar -t").out).toBe("nginx/\nnginx/nginx.conf\nnginx/mime.types\nnginx/conf.d/\nnginx/conf.d/default.conf");
    expect(run("docker cp web:/etc/nginx/conf.d/. - > c.tar; tar -tf c.tar").out).toBe("default.conf");
    expect(run("docker cp web:/etc/hosts -").err).toContain("cowardly refusing to save to a terminal");
    expect(run("ls -- -").err).toContain("No such file");
    expect(run("docker cp - web:/tmp < c.tar; docker exec web ls /tmp").out).toBe("default.conf");
    expect(run("docker cp - web:/nope < c.tar").err).toContain("Could not find the file /nope in container web");
  });
});

describe("what is not the real thing", () => {
  it("a server known only by name says so, in its log too", () => {
    run("docker run -d --name cache memcached");
    const all = run("docker logs cache");
    expect(all).toMatchObject({ out: "Starting memcached...\nmemcached is ready" });
    expect(all.note).toContain("this is a stand-in");
    expect(run("docker logs -n 1 cache | cat").out).toBe("memcached is ready");
  });
  it("an image that exists but is not here is not called a mistake", () => {
    for (const name of ["phpmyadmin", "grafana/grafana", "prom/prometheus", "bitnami/redis", "dpage/pgadmin4"]) expect(run(`docker pull ${name}`).note, name).toContain("that image exists");
    expect(run("docker pull nobody/nothing").note).toBe("");
  });
});

describe("Docker Hub: search, login, push and logout", () => {
  it("search finds what can be run here", () => {
    expect(run("docker search nginx").out.split("\n")[1]).toMatch(/^nginx\s+Official build of Nginx\.\s+\d+\s+\[OK\]$/);
    expect(run("docker search --limit 1 --format '{{.Name}}' sql").out.split("\n")).toHaveLength(1);
    expect(run("docker search zzz").out).toBe("NAME      DESCRIPTION   STARS     OFFICIAL");
    expect(run("docker search --limit 500 x").err).toContain("invalid limit 500");
  });

  it("a push needs a login and your own name, and what was pushed can be pulled", () => {
    run("docker pull alpine; docker tag alpine ana/tool:1");
    expect(run("docker push ana/tool:1")).toMatchObject({ err: "denied: requested access to the resource is denied", code: 1 });
    expect(d.type("docker login", "ana", "s3cret").out).toContain("Login Succeeded");
    expect(run("cat ~/.docker/config.json").out).toContain("https://index.docker.io/v1/");
    expect(d.s.engine.serialize()).not.toContain("s3cret");
    expect(run("docker push ana/tool:1").out).toMatch(/1: digest: sha256:[0-9a-f]{64} size: \d+/);
    run("docker rmi ana/tool:1");
    expect(run("docker pull ana/tool:1").out).toContain("Status: Downloaded newer image for ana/tool:1");
    expect(run("docker pull ana/tool:2").err).toContain("manifest for ana/tool:2 not found");
    expect(run("docker logout").out).toBe("Removing login credentials for https://index.docker.io/v1/");
    expect(run("docker logout").out).toBe("Not logged in to https://index.docker.io/v1/");
  });

  it("login from a script", () => {
    expect(run("echo pw | docker login -u ana --password-stdin").out).toBe("Login Succeeded");
    expect(run("docker login -u ana -p pw").info).toBe("WARNING! Using --password via the CLI is insecure. Use --password-stdin.");
    expect(run("echo pw | docker login --password-stdin").err).toBe("Must provide --username with --password-stdin");
    expect(run("echo pw | docker login").err).toBe("Error: Cannot perform an interactive login from a non TTY device");
    expect(run("docker login -u a -p b other.example").err).toContain("no such host");
  });
});

describe("management commands", () => {
  it("say the same as the short ones", () => {
    run("docker container run -d --name web nginx");
    for (const [long, short] of [["container ls -a", "ps -a"], ["image ls", "images"], ["container inspect web", "inspect web"], ["image history nginx", "history nginx"], ["container port web", "port web"]]) expect(run(`docker ${long}`).out).toBe(run(`docker ${short}`).out);
    expect(run("docker container pause web && docker container unpause web && docker container stop web && docker container rm web").out).toBe("web\nweb\nweb\nweb");
    expect(run("docker image rm nginx").out).toContain("Untagged: nginx:latest");
    expect(run("docker container run nope").code).toBe(125);
  });

  it("help lists what there is, and each command has its own", () => {
    expect(run("docker container").out).toMatch(/unpause\s+Unpause all processes within one or more containers/);
    expect(run("docker container run --help").out).toContain("Usage:  docker container run [OPTIONS] IMAGE [COMMAND] [ARG...]");
    expect(run("docker volume create --help").out).toContain("--label list");
    expect(run("docker image foo").err).toBe("docker: 'image foo' is not a docker command.\nSee 'docker image --help'");
    // --help after the image is for the program.
    expect(run("docker run --rm alpine ls --help").out).not.toContain("docker run");
  });

  it("inspect of one kind only looks there", () => {
    run("docker volume create web; docker pull nginx");
    expect(run("docker container inspect web")).toMatchObject({ out: "[]", err: "Error response from daemon: No such container: web", code: 1 });
    expect(run("docker image inspect web").err).toBe("Error response from daemon: No such image: web:latest");
    expect(run("docker inspect --type volume -f '{{.Mountpoint}}' web").out).toBe("/var/lib/docker/volumes/web/_data");
    expect(run("docker inspect web").code).toBe(0);
    expect(run("docker inspect --type image web").err).toBe("Error: No such image: web");
    expect(run("docker inspect --type chair web").err).toBe('"chair" is not a valid value for --type');
  });

  it("context, builder and manifest", () => {
    expect(run("docker context ls").out).toMatch(/^NAME\s+DESCRIPTION\s+DOCKER ENDPOINT\s+ERROR\ndefault \*\s+Current DOCKER_HOST based configuration\s+unix:\/\/\/var\/run\/docker\.sock$/);
    expect(run("docker context show").out).toBe("default");
    expect(run("docker context use prod").err).toContain('context "prod": context not found');
    expect(run("docker context inspect -f '{{.Endpoints.docker.Host}}'").out).toBe("unix:///var/run/docker.sock");
    expect(run("docker buildx ls").out).toContain("default*");
    expect(run("docker manifest inspect alpine | grep architecture").out).toContain("arm64");
    expect(run("docker manifest inspect nope/nope").err).toContain("requested access to the resource is denied");
  });

  it("the options before the command", () => {
    expect(run("docker -D ps").out).toMatch(/^CONTAINER ID/);
    expect(run("docker -H tcp://10.0.0.1:2375 ps").err).toBe("Cannot connect to the Docker daemon at tcp://10.0.0.1:2375. Is the docker daemon running?");
    expect(run("docker --context prod ps").err).toContain("context not found");
    expect(run("docker -v").out).toMatch(/^Docker version 27/);
    expect(run("docker --nope")).toMatchObject({ err: "unknown flag: --nope\nSee 'docker --help'.", code: 125 });
  });

  it.each(["swarm init", "stack deploy", "service ls", "scout cves", "secret ls", "plugin ls"])("docker %s says it is not simulated", (command) => {
    expect(run(`docker ${command}`)).toMatchObject({ out: "", note: expect.stringContaining("does not simulate it: nothing was done"), code: 1 });
  });
});

describe("docker system", () => {
  it("df counts, and -v lists", () => {
    run("docker run -d --name web -v data:/usr/share/nginx/html nginx; docker run --name old alpine sh -c 'echo 12345 > /f'; docker pull redis; docker build -t app .");
    const rows = run("docker system df").out.split("\n").slice(1).map((l) => l.split(/\s{2,}/));
    expect(rows[0].slice(0, 3)).toEqual(["Images", "4", "2"]);
    expect(rows[1]).toEqual(["Containers", "2", "1", "6B", "6B (100%)"]);
    expect(rows[2].slice(0, 3)).toEqual(["Local Volumes", "1", "1"]);
    expect(Number(rows[3][1])).toBeGreaterThan(0);
    const all = run("docker system df -v").out;
    for (const title of ["Images space usage:", "Containers space usage:", "Local Volumes space usage:", "Build cache usage: "]) expect(all).toContain(title);
    expect(all).toMatch(/\ndata\s+1\s+\d+B/);
    expect(run("docker system df --format '{{.Type}} {{.TotalCount}}'").out).toContain("Images 4");
  });

  it("info and version have a format", () => {
    run("docker run -d --name web nginx; docker pause web");
    expect(run("docker info -f '{{.ServerVersion}} {{.ContainersPaused}} {{.NCPU}}'").out).toBe("27.3.1 1 4");
    expect(run("docker info").out).toContain(" Containers: 1\n  Running: 0\n  Paused: 1\n  Stopped: 0");
    expect(run("docker version --format '{{.Server.Version}} {{.Client.ApiVersion}}'").out).toBe("27.3.1 1.47");
    expect(run("docker version -f '{{.Nope}}'").err).toContain("Nope");
  });
});

describe("prune with filters", () => {
  it("until and label choose what goes", () => {
    run("docker run --name old alpine true; docker run --name keep --label keep=yes alpine true");
    vi.advanceTimersByTime(2 * 3_600_000);
    run("docker run --name new alpine true");
    expect(run("docker container prune -f --filter until=1h --filter 'label!=keep'").out).toMatch(/^Deleted Containers:\n[0-9a-f]{64}\n\nTotal reclaimed space: 0B$/);
    expect(run("docker ps -a --format '{{.Names}}'").out).toBe("new\nkeep");
    run("docker network create --label env=dev n1; docker network create n2");
    expect(run("docker network prune -f --filter label=env=dev").out.trim()).toBe("Deleted Networks:\nn1");
    expect(run("docker container prune -f --filter colour=red").err).toContain("invalid filter 'colour'");
    expect(run("docker container prune -f --filter until=soon").err).toContain('failed to parse value as time or duration: "soon"');
  });

  it("volume prune leaves the ones with a name, unless -a", () => {
    run("docker volume create named; docker run --name one -v /data alpine; docker rm one");
    expect(run("docker volume prune -f").out).toMatch(/^Deleted Volumes:\n[0-9a-f]{64}\n/);
    expect(run("docker volume ls -q").out).toBe("named");
    expect(run("docker volume prune -af").out).toContain("named");
  });

  it("system prune says what it will do, filters included", () => {
    const ask = (line: string) => d.s.execute(line).ask?.prompt;
    expect(ask("docker system prune --filter label=a")).toContain("Items to be pruned will be filtered with:\n- label=a\n");
    expect(ask("docker system prune -a --volumes")).toContain("  - all anonymous volumes not used by at least one container\n  - all images without at least one container associated to them\n  - all build cache\n");
    expect(run("docker system prune --volumes --filter until=1h").err).toBe('ERROR: The "until" filter is not supported with "--volumes"');
  });
});

describe("volumes and networks", () => {
  it("volumes keep labels and options", () => {
    run("docker volume create --label env=dev -o type=tmpfs cache; docker volume create data");
    expect(run("docker volume ls -q -f label=env").out).toBe("cache");
    expect(run("docker volume inspect -f '{{.Options.type}} {{json .Labels}}' cache").out).toBe('tmpfs {"env":"dev"}');
    expect(run("docker volume create -d nfs x").err).toContain('error looking up volume plugin nfs: plugin "nfs" not found');
    expect(run("docker volume create 'a b'").err).toContain("includes invalid characters for a local volume name");
    expect(run("docker volume create -o colour=red x").err).toContain('invalid option: "colour"');
    run("docker run -d --name one -v data:/d alpine sleep 9");
    expect(run("docker volume ls -q -f dangling=true").out).toBe("cache");
    expect(run("docker volume rm -f data").err).toMatch(/volume is in use - \[[0-9a-f]{64}\]/);
    expect(run("docker volume rm nope").err).toBe("Error response from daemon: get nope: no such volume");
  });

  it("a network has the subnet it was asked for", () => {
    run("docker network create --subnet 10.5.0.0/24 --gateway 10.5.0.254 --ip-range 10.5.0.64/26 lan; docker run -d --name one --network lan alpine sleep 9");
    expect(run("docker inspect -f '{{.NetworkSettings.Networks.lan.IPAddress}}/{{.NetworkSettings.Networks.lan.IPPrefixLen}} {{.NetworkSettings.Networks.lan.Gateway}}' one").out).toBe("10.5.0.64/24 10.5.0.254");
    expect(run("docker network inspect -f '{{(index .IPAM.Config 0).Subnet}}' lan").out).toBe("10.5.0.0/24");
    expect(run("docker network create --subnet 10.5.0.128/25 other").err).toContain("Pool overlaps with other one on this address space");
    expect(run("docker network create --subnet 10.7.0.1/24 other").err).toContain("invalid subnet 10.7.0.1/24: it should be 10.7.0.0/24");
    expect(run("docker network create --subnet 10.7 other").err).toContain("invalid CIDR block notation");
    expect(run("docker network create --gateway 10.7.0.1 other").err).toBe("no matching subnet for gateway 10.7.0.1");
    expect(run("docker network create -d overlay other").err).toContain("This node is not a swarm manager");
    expect(run("docker network ls -q -f type=custom | wc -l").out.trim()).toBe("1");
  });

  it("connect gives a running container its address and its other names", () => {
    run("docker network create --subnet 10.5.0.0/24 lan; docker run -d --name web nginx; docker network connect --ip 10.5.0.8 --alias www lan web");
    expect(run("docker run --rm --network lan alpine ping -c 1 www").out).toContain("(10.5.0.8)");
    expect(run("docker network connect lan web").err).toContain("endpoint with name web already exists in network lan");
    expect(run("docker network disconnect lan web && docker network disconnect lan web").err).toContain("is not connected to network lan");
  });
});

describe("lists", () => {
  it("ps -s, -l, -n and more filters", () => {
    for (const line of ["--name one alpine sh -c 'echo 1234 > /f'", "-d --name two -p 80:80 -v data:/d nginx", "--name three alpine sh -c 'exit 2'"]) {
      run(`docker run ${line}`);
      vi.advanceTimersByTime(1000);
    }
    const names = (args: string) => run(`docker ps ${args} --format '{{.Names}}'`).out;
    expect(names("-l")).toBe("three");
    expect(names("-n 2")).toBe("three\ntwo");
    expect(names("-a -f before=three -f since=one")).toBe("two");
    expect(names("-f volume=data")).toBe("two");
    expect(names("-f publish=80")).toBe("two");
    expect(names("-f exited=2")).toBe("three");
    expect(names("-a -f 'name=^/t'")).toBe("three\ntwo");
    expect(run("docker ps -as -f name=one").out).toMatch(/NAMES\s+SIZE\n.*one\s+5B \(virtual 7\.8MB\)$/);
    expect(run("docker ps -f status=lost").err).toContain("invalid filter 'status=lost'");
    expect(run("docker ps -n x").err).toContain('invalid argument "x" for "-n, --last" flag');
  });

  it("images by reference, label and age, with digests", () => {
    run("docker pull nginx:alpine; docker pull redis; docker tag redis store/cache:v1");
    d.write("Dockerfile", "FROM alpine", "LABEL team=web");
    run("docker build -t mine .");
    const names = (args: string) => run(`docker images ${args} --format '{{.Repository}}:{{.Tag}}'`).out.split("\n").sort();
    expect(names("-f label=team=web")).toEqual(["mine:latest"]);
    expect(names("-f 'reference=*:alpine'")).toEqual(["nginx:alpine"]);
    expect(names("-f since=redis")).toContain("mine:latest");
    expect(names("'store/*'")).toEqual(["store/cache:v1"]);
    expect(run("docker images --digests redis").out).toMatch(/DIGEST[\s\S]*sha256:[0-9a-f]{64}/);
    expect(run("docker images --digests mine").out).toContain("<none>");
    expect(run("docker images -f colour=red").err).toContain("invalid filter 'colour'");
    expect(run("docker images a b").err).toContain('"docker images" requires at most 1 argument.');
  });

  it("logs from a moment to another, with times", () => {
    vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));
    run("docker run -d --name clock alpine sh -c 'for i in 1 2 3 4; do echo $i; sleep 60; done'");
    vi.advanceTimersByTime(4 * 60_000);
    expect(run("docker logs --since 2026-01-01T10:01:00 --until 2026-01-01T10:02:30 clock").out).toBe("2\n3");
    expect(run("docker logs --since 90s clock").out).toBe("4");
    expect(run("docker logs -t -n 1 clock").out).toBe("2026-01-01T10:03:00.000000000Z 4");
    expect(run("docker logs --since never clock").err).toContain('failed to parse value as time or duration: "never"');
  });
});

describe("docker inspect -f", () => {
  it("json, join, range, index and len", () => {
    run("docker run -d --name web -p 8080:80 -e A=1 --label com.shop.env=dev nginx");
    const f = (format: string) => run(`docker inspect -f '${format}' web`).out;
    expect(f("{{json .Config.Labels}}")).toBe('{"com.shop.env":"dev"}');
    expect(f('{{index .Config.Labels "com.shop.env"}}')).toBe("dev");
    expect(f('{{join .Config.Cmd " "}}')).toBe("nginx -g daemon off;");
    expect(f('{{(index (index .NetworkSettings.Ports "80/tcp") 0).HostPort}}')).toBe("8080");
    expect(f("{{range $p, $conf := .NetworkSettings.Ports}}{{$p}} -> {{(index $conf 0).HostPort}}{{end}}")).toBe("80/tcp -> 8080");
    expect(f("{{len .Mounts}} {{.State.Running}} {{printf \"%.3s\" .Id}}")).toMatch(/^0 true [0-9a-f]{3}$/);
    expect(f("{{if eq .State.Status \"running\"}}up{{else}}down{{end}}")).toBe("up");
    expect(run("docker inspect -f '{{.State.Foo}}' web").err).toMatch(/template parsing error: template: :1:\d+: executing "" at <\.State\.Foo>: map has no entry for key "Foo"/);
    expect(run("docker inspect -f '{{.State' web").err).toContain("unclosed action");
    expect(run("docker inspect -s -f '{{.SizeRw}}' web").out).toBe("0");
  });
});

describe("Tab", () => {
  const options = (line: string) => d.s.complete(line).options;
  it("offers commands, options and the things the daemon has", () => {
    run("docker run -d --name web nginx; docker volume create data; docker network create lan");
    expect(options("docker cont")).toEqual(["container", "context"]);
    expect(options("docker container pa")).toEqual(["pause"]);
    expect(options("docker run --heal")).toContain("--health-cmd");
    expect(options("docker container run --no-h")).toEqual(["--no-healthcheck"]);
    expect(options("docker run --network l")).toEqual(["lan"]);
    expect(options("docker pause w")).toEqual(["web"]);
    expect(options("docker volume rm d")).toEqual(["data"]);
    expect(options("docker network connect lan w")).toEqual(["web"]);
    expect(options("docker run -d ng")).toEqual(["nginx:latest"]);
    expect(options("docker container rm -f w")).toEqual(["web"]);
    expect(options("docker image rm ng")).toEqual(["nginx:latest"]);
  });
});

it("older saves still open", () => {
  const old = { containers: [{ id: "a".repeat(64), name: "web", image: "nginx", status: "running", ports: ["80:80"], created: new Date().toISOString() }], images: [{ id: "sha256:1", repository: "nginx", tag: "latest", size: "187MB", created: "" }], volumes: [{ name: "v", driver: "local", createdAt: "" }], networks: [] };
  d = dockerShell(DockerEngine.deserialize(JSON.stringify(old)));
  expect(run("docker ps && docker inspect web && docker volume inspect v && docker system df -v").code).toBe(0);
});
