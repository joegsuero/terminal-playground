import { beforeEach, describe, expect, it } from "vitest";
import { DockerEngine } from "./DockerEngine";
import { DockerSession } from "./DockerSession";
import { ShellSession } from "./ShellSession";
import { VirtualFileSystem } from "./vfs";

let sh: ShellSession;
const run = (line: string) => sh.execute(line);
const tab = (before: string) => sh.complete(before).options;

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
  run("mkdir -p work/deep 'my docs'; touch work/a.txt work/b.txt .hidden 'my file'");
});

describe("Tab offers", () => {
  it("commands first, also after a separator, sudo or a variable", () => {
    expect(tab("whoa")).toEqual(["whoami"]);
    expect(tab("ls | whoa")).toEqual(["whoami"]);
    expect(tab("sudo whoa")).toEqual(["whoami"]);
    expect(tab("X=1 whoa")).toEqual(["whoami"]);
    expect(tab("echo $(whoa")).toEqual(["whoami"]);
  });

  it("functions and aliases too", () => {
    run("alias zed=ls");
    run("zebra() { echo; }");
    expect(tab("ze")).toEqual(["zebra", "zed"]);
  });

  it("only directories to cd and rmdir", () => {
    run("touch works");
    expect(tab("cd wor")).toEqual(["work/"]);
    expect(tab("cat wor")).toEqual(["work/", "works"]);
  });

  it("names with spaces escaped, or as they are inside quotes", () => {
    expect(tab("cat my")).toEqual(["my\\ docs/", "my\\ file"]);
    expect(sh.complete('cat "my f')).toEqual({ word: "my f", options: ["my file"], suffix: '" ' });
    expect(tab("cat my\\ f")).toEqual(["my\\ file"]);
  });

  it("hidden files when the word starts with a dot", () => {
    expect(tab("cat .hid")).toEqual([".hidden"]);
    expect(tab("cat ")).not.toContain(".hidden");
  });

  it("files after a redirection, whatever the command", () => {
    expect(tab("whoami > work/")).toEqual(["work/a.txt", "work/b.txt", "work/deep/"]);
    expect(tab("kill < work/a")).toEqual(["work/a.txt"]);
  });

  it("options from the manual", () => {
    expect(tab("tail -")).toEqual(expect.arrayContaining(["-n", "-f", "--help"]));
  });

  it("variables, with and without braces", () => {
    expect(tab("echo $HOM")).toEqual(["$HOME"]);
    expect(sh.complete("echo ${HOM")).toMatchObject({ options: ["${HOME"], suffix: "}" });
  });

  it("users, groups and jobs where a command takes them", () => {
    expect(tab("sudo chown roo")).toEqual(["root"]);
    expect(tab("sudo chown root:roo")).toEqual(["root:root"]);
  });

  it("docker subcommands, options, images and containers", () => {
    const docker = new DockerSession(new DockerEngine());
    docker.execute("docker pull nginx");
    docker.execute("docker create --name web nginx");
    const at = (before: string) => docker.complete(before).options;
    expect(at("docker bui")).toContain("build");
    expect(at("docker run --na")).toEqual(["--name"]);
    expect(at("docker run ngi")).toEqual(["nginx:latest"]);
    expect(at("docker logs w")).toEqual(["web"]);
    expect(at("docker logs web | gre")).toEqual(["grep"]);
  });
});
