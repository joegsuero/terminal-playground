import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerOf, dockerShell } from "./testShell";

let d: ReturnType<typeof dockerShell>;
const run = (line: string) => d.run(line);
const dockerfile = (...lines: string[]) => d.write("Dockerfile", ...lines);
/** Build it, and what a command prints in the image. */
const built = (command: string, options = "") => {
  const b = run(`docker build -t t ${options} .`);
  return b.err || run(`docker run --rm t ${command}`).out;
};

beforeEach(() => {
  vi.useFakeTimers();
  d = dockerShell();
});
afterEach(() => vi.useRealTimers());

describe("arguments and variables", () => {
  it("ARG before FROM is for FROM, and a stage has to ask for it again", () => {
    dockerfile("ARG BASE=alpine", "ARG V=1", "FROM $BASE", "RUN echo \"[$V]\" > /a", "ARG V", "RUN echo \"[$V]\" > /b", "ARG W=${V}2", "ENV X=${W:-no} Y=${Z:-other} Q='$V'", "CMD [\"sh\", \"-c\", \"cat /a /b; echo $X $Y $Q\"]");
    expect(built("")).toBe("[]\n[1]\n12 other $V");
    expect(built("", "--build-arg V=9 --build-arg BASE=debian")).toBe("[]\n[9]\n92 other $V");
    expect(run("docker run --rm t cat /etc/os-release").out).toContain("Debian");
  });

  it("ENV wins over ARG, and an ARG does not stay in the image", () => {
    dockerfile("FROM alpine", "ENV A=env", "ARG A=arg", "ARG B=arg", "RUN echo $A $B > /x");
    expect(built("cat /x")).toBe("env arg");
    expect(run("docker run --rm t env").out).not.toContain("B=");
  });

  it("the platform is there for who asks", () => {
    dockerfile("FROM --platform=$BUILDPLATFORM alpine", "ARG TARGETARCH", "RUN echo $TARGETARCH > /arch");
    expect(built("cat /arch")).toBe("amd64");
    expect(run("docker build --platform linux/arm64 -t arm . && docker inspect -f '{{.Architecture}}' arm").out).toContain("arm64");
    expect(run("docker build --platform linux/amd64,linux/arm64 .").err).toContain("Multi-platform build is not supported for the docker driver.");
  });

  it("the ones nobody used, and the ones that are not defined, are warnings", () => {
    dockerfile("FROM alpine", "RUN true", "WORKDIR /$NOPE");
    const { out } = run("docker build --build-arg FOO=1 .");
    expect(out).toContain(" 2 warnings found (use docker --debug to expand):\n - UndefinedVar: Usage of undefined variable '$NOPE' (line 3)\n - One or more build-args [FOO] were not consumed");
  });
});

describe("RUN", () => {
  it("--mount=type=cache stays between builds and out of the image", () => {
    dockerfile("FROM alpine", "ARG N", "RUN --mount=type=cache,target=/cache echo $N >> /cache/log && cp /cache/log /log");
    expect(built("cat /log", "--build-arg N=1")).toBe("1");
    expect(built("cat /log", "--build-arg N=2")).toBe("1\n2");
    expect(run("docker run --rm t ls /cache").err).toContain("No such file");
  });

  it("--mount=type=secret is there for one step", () => {
    d.write("token.txt", "s3cret");
    dockerfile("FROM alpine", "RUN --mount=type=secret,id=token cat /run/secrets/token | wc -c > /size", "RUN ls /run/secrets > /after 2>&1 || true");
    expect(built("cat /size /after", "--secret id=token,src=token.txt")).toMatch(/^7\nls: .*No such file/);
    expect(JSON.stringify(d.s.engine.contents)).not.toContain("s3cret");
    dockerfile("FROM alpine", "RUN --mount=type=secret,id=token,required=true true");
    expect(built("true")).toContain("ERROR: failed to solve: secret token: not found");
    dockerfile("FROM alpine", "RUN --mount=type=secret,id=PASS,env=PASS echo ${PASS} > /x");
    run("export PASS=abc");
    expect(built("cat /x", "--secret id=PASS")).toBe("abc");
    expect(built("true", "--secret id=a,src=nope.txt")).toContain("nope.txt: no such file or directory");
  });

  it("--mount=type=bind reads the folder or another stage without copying it", () => {
    dockerfile("FROM alpine AS tools", "RUN echo tool > /tool", "FROM alpine", "RUN --mount=type=bind,target=/src --mount=from=tools,source=/tool,target=/t sh -c 'ls /src | grep server; cat /t' > /found", "RUN --mount=type=bind,target=/src touch /src/x || echo refused >> /found");
    expect(built("cat /found")).toBe("server.js\ntool\nrefused");
    dockerfile("FROM alpine", "RUN --mount=type=foo,target=/x true");
    expect(built("true")).toContain('unsupported mount type "foo"');
  });

  it("here-documents, for scripts and for files", () => {
    dockerfile("FROM alpine", "ENV NAME=ana", "RUN <<EOF", "set -e", "echo one > /one", "cd /tmp", "pwd >> /one", "EOF", "COPY <<EOF /etc/app.conf", "name=$NAME", "EOF", "COPY <<'EOF' /raw", "name=$NAME", "EOF", "COPY <<a.txt <<b.txt /two/", "A", "a.txt", "B", "b.txt");
    expect(built("cat /one /etc/app.conf /raw /two/a.txt /two/b.txt")).toBe("one\n/tmp\nname=ana\nname=$NAME\nA\nB");
    dockerfile("FROM alpine", "RUN <<EOF", "echo never ends");
    expect(built("true")).toContain("dockerfile parse error on line 2: unterminated heredoc");
  });

  it("SHELL changes who reads it", () => {
    dockerfile("FROM debian", 'SHELL ["/bin/bash", "-c"]', "RUN [[ a == a ]] && echo yes > /x", "CMD echo $0 $(cat /x)");
    expect(built("")).toContain("yes");
    expect(d.inspect(".Config.Cmd", "t")).toBe('["/bin/bash","-c","echo $0 $(cat /x)"]');
    dockerfile("FROM alpine", "SHELL /bin/bash");
    expect(built("true")).toContain("SHELL requires the arguments to be in JSON form");
    dockerfile("FROM scratch", "RUN echo hi");
    expect(built("true")).toContain('exec: "/bin/sh": stat /bin/sh: no such file or directory');
  });

  it("takes its time, drawing how it goes, and Ctrl+C stops it", () => {
    dockerfile("FROM alpine", "RUN echo working && sleep 3 && echo end > /x");
    const first = d.s.execute("docker build -t t .");
    expect(answerOf(first).info).toMatch(/RUN echo working[\s\S]*=> => # working/);
    let last: ReturnType<NonNullable<typeof first.stream>["tick"]> | undefined;
    for (let i = 0; i < 4 && !last?.done; i++) {
      vi.advanceTimersByTime(1000);
      last = first.stream!.tick();
    }
    expect(last!.done).toBe(true);
    expect(answerOf({ lines: last!.lines, code: 0 }).info).toMatch(/\[\+\] Building 3\.0s \(6\/6\) FINISHED/);
    expect(run("docker run --rm t cat /x").out).toBe("end");
    const second = d.s.execute("docker build --no-cache .");
    expect(answerOf({ lines: second.stream!.interrupt(), code: 0 }).err).toContain("Canceled: context canceled");
  });
});

describe("COPY and ADD", () => {
  it("--chown, --chmod and --from an image", () => {
    d.write("run.sh", "echo hi");
    dockerfile("FROM alpine", "RUN adduser -D bob", "COPY --chown=bob:bob --chmod=755 run.sh /app/", "COPY --from=nginx:alpine /etc/nginx/nginx.conf /n.conf");
    expect(built("ls -l /app/run.sh")).toMatch(/^-rwxr-xr-x\s+1 bob\s+bob/);
    expect(run("docker run --rm t head -1 /n.conf").out).toContain("user  nginx;");
    for (const [line, message] of [
      ["COPY --chown=ann run.sh /", "can't find uid for user ann: no such user: ann"],
      ["COPY --chmod=u+x run.sh /", "invalid chmod parameter: 'u+x'. it should be octal string and between 0 and 07777"],
      ["COPY --from=nope /a /", "pull access denied"],
      ["COPY --chwon=1 a b", "unknown flag: --chwon"],
      ["COPY run.sh", "COPY requires at least two arguments, but only one was provided"],
    ]) {
      dockerfile("FROM alpine", line);
      expect(built("true")).toContain(message);
    }
  });

  it(".dockerignore leaves things out, and ! brings them back", () => {
    run("mkdir -p docs/img src && echo 1 > docs/a.md && echo 2 > docs/README.md && echo 3 > docs/img/x && echo 4 > src/a.test.js && echo 5 > src/a.js && rm -f *.*");
    d.write(".dockerignore", "docs", "!docs/README.md", "**/*.test.js", "# comment");
    dockerfile("FROM alpine", "COPY . /all");
    expect(built("find /all -type f").split("\n").sort()).toEqual(expect.arrayContaining(["/all/docs/README.md", "/all/src/a.js"]));
    expect(run("docker run --rm t find /all").out).not.toMatch(/a\.md|test|img/);
    dockerfile("FROM alpine", "COPY docs/a.md /");
    const { err } = run("docker build .");
    expect(err).toContain('"/docs/a.md": not found');
    expect(err).toContain('CopyIgnoredFile: Attempting to Copy file "docs/a.md" that is excluded by .dockerignore (line 2)');
  });

  it("ADD opens archives and downloads addresses", () => {
    run("mkdir pack && echo in > pack/f && tar czf pack.tgz pack");
    dockerfile("FROM alpine", "ADD pack.tgz /opt/", "ADD https://example.com/ /page.html", "COPY pack.tgz /opt/");
    expect(built("ls /opt /page.html")).toMatch(/pack\npack\.tgz/);
    expect(run("docker run --rm t cat /opt/pack/f").out).toBe("in");
  });
});

describe("what an image says about its containers", () => {
  it("HEALTHCHECK runs in each container, unless it is turned off", () => {
    dockerfile("FROM nginx:alpine", "HEALTHCHECK --interval=2s --timeout=3s --retries=1 CMD wget -qO- localhost || exit 1");
    run("docker build -t t . && docker run -d --name web t && docker run -d --name off --no-healthcheck t && docker run -d --name slow --health-interval 1m t");
    vi.advanceTimersByTime(2100);
    expect(run("docker ps --format '{{.Names}} {{.Status}}'").out).toBe("slow Up 2 seconds (health: starting)\noff Up 2 seconds\nweb Up 2 seconds (healthy)");
    expect(d.inspect(".Config.Healthcheck", "t")).toBe('{"Test":["CMD-SHELL","wget -qO- localhost || exit 1"],"Interval":2000000000,"Timeout":3000000000,"Retries":1}');
    expect(run("docker history --no-trunc --format '{{.CreatedBy}}' t").out).toContain('HEALTHCHECK &{["CMD-SHELL" "wget -qO- localhost || exit 1"] "2s" "3s" "0s" "0s" \'\\x01\'}');
  });

  it("LABEL, EXPOSE, VOLUME, STOPSIGNAL, MAINTAINER and ONBUILD", () => {
    dockerfile("FROM alpine", "MAINTAINER ana", 'LABEL a=1 b="two words"', "EXPOSE 80 53/udp", "VOLUME /data", "STOPSIGNAL SIGINT", "ONBUILD RUN echo triggered > /t");
    run("docker build -t base --label c=3 .");
    expect(run("docker inspect -f '{{json .Config.Labels}} {{.Author}} {{.Config.StopSignal}} {{json .Config.ExposedPorts}}' base").out).toBe('{"a":"1","b":"two words","c":"3"} ana SIGINT {"80/tcp":{},"53/udp":{}}');
    expect(run("docker run --rm base ls /t").err).toContain("No such file");
    dockerfile("FROM base");
    expect(built("cat /t")).toBe("triggered");
  });

  it.each([
    ["HEALTHCHECK FOO x", 'Unknown type "FOO" in HEALTHCHECK (try CMD)'],
    ["HEALTHCHECK --interval=5 CMD x", 'time: missing unit in duration "5"'],
    ["ENV A", "ENV must have two arguments"],
    ["LABEL a=1 b", `can't find = in "b"`],
    ["EXPOSE http", "invalid containerPort: http"],
    ["STOPSIGNAL NOPE", "Invalid signal: NOPE"],
    ["ONBUILD ONBUILD RUN x", "Chaining ONBUILD via `ONBUILD ONBUILD` isn't allowed"],
  ])("%s", (line, message) => {
    dockerfile("FROM alpine", line);
    const { err, code } = run("docker build .");
    expect(err).toContain(`dockerfile parse error on line 2: `);
    expect(err).toContain(message);
    expect(code).toBe(1);
  });
});

describe("what it prints", () => {
  it("--progress=plain, also when nobody is watching", () => {
    dockerfile("FROM alpine", "RUN echo one; echo two");
    const { info } = run("docker build --progress=plain -t t .");
    expect(info).toMatch(/#1 \[internal\] load build definition from Dockerfile\n#1 transferring dockerfile: \d+B done\n#1 DONE 0\.0s\n/);
    expect(info).toContain("#5 [2/2] RUN echo one; echo two\n#5 0.000 one\n#5 0.000 two\n#5 DONE 0.0s\n");
    expect(info).toContain("#6 naming to docker.io/library/t:latest done");
    expect(run("docker build -t t . 2>&1 | grep -c CACHED").out).toBe("1");
    expect(run("docker build -q .").out).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(run("docker build --progress=loud .").err).toContain("invalid progress mode loud");
  });

  it("warnings, and --check looks for them without building", () => {
    dockerfile("from alpine as Base", "MAINTAINER ana", "ENV API_TOKEN x", "WORKDIR app", "CMD echo 1", "CMD echo hi");
    const rules = [...run("docker build .").out.matchAll(/^ - (\w+):/gm)].map((m) => m[1]);
    expect(rules.sort()).toEqual(["ConsistentInstructionCasing", "JSONArgsRecommended", "JSONArgsRecommended", "LegacyKeyValueFormat", "MaintainerDeprecated", "MultipleInstructionsDisallowed", "SecretsUsedInArgOrEnv", "StageNameCasing", "WorkdirRelativePath"]);
    dockerfile("FROM alpine as base");
    const check = run("docker build --check .");
    expect(check.out).toContain("WARNING: FromAsCasing - https://docs.docker.com/go/dockerfile/rule/from-as-casing/\n'as' and 'FROM' keywords' casing do not match\nDockerfile:1\n");
    expect(check.out).toContain("Check complete, 1 warning has been found!");
    expect(check.code).toBe(1);
    dockerfile("FROM alpine AS base");
    expect(run("docker build --check .")).toMatchObject({ out: "Check complete, no warnings found.", code: 0 });
  });

  it("history: sizes, times and whole commands", () => {
    dockerfile("FROM alpine", "ARG V=2", "RUN echo 12345 > /f", "ENTRYPOINT [\"cat\"]", "CMD [\"/f\"]");
    run("docker build -t t .");
    const rows = run("docker history --format '{{.CreatedBy}}|{{.Size}}' --no-trunc t").out.split("\n");
    expect(rows.slice(0, 4)).toEqual(['CMD ["/f"]|0B', 'ENTRYPOINT ["cat"]|0B', "RUN |1 V=2 /bin/sh -c echo 12345 > /f # buildkit|6B", "ARG V=2|0B"]);
    expect(run("docker history t").out.split("\n")[0]).toMatch(/^IMAGE\s+CREATED\s+CREATED BY\s+SIZE\s+COMMENT$/);
    expect(run("docker history -q t").out.split("\n").slice(0, 2)).toEqual([run("docker images -q t").out, "<missing>"]);
    expect(run("docker history --human=false --format '{{.Size}}' t").out).toContain("7800000");
    expect(run("docker history nope").err).toBe("Error response from daemon: No such image: nope:latest");
  });
});

describe("where it goes", () => {
  it("--output leaves files, and --push sends it", () => {
    dockerfile("FROM alpine AS build", "RUN mkdir /o && echo made > /o/app", "FROM scratch", "COPY --from=build /o /");
    expect(run("docker build -o out . && cat out/app").out).toContain("made");
    expect(run("docker images -q").out).toBe("");
    expect(run("docker build -o type=tar,dest=out.tar . && tar tf out.tar").out).toContain("app");
    expect(run("docker build -t ana/app --push .").err).toContain("denied: requested access to the resource is denied");
    run("docker login -u ana -p x");
    expect(run("docker build -t ana/app --push .").err).toBe("");
    expect(run("docker rmi ana/app; docker pull ana/app").out).toContain("Downloaded newer image");
  });

  it("the Dockerfile from the keyboard, --iidfile, --target and --no-cache-filter", () => {
    expect(run("printf 'FROM alpine\\nCMD echo piped\\n' | docker build -t p - && docker run --rm p").out).toContain("piped");
    dockerfile("FROM alpine AS one", "RUN echo 1", "FROM one AS two", "RUN echo 2");
    run("docker build --iidfile id.txt -t t .");
    expect(run("cat id.txt").out).toBe(run("docker inspect -f '{{.Id}}' t").out);
    const again = run("docker build --no-cache-filter two .").info;
    expect(again).toContain("CACHED [one 2/2] RUN echo 1");
    expect(again).toContain(" => [two 2/2] RUN echo 2");
    expect(run("docker build --target nope .").err).toBe('ERROR: failed to solve: target stage "nope" could not be found');
    expect(run("docker build https://github.com/a/b.git").note).toContain("not simulate");
  });

  it("the cache can be seen and thrown away", () => {
    run("docker build -t t .");
    expect(run("docker buildx du").out).toMatch(/^ID\s+RECLAIMABLE\s+SIZE\s+LAST ACCESSED\n[0-9a-f]{25}\s+true/);
    expect(run("docker builder prune -af").out).toMatch(/Total:\t\d/);
    expect(run("docker build -t t .").info).not.toContain("CACHED");
  });
});
