import { beforeEach, describe, expect, it } from "vitest";
import { DockerEngine } from "@/lib/DockerEngine";
import { DockerSession } from "@/lib/DockerSession";

let s: DockerSession;
const run = (line: string) => s.execute(line).lines.filter((l) => l.type === "output").map((l) => l.content).join("\n");
beforeEach(() => {
  s = new DockerSession(new DockerEngine());
  run("docker pull -q alpine; docker run -d --name box -v data:/data alpine sleep 1000");
});

describe("links in containers", () => {
  it("are part of what a container changed, and of the image made from it", () => {
    run("docker exec box ln -s /etc/alpine-release version");
    expect(run("docker exec box cat version")).toBe("3.19.0");
    expect(run("docker diff box")).toContain("A /version");
    run("docker commit box mine");
    expect(run("docker run --rm mine readlink /version")).toBe("/etc/alpine-release");
    const again = DockerEngine.deserialize(s.engine.serialize());
    expect(new DockerSession(again).execute("docker run --rm mine cat /version").lines[0].content).toBe("3.19.0");
  });

  it("in a volume lead to the files of the container that reads them", () => {
    run("docker exec box sh -c 'echo hi > /data/a; ln -s a /data/near; ln -s /etc/alpine-release /data/far; ln /data/a /data/b'");
    expect(run("docker exec box cat /data/near /data/far")).toBe("hi\n3.19.0");
    expect(run("docker run --rm -v data:/d alpine sh -c 'echo more >> /d/b; cat /d/near; stat -c %h /d/a'")).toBe("hi\nmore\n2");
    expect(run("docker exec box sh -c 'ln /data/a /tmp/x 2>&1'")).toBe("ln: failed to create hard link '/tmp/x' => '/data/a': Invalid cross-device link");
  });

  it("docker cp copies the link, and -L what it leads to", () => {
    run("docker exec box ln -s /etc/alpine-release /version; docker cp box:/version a; docker cp -L box:/version b");
    expect(run("readlink a; cat b")).toBe("/etc/alpine-release\n3.19.0");
    run("ln -s b l; docker cp l box:/tmp/l");
    expect(run("docker exec box readlink /tmp/l")).toBe("b");
  });

  it("COPY keeps the ones inside a directory and follows the ones it names", () => {
    run("mkdir site; echo hi > site/index.html; ln -s index.html site/home; ln -s site/index.html top; printf 'FROM alpine\\nCOPY site /site/\\nCOPY top /top\\n' > Dockerfile; docker build -q -t t .");
    expect(run("docker run --rm t sh -c 'readlink /site/home; cat /site/home; [ -L /top ] || cat /top'")).toBe("index.html\nhi\nhi");
  });

  it("survive docker export, docker import and ADD of an archive", () => {
    run("docker exec box ln -s /etc/alpine-release /version; docker export box > box.tar; docker import box.tar flat");
    expect(run("docker run --rm flat readlink /version")).toBe("/etc/alpine-release");
    run("mkdir site; echo hi > site/a; ln -s a site/b; tar -czf site.tgz site; printf 'FROM alpine\\nADD site.tgz /\\n' > Dockerfile; docker build -q -t t .");
    expect(run("docker run --rm t sh -c 'readlink /site/b; cat /site/b'")).toBe("a\nhi");
  });

  it("a folder shared through a link is the real one", () => {
    run("mkdir real; echo hi > real/f; ln -s real shared");
    expect(run('docker run --rm -v "$PWD/shared:/x" alpine cat /x/f')).toBe("hi");
  });
});
