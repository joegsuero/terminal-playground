import { beforeEach, describe, expect, it } from "vitest";
import { DockerEngine } from "@/lib/DockerEngine";
import { DockerSession } from "@/lib/DockerSession";
import { isNote } from "@/lib/process";

let s: DockerSession;
const run = (line: string) => {
  const res = s.execute(line);
  const text = (keep: (l: (typeof res.lines)[number]) => boolean) => res.lines.filter((l) => keep(l) && !isNote(l)).map((l) => l.content).join("\n");
  return { out: text((l) => l.type === "output"), err: text((l) => l.type === "error" && !l.info), info: text((l) => !!l.info), code: res.code };
};
/** Write a Dockerfile, one instruction per argument. */
const dockerfile = (...lines: string[]) => s.vfs.writeFile(`${s.cwd}/Dockerfile`, lines.join("\n") + "\n");

beforeEach(() => {
  s = new DockerSession(new DockerEngine());
});

describe("docker build follows the Dockerfile", () => {
  it("builds the sample app, which answers what server.js says", () => {
    expect(run("docker build -t my-app .").code).toBe(0);
    run("docker run -d --name app my-app");
    expect(run("docker exec app wget -qO- localhost:3000").out).toBe("Hello from my-app!");
    run("sed -i 's/Hello from my-app/Changed/' server.js && docker build -t my-app . && docker rm -f app && docker run -d --name app my-app");
    expect(run("docker exec app wget -qO- localhost:3000").out).toBe("Changed!");
  });

  it("skips the steps that did not change, and only until the first that did", () => {
    run("docker build -t a .");
    expect(run("docker build -t a .").info.match(/CACHED/g)).toHaveLength(4);
    run("echo '// x' >> server.js");
    const again = run("docker build -t a .").info;
    expect(again).toContain("CACHED [4/5] RUN npm install");
    expect(again).toContain(" => [5/5] COPY . .");
    expect(run("docker build --no-cache -t a .").info).not.toContain("CACHED");
  });

  it("RUN leaves its files, and `cd` lasts one step", () => {
    dockerfile("FROM alpine", "WORKDIR /srv", "RUN mkdir data && echo hi > data/a", "RUN cd data", "RUN pwd > where", "ENV NAME=ana", 'RUN echo "$NAME" >> where', 'CMD ["cat", "where"]');
    run("docker build -t t .");
    expect(run("docker run --rm t").out).toBe("/srv\nana");
    expect(run("docker run --rm t cat data/a").out).toBe("hi");
  });

  it("USER, ENV, ENTRYPOINT and CMD say how it starts", () => {
    dockerfile("FROM debian", "RUN useradd -m bob", "USER bob", "WORKDIR /home/bob", "ENV COLOR=red SIZE='very big'", 'ENTRYPOINT ["echo", "hey"]', 'CMD ["you"]');
    run("docker build -t t .");
    expect(run("docker run --rm t").out).toBe("hey you");
    expect(run("docker run --rm t all of you").out).toBe("hey all of you");
    expect(run("docker run --rm --entrypoint whoami t").out).toBe("bob");
    expect(run("docker run --rm --entrypoint sh t -c 'echo $COLOR, $SIZE'").out).toBe("red, very big");
    // The shell form goes through a shell, so variables work.
    dockerfile("FROM alpine", "ENV WHO=ana", "CMD echo hi $WHO");
    run("docker build -t t2 .");
    expect(run("docker run --rm t2").out).toBe("hi ana");
  });

  it("copies files, folders and patterns the way Docker does", () => {
    run("mkdir -p src/deep && echo 1 > src/a.txt && echo 2 > src/deep/b.txt && echo no > secret.env && echo secret.env > .dockerignore");
    dockerfile("FROM alpine", "COPY src /one", "COPY src/*.txt package.json /two/", "COPY src/a.txt /three", "COPY . /all");
    expect(run("docker build -t t .").err).toBe("");
    expect(run("docker run --rm t sh -c 'ls /one /one/deep; ls /two; cat /three'").out).toBe("/one:\na.txt\ndeep\n\n/one/deep:\nb.txt\na.txt\npackage.json\n1");
    expect(run("docker run --rm t ls /all").out).not.toContain("secret");
  });

  it("builds in stages and keeps only the last one", () => {
    dockerfile("ARG TAG=16-alpine", "FROM node:$TAG AS build", "WORKDIR /src", "RUN mkdir dist && echo built > dist/index.html", "FROM nginx:alpine", "COPY --from=build /src/dist /usr/share/nginx/html");
    expect(run("docker build -t site .").info).toContain("[build 3/3] RUN mkdir dist");
    run("docker run -d --name site site");
    expect(run("docker exec site wget -qO- localhost").out).toBe("built");
    expect(run("docker exec site ls /src").err).toContain("No such file");
    expect(run("docker images site --format '{{.Size}}' || docker images site").out).not.toContain("118MB");
    expect(run("docker build --target build -t half . && docker run --rm half ls").out).toBe("dist");
  });

  it("takes build arguments, and an image of yours as the base", () => {
    dockerfile("FROM alpine", "ARG VERSION=1", "RUN echo v$VERSION > /version");
    run("docker build -t base --build-arg VERSION=2 .");
    dockerfile("FROM base", "RUN cat /version > /copy");
    run("docker build -t child .");
    expect(run("docker run --rm child cat /copy").out).toBe("v2");
  });

  it("is saved with the page, and travels in docker save", () => {
    dockerfile("FROM alpine", "RUN echo kept > /kept");
    run("docker build -t t . && docker save -o t.tar t && docker rmi t && docker load -i t.tar");
    s = new DockerSession(DockerEngine.deserialize(s.engine.serialize()));
    expect(run("docker run --rm t cat /kept").out).toBe("kept");
  });

  it("history lists the steps", () => {
    run("docker build -t t .");
    const { out } = run("docker history t");
    expect(out).toMatch(/CMD \["npm", "start"\]/);
    expect(out).toContain("RUN /bin/sh -c npm install");
  });
});

describe("docker build says what is wrong and where", () => {
  it.each([
    [["FROM alpine", "RUN echo one && nosuch"], "/bin/sh: nosuch: not found", 'process "/bin/sh -c echo one && nosuch" did not complete successfully: exit code: 127'],
    [["FROM alpine", "COPY nope /x"], "   2 | >>> COPY nope /x", '"/nope": not found'],
    [["FROM alpine", "RUM x"], "Dockerfile:2", "dockerfile parse error on line 2: unknown instruction: RUM"],
    [["FROM nosuch-image"], "Dockerfile:1", "pull access denied"],
    [["RUN x"], "Dockerfile:1", "no build stage in current context"],
  ])("%j", (lines, ...messages) => {
    dockerfile(...lines);
    const { err, code } = run("docker build -t t .");
    for (const m of messages) expect(err).toContain(m);
    expect(code).toBe(1);
    expect(run("docker images -q").out).toBe("");
  });

  it("and what it could not find", () => {
    expect(run("docker build nope").err).toContain('path "nope" not found');
    expect(run("docker build -f Other .").err).toContain("open Other: no such file or directory");
    expect(run("docker build -t Bad .").err).toContain("repository name must be lowercase");
  });
});
