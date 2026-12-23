import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dockerShell } from "./testShell";

let d: ReturnType<typeof dockerShell>;
const run = (line: string) => d.run(line);

beforeEach(() => {
  vi.useFakeTimers();
  d = dockerShell();
  run("docker pull alpine; docker pull nginx");
});
afterEach(() => vi.useRealTimers());

describe("docker run: the process", () => {
  it.each([
    ["-w /srv alpine pwd", "/srv"],
    ["-u 1000:1000 alpine id", "uid=1000(1000) gid=1000(1000) groups=1000(1000)"],
    ["--hostname box alpine hostname", "box"],
    ["--entrypoint echo nginx hi", "hi"],
    ["--entrypoint '' alpine echo hi", "hi"],
    ["-e A=1 -e USER alpine sh -c 'echo $A $USER'", "1 user"],
  ])("%s", (args, out) => {
    expect(run(`docker run --rm ${args}`)).toMatchObject({ out, err: "", code: 0 });
  });

  it("--env-file, with comments and variables of the shell", () => {
    d.write("app.env", "# comment", "COLOR=red", "NOTHING_SET", "SIZE=very big");
    expect(run("docker run --rm --env-file app.env -e COLOR=blue alpine sh -c 'echo $COLOR $SIZE'").out).toBe("blue very big");
    d.write("bad.env", "MY VAR=1");
    expect(run("docker run --rm --env-file bad.env alpine").err).toContain("poorly formatted environment: variable 'MY VAR' contains whitespaces");
    expect(run("docker run --rm --env-file no.env alpine").err).toContain("open no.env: no such file or directory");
  });

  it("--add-host, --dns and --init", () => {
    expect(run("docker run --rm --add-host db:10.0.0.9 --add-host up:host-gateway alpine cat /etc/hosts").out).toMatch(/10\.0\.0\.9\tdb\n172\.17\.0\.1\tup/);
    expect(run("docker run --rm --dns 1.1.1.1 --dns-search corp alpine cat /etc/resolv.conf").out).toBe("nameserver 1.1.1.1\nsearch corp");
    run("docker run -d --name one --init alpine sleep 100");
    expect(run("docker top one").out).toContain("/sbin/docker-init -- sleep 100");
    // An init passes the signal on: nobody waits ten seconds.
    expect(run("docker stop one")).toMatchObject({ out: "one", note: "" });
    expect(d.inspect(".State.ExitCode", "one")).toBe("143");
  });

  it("--stop-timeout and --stop-signal", () => {
    run("docker run -d --name one --stop-timeout 3 --stop-signal SIGQUIT alpine sleep 100");
    expect(run("docker stop one").note).toContain("waits 3 seconds");
    expect(d.inspect(".Config.StopSignal", "one")).toBe('"SIGQUIT"');
    expect(run("docker run --stop-signal NOPE alpine").err).toContain("invalid signal: NOPE");
  });

  it("--cidfile", () => {
    const id = run("docker run -d --cidfile id.txt alpine").out;
    expect(run("cat id.txt").out).toBe(id);
    expect(run("docker run --cidfile id.txt alpine").err).toContain("container ID file found, make sure the other container isn't running or delete id.txt");
  });
});

describe("the programs of an image", () => {
  it("are files, and every one of them runs", () => {
    for (const image of ["alpine", "debian", "node:20-alpine"]) {
      run(`docker pull -q ${image}`);
      const script = 'IFS=:; n=0; for d in $PATH; do for f in $d/*; do n=$((n+1)); [ -e $f ] && ${f##*/} --help < /dev/null 2>&1 | grep -E ": (not found|Permission denied)|cannot execute"; done; done; [ $n -gt 140 ] && echo done';
      expect(run(`docker run --rm ${image} sh -c '${script}'`).out).toBe("done");
    }
    expect(run("docker run --rm alpine readlink /bin/ls /usr/bin/wc").out).toBe("/bin/busybox\n/bin/busybox");
    expect(run("docker run --rm alpine busybox echo hi; docker run --rm alpine busybox gcc")).toMatchObject({ out: "hi", err: "gcc: applet not found", code: 127 });
  });

  it.each([
    ["ubuntu:20.04", "Ubuntu 20.04.6 LTS bullseye/sid"],
    ["ubuntu:noble", "Ubuntu 24.04.1 LTS trixie/sid"],
    ["debian:11", "Debian GNU/Linux 11 (bullseye) 11.8"],
    ["node:18-bullseye-slim", "Debian GNU/Linux 11 (bullseye) 11.8"],
    ["alpine:3.18", "Alpine Linux v3.18 3.18.6"],
    ["node:18-alpine3.17", "Alpine Linux v3.17 3.17.7"],
    ["alpine", "Alpine Linux v3.19 3.19.0"],
    ["centos", "CentOS Linux 8"],
  ])("%s is the system its tag says", (image, system) => {
    expect(run(`docker run --rm ${image} sh -c '. /etc/os-release; echo $PRETTY_NAME $(cat /etc/debian_version /etc/alpine-release 2>/dev/null)'`).out).toBe(system);
  });

  it.each([
    ["golang:1.22", "go version", "go version go1.22.0 linux/amd64"],
    ["rust", "cargo --version", "cargo 1.75.0"],
    ["ruby:3.2-slim", "ruby -v", "ruby 3.2.2 [x86_64-linux]"],
    ["php:8.2-cli", "php -v | head -1", "PHP 8.2.14 (cli) (built: Jan 11 2024 10:26:30) (NTS)"],
    ["openjdk:17", "java -version 2>&1 | head -1", 'openjdk version "17.0.2" 2023-10-17'],
  ])("%s says its version", (image, command, answer) => {
    expect(run(`docker run --rm ${image} sh -c '${command}'`)).toMatchObject({ out: answer, code: 0 });
  });

  it("a language that is not simulated fails, and says so", () => {
    expect(run("docker run --rm golang go run main.go")).toMatchObject({ out: "", err: expect.stringContaining("go: Go is not simulated here"), code: 1 });
    expect(run("docker run --rm alpine vi --version").err).toContain("vi: unrecognized option: version");
  });

  it("Alpine has BusyBox's ps and adduser", () => {
    run("docker run -d --name one alpine sleep 100");
    expect(run("docker exec one ps").out).toBe("PID   USER     TIME  COMMAND\n    1 root      0:00 sleep 100\n    7 root      0:00 ps");
    expect(run("docker exec one sh -c 'addgroup -S web && adduser -S -D -H -u 1500 -G web app && id app'").out).toMatch(/^uid=1500\(app\).*web/);
    const debian = run("docker run --rm debian sh -c 'adduser --disabled-password --gecos \"\" bob && ls -d /home/bob && adduser bob'");
    expect(debian.out).toMatch(/^info: Adding user `bob' \.\.\.\n[^]*\n\/home\/bob$/);
    expect(debian.err).toBe("fatal: The user `bob' already exists.");
  });
});

describe("docker run: files", () => {
  it("--mount and -v do the same", () => {
    run("mkdir site && echo hi > site/a && docker volume create data");
    run("docker run -d --name one --mount type=bind,source=/home/user/app/site,target=/site,readonly --mount src=data,dst=/data alpine sleep 100");
    expect(run("docker exec one cat /site/a").out).toBe("hi");
    expect(run("docker exec one touch /site/b").err).toContain("Read-only file system");
    run("docker exec one touch /data/kept");
    expect(run("docker run --rm -v data:/x alpine ls /x").out).toBe("kept");
    expect(JSON.parse(d.inspect(".Mounts", "one")).map((m: { Type: string; RW: boolean }) => [m.Type, m.RW])).toEqual([["bind", false], ["volume", true]]);
    expect(run("docker run --rm --volumes-from one:ro alpine touch /data/x").err).toContain("Read-only file system");
  });

  it("--read-only leaves only the mounts to write in, and --tmpfs starts empty each time", () => {
    run("docker run -d --name one --read-only --tmpfs /tmp alpine sleep 100");
    expect(run("docker exec one touch /etc/x").err).toBe("touch: cannot touch '/etc/x': Read-only file system");
    expect(run("docker exec one sh -c 'echo 1 > /tmp/x && cat /tmp/x'").out).toBe("1");
    run("docker restart one");
    expect(run("docker exec one ls /tmp").out).toBe("");
  });

  it.each([
    ["--mount foo", `invalid argument "foo" for "--mount" flag: invalid field 'foo' must be a key=value pair`, 125],
    ["--mount type=bind,src=/nope,dst=/x", 'invalid mount config for type "bind": bind source path does not exist: /nope', 125],
    ["--mount type=bind,dst=/x", "field Source must not be empty", 125],
    ["--mount type=volume,src=a", "target is required", 125],
    ["-v data:x", "mount path must be absolute", 125],
    ["-v 'bad name:/x'", 'includes invalid characters for a local volume name, only "[a-zA-Z0-9][a-zA-Z0-9_.-]" are allowed', 125],
    ["-v aa:/x -v bb:/x", "Duplicate mount point: /x", 125],
    ["--tmpfs x", "mount path must be absolute", 125],
  ])("%s", (args, message, code) => {
    const r = run(`docker run ${args} alpine true`);
    expect(r.err).toContain(message);
    expect(r.code).toBe(code);
  });
});

describe("docker run: ports and networks", () => {
  it("publishes ranges, addresses, udp and free ports", () => {
    run("docker run -d --name one -p 3000-3001:80-81 -p 127.0.0.1:5353:53/udp nginx");
    expect(run("docker port one").out).toBe("80/tcp -> 0.0.0.0:3000\n81/tcp -> 0.0.0.0:3001\n53/udp -> 127.0.0.1:5353");
    expect(run("docker port one 80").out).toBe("0.0.0.0:3000");
    expect(run("docker port one 99").err).toBe("Error: No public port '99/tcp' published for one");
    expect(run("docker run -d --name two -P --expose 9000 nginx").code).toBe(0);
    expect(run("docker port two").out).toMatch(/^80\/tcp -> 0\.0\.0\.0:32\d{3}\n9000\/tcp -> 0\.0\.0\.0:32\d{3}$/);
    // What is declared shows too, without a port of the host.
    run("docker run -d --name three nginx");
    expect(run("docker ps -f name=three --format '{{.Ports}}'").out).toBe("80/tcp");
  });

  it("the same port on another address or protocol is another port", () => {
    run("docker run -d -p 127.0.0.1:8080:80 nginx");
    expect(run("docker run -d -p 127.0.0.2:8080:80 nginx").err).toBe("");
    expect(run("docker run -d -p 8080:80/udp nginx").err).toBe("");
    expect(run("docker run -d -p 8080:80 nginx").err).toContain("Bind for 0.0.0.0:8080 failed: port is already allocated");
  });

  it("--network-alias and --ip need a network of your own", () => {
    run("docker network create --subnet 10.5.0.0/24 lan");
    run("docker run -d --name web --network lan --network-alias www --ip 10.5.0.9 nginx");
    expect(run("docker run --rm --network lan alpine wget -qO- www").out).toContain("Welcome to nginx!");
    expect(run("docker run --rm --network lan alpine ping -c 1 www").out).toContain("(10.5.0.9)");
    expect(run("docker run --network lan --ip 10.6.0.1 alpine").err).toContain("no configured subnet contains IP address 10.6.0.1");
    expect(run("docker run --network-alias x alpine").err).toContain("network-scoped alias is supported only for containers in user defined networks");
    expect(run("docker run --network nope alpine").err).toContain("network nope not found");
    expect(run("docker run -d --network lan --ip 10.5.0.9 alpine sleep 9").err).toContain("Address already in use");
  });

  it.each([["99999:80", "invalid hostPort: 99999"], ["80:abc", "invalid containerPort: abc"], ["8080:80/xyz", "invalid proto: xyz"], ["1-2:1-3", "invalid ranges specified for container and host Ports"]])("-p %s", (port, message) => {
    expect(run(`docker run -p ${port} nginx`).err).toContain(message);
  });
});

describe("docker run: limits", () => {
  it("over its memory it is killed: 137 and OOMKilled", () => {
    run("docker pull polinux/stress");
    expect(run("docker run --name small -m 100m polinux/stress stress --vm 1 --vm-bytes 250M").code).toBe(137);
    expect(run("docker inspect -f '{{.State.OOMKilled}} {{.State.ExitCode}} {{.HostConfig.Memory}} {{.HostConfig.MemorySwap}}' small").out).toBe("true 137 104857600 209715200");
    run("docker run -d --name fits -m 100m --cpus 0.5 polinux/stress stress --cpu 1 --vm 1 --vm-bytes 50M");
    expect(run("docker stats --no-stream --format '{{.CPUPerc}} {{.MemUsage}}' fits").out).toMatch(/^50\.00% 5\d(\.\d+)?MiB \/ 100MiB$/);
    expect(run("docker run --rm -m 50m node:20 node -e 'Buffer.alloc(200 * 1024 * 1024); console.log(1)'")).toMatchObject({ code: 137, out: "" });
    // A database does not fit either: a common surprise.
    run("docker run -d --name db -m 128m -e MYSQL_ROOT_PASSWORD=x mysql");
    expect(d.inspect(".State.OOMKilled", "db")).toBe("true");
  });

  it.each([
    ["-m 5m", "Minimum memory limit allowed is 6MB"],
    ["-m lots", `invalid argument "lots" for "-m, --memory" flag: invalid size: 'lots'`],
    ["-m 100m --memory-swap 50m", "Minimum memoryswap limit should be larger than memory limit"],
    ["--cpus 64", "range of CPUs is from 0.01 to 4.00, as there are only 4 CPUs available"],
    ["--cpuset-cpus 9", "Requested CPUs are not available"],
    ["--cap-add FLY", 'unknown capability: "CAP_FLY"'],
    ["--gpus all", 'could not select device driver "" with capabilities: [[gpu]]'],
    ["--device /dev/nope", "error gathering device information while adding custom device"],
    ["--restart sometimes", "invalid restart policy 'sometimes'"],
    ["--pull never nope", "No such image: nope:latest"],
    ["--log-driver none --log-opt a=b", "unknown log opt 'a' for none log driver"],
    ["-d -a stdout", "conflicting options: cannot specify both --attach and --detach"],
    ["--foo", "unknown flag: --foo\nSee 'docker run --help'."],
    ["--name x", "Invalid container name (x), only [a-zA-Z0-9][a-zA-Z0-9_.-] are allowed"],
  ])("%s", (args, message) => {
    const r = run(`docker run ${args} alpine true`);
    expect(r.err).toContain(message);
    expect(r.code).toBe(125);
  });

  it("keeps what it does not enforce, and says so", () => {
    expect(run("docker run --name safe --cap-drop ALL --cap-add NET_ADMIN --security-opt no-new-privileges alpine").note).toContain("does not enforce them");
    expect(d.inspect(".HostConfig.CapAdd", "safe")).toBe('["CAP_NET_ADMIN"]');
    expect(run("docker run --blkio-weight 300 alpine")).toMatchObject({ note: expect.stringContaining("--blkio-weight"), code: 125 });
  });

  it("log options cut the log", () => {
    run("docker run --name talk --log-opt max-size=10 alpine sh -c 'echo 12345; echo 67890; echo last'");
    expect(run("docker logs talk").out).toBe("67890\nlast".slice(6));
    run("docker run --name mute --log-driver none alpine echo hi");
    expect(run("docker logs mute").err).toContain("configured logging driver does not support reading");
  });
});

describe("--platform and --pull", () => {
  it("another architecture runs, with a warning the next time", () => {
    expect(run("docker run --rm --platform linux/arm64 alpine true").info).toContain("Downloaded newer image");
    expect(run("docker run --rm alpine true").info).toContain("The requested image's platform (linux/arm64/v8) does not match the detected host platform (linux/amd64/v3)");
    expect(run("docker run --rm --platform windows/amd64 alpine").err).toContain("no matching manifest for windows/amd64");
    expect(run("docker run --rm --pull always alpine true").info).toContain("Pulling from library/alpine");
  });
});

describe("health checks", () => {
  it("go from starting to healthy or unhealthy, and ps says it", () => {
    run("docker run -d --name good --health-cmd 'wget -qO- localhost' --health-interval 5s nginx:alpine");
    run("docker run -d --name bad --health-cmd 'exit 1' --health-interval 5s --health-retries 2 nginx");
    const status = (name: string) => run(`docker ps -f name=${name} --format '{{.Status}}'`).out;
    expect(status("good")).toMatch(/\(health: starting\)$/);
    vi.advanceTimersByTime(5100);
    expect(status("good")).toBe("Up 5 seconds (healthy)");
    expect(status("bad")).toContain("(health: starting)");
    vi.advanceTimersByTime(5000);
    expect(status("bad")).toBe("Up 10 seconds (unhealthy)");
    expect(run("docker ps -q -f health=unhealthy").out).toBe(run("docker ps -q -f name=bad").out);
    expect(d.inspect(".State.Health.FailingStreak", "bad")).toBe("2");
    expect(run("docker inspect -f '{{(index .State.Health.Log 0).ExitCode}}' bad").out).toBe("1");
    expect(run("docker events --since 1h --until 0s -f event=health_status").out).toContain("health_status: unhealthy");
    run("docker stop good");
    expect(status("good")).toBe("");
  });

  it("failing while it starts does not count, and one that takes too long fails", () => {
    run("docker run -d --name slow --health-cmd 'exit 1' --health-interval 1s --health-start-interval 1s --health-start-period 1m --health-retries 1 nginx");
    run("docker run -d --name stuck --health-cmd 'sleep 100' --health-interval 1s --health-timeout 2s --health-retries 1 nginx");
    vi.advanceTimersByTime(10_000);
    expect(d.inspect(".State.Health.Status", "slow")).toBe('"starting"');
    expect(d.inspect(".State.Health.Status", "stuck")).toBe('"unhealthy"');
    expect(run("docker inspect -f '{{(index .State.Health.Log 0).Output}}' stuck").out).toBe("Health check exceeded timeout (2s)");
  });

  it("--no-healthcheck, and times that are not times", () => {
    expect(run("docker run --no-healthcheck --health-cmd x alpine").err).toContain("--no-healthcheck conflicts with --health-* options");
    expect(run("docker run --health-interval 5 alpine").err).toContain('time: missing unit in duration "5"');
  });
});

describe("the page closes and opens again", () => {
  it("keeps the options of a container", () => {
    run("docker run -d --name one -m 100m --read-only --health-cmd true --label a=b -p 127.0.0.1:80:80 nginx");
    d = dockerShell((d.s.engine.constructor as typeof import("@/lib/DockerEngine").DockerEngine).deserialize(d.s.engine.serialize()));
    expect(run("docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.ReadonlyRootfs}} {{.Config.Labels.a}}' one").out).toBe("104857600 true b");
    expect(run("docker port one").out).toBe("80/tcp -> 127.0.0.1:80");
    expect(run("docker exec one touch /x").err).toContain("Read-only");
    vi.advanceTimersByTime(31_000);
    expect(run("docker ps").out).toContain("(healthy)");
  });
});
