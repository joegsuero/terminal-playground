import { beforeEach, describe, expect, it } from "vitest";
import { ShellSession } from "@/lib/ShellSession";
import { HOME, VirtualFileSystem } from "@/lib/vfs";
import { lineToAnsi } from "@/lib/ansi";

// What ln, readlink and the rest print is compared with the real tools in
// lib/__fixtures__/bash-cases.json. Here is what a script does not show.
let sh: ShellSession;
beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");
const coloured = (cmd: string) => sh.execute(cmd).lines.map(lineToAnsi).join("\n");

describe("links", () => {
  it("are in colour, and in red when they lead nowhere", () => {
    run("ln -s notes.md good; ln -s nope bad");
    expect(coloured("ls good")).toContain("\x1b[1m\x1b[96mgood");
    expect(coloured("ls bad")).toContain("\x1b[1m\x1b[31mbad");
    expect(coloured("ls -l bad")).toContain("\x1b[31mnope");
    expect(run("ls -l good")).toMatch(/^lrwxrwxrwx 1 user user 8 .* good -> notes\.md$/);
  });

  it("survive a visit, and so do files with two names", () => {
    run("ln -s notes.md soft; ln notes.md hard");
    sh = new ShellSession(VirtualFileSystem.deserialize(sh.vfs.serialize()));
    run("echo '- links' >> hard");
    expect(run("tail -1 soft")).toBe("- links");
    expect(run("stat -c %h notes.md")).toBe("2");
  });

  it("do not give away what you may not read", () => {
    run("ln -s /root/secret s; ln -s /etc/shadow h");
    expect(run("cat s")).toBe("cat: s: Permission denied");
    expect(run("cat h")).toBe("cat: h: Permission denied");
    expect(run("ln -s x /etc/x")).toBe("ln: failed to create symbolic link '/etc/x': Permission denied");
  });

  it("chown -h changes the link and chown what it leads to", () => {
    run("ln -s notes.md l; sudo chown -h root l");
    expect(run("stat -c %U l notes.md")).toBe("root\nuser");
    run("sudo chown root l");
    expect(run("stat -c %U notes.md")).toBe("root");
  });

  it("cd goes by the name, and the prompt with it", () => {
    run("ln -s /var/log logs; cd logs");
    expect(sh.cwd).toBe(`${HOME}/logs`);
    expect(run("pwd -P")).toBe("/var/log");
    expect(run("cd ..; pwd")).toBe(HOME);
    expect(run("cd -P logs; pwd")).toBe("/var/log");
  });

  it("to a directory end in / when Tab completes them", () => {
    run("mkdir real; ln -s real lnk");
    expect(sh.complete("cd ln").options).toEqual(["lnk/"]);
  });

  it("make du count a file once", () => {
    run("mkdir d; echo hi > d/a; ln d/a d/b");
    expect(run("du d")).toBe("8\td");
  });

  it("go as links with rsync -a, and are left out without -l", () => {
    run("mkdir d; echo hi > d/a; ln -s a d/l");
    expect(run("rsync -r d/ e")).toContain('skipping non-regular file "l"');
    expect(run("rsync -av d/ f")).toContain("l -> a");
    expect(run("readlink f/l")).toBe("a");
    run("rsync -aL d/ g");
    expect(run("stat -c %F g/l")).toBe("regular file");
  });

  it("are not what gzip, bzip2 and xz pack", () => {
    run("echo hi > a; ln -s a l");
    expect(run("gzip l")).toBe("gzip: l: Too many levels of symbolic links");
    expect(run("bzip2 l")).toBe("bzip2: Input file l is not a normal file.");
    expect(run("xz l")).toBe("xz: l: Is a symbolic link, skipping");
    expect(run("gzip -c l | gunzip")).toBe("hi");
    expect(run("xz -k l; ls l.xz")).toBe("l.xz");
  });

  it("are set aside, linked to and told of by cp", () => {
    run("mkdir d; echo hi > d/a; ln -s a d/l");
    expect(run("cp -av d e")).toBe("'d' -> 'e'\n'd/a' -> 'e/a'\n'd/l' -> 'e/l'");
    run("cp -s d/a x");
    expect(run("cp -bl d/a x; ls -F x x~")).toBe("x\nx~@");
  });

  it("find tells them in every way", () => {
    run("mkdir d; ln -s nope d/l; echo hi > d/a; ln d/a d/b");
    expect(run("find d -type l -printf '%f %y %Y %l\\n'")).toBe("l l N nope");
    expect(run("find d -type f -printf '%f %n\\n' | sort")).toBe("a 2\nb 2");
    expect(run("find d -name l -ls")).toMatch(/ {2}0 lrwxrwxrwx +1 user .* d\/l -> nope$/);
  });
});
