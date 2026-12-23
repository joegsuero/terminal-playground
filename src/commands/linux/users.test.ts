import { beforeEach, describe, expect, it } from "vitest";
import { ShellSession } from "@/lib/ShellSession";
import { HOME, VirtualFileSystem } from "@/lib/vfs";

let sh: ShellSession;
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");
const mode = (path: string) => run(`stat -c '%A %U %G' ${path}`);

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

describe("permissions", () => {
  it("system files can be read but not changed", () => {
    expect(run("cat /etc/hostname")).toBe("linux-playground");
    expect(run("echo x >> /etc/hostname")).toBe("bash: /etc/hostname: Permission denied");
    expect(run("touch /etc/new")).toBe("touch: cannot touch '/etc/new': Permission denied");
    expect(run("rm -f /etc/hostname")).toBe("rm: cannot remove '/etc/hostname': Permission denied");
    expect(run("mv /etc/hostname /tmp")).toBe("mv: cannot move '/etc/hostname' to '/tmp/hostname': Permission denied");
    expect(run("mkdir /data")).toBe("mkdir: cannot create directory ‘/data’: Permission denied");
    expect(run("cp notes.md /etc")).toBe("cp: cannot create regular file '/etc/notes.md': Permission denied");
  });

  it("private files stay private", () => {
    expect(run("cat /etc/shadow; echo $?")).toBe("cat: /etc/shadow: Permission denied\n1");
    expect(run("ls /root; echo $?")).toBe("ls: cannot open directory '/root': Permission denied\n2");
    expect(run("cd /root")).toBe("bash: cd: /root: Permission denied");
    expect(run("find /root")).toBe("/root\nfind: ‘/root’: Permission denied");
    expect(run("grep root /etc/sudoers")).toBe("grep: /etc/sudoers: Permission denied");
  });

  it("your own bits count too", () => {
    run("echo secret > f; chmod 200 f");
    expect(run("cat f")).toBe("cat: f: Permission denied");
    run("chmod 400 f");
    expect(run("cat f; echo more >> f")).toBe("secret\nbash: f: Permission denied");
    run("mkdir d; touch d/x; chmod 600 d");
    expect(run("cat d/x")).toBe("cat: d/x: Permission denied");
    expect(run("ls d")).toBe("x");
    run("chmod 500 d");
    expect(run("rm -f d/x")).toBe("rm: cannot remove 'd/x': Permission denied");
  });

  it("only the owner changes the mode", () => {
    expect(run("chmod 777 /etc/passwd")).toBe("chmod: changing permissions of '/etc/passwd': Operation not permitted");
    expect(run("chown root notes.md")).toBe("chown: changing ownership of 'notes.md': Operation not permitted");
    expect(run("chgrp sudo notes.md")).toBe("");
    expect(mode("notes.md")).toBe("-rw-r--r-- user sudo");
  });

  it("umask decides the mode of what is created", () => {
    run("umask 077; touch private; mkdir hidden");
    expect(mode("private")).toBe("-rw------- user user");
    expect(mode("hidden")).toBe("drwx------ user user");
    expect(run("umask; umask -S")).toBe("0077\nu=rwx,g=,o=");
  });

  it("rm asks before removing a file you cannot write", () => {
    run("touch f; chmod 444 f");
    const first = sh.execute("rm f");
    expect(first.ask?.prompt).toBe("rm: remove write-protected regular empty file 'f'? ");
    first.stream!.tick("n");
    expect(sh.pathExists("f")).toBe(true);
    sh.execute("rm f").stream!.tick("y");
    expect(sh.pathExists("f")).toBe(false);
  });
});

describe("sudo and su", () => {
  it("sudo runs one command as root", () => {
    expect(run("whoami; sudo whoami; whoami")).toBe("user\nroot\nuser");
    expect(run("sudo cat /etc/shadow | head -1")).toContain("root:");
    run("sudo touch /etc/made");
    expect(mode("/etc/made")).toBe("-rw-r--r-- root root");
  });

  it("does not cover the redirection, which your shell opens", () => {
    expect(run("sudo echo x > /etc/made")).toBe("bash: /etc/made: Permission denied");
    expect(run("echo x | sudo tee /etc/made")).toBe("x");
  });

  it("only finds programs", () => {
    expect(run("sudo cd /root")).toBe("sudo: cd: command not found");
  });

  it("sudo -i opens a root shell that exit leaves", () => {
    run("sudo -i");
    expect(run("whoami; pwd")).toBe("root\n/root");
    expect(sh.prompt()).toContain("root@linux-playground");
    expect(sh.prompt()).toMatch(/# $/);
    expect(sh.execute("exit").exit).toBeUndefined();
    expect(run("whoami; pwd")).toBe(`user\n${HOME}`);
    expect(sh.execute("exit").exit).toBe(true);
  });

  it("what comes after sudo su on its line waits until the root shell is left", () => {
    expect(run("sudo su; echo back as $(whoami)")).toBe("");
    expect(run("whoami; cd /; export A=1")).toBe("root");
    expect(run("exit")).toBe("back as user");
    expect(run("pwd; echo [$A]")).toBe(`${HOME}\n[]`);
    expect(run("sudo su && echo yes")).toBe("");
    run("false");
    expect(run("exit")).toBe("");
    expect(run("echo whoami | sudo su")).toBe("root");
  });

  it("bash opens a shell in this one, which reads ~/.bashrc", () => {
    run("echo 'alias hey=\"echo hey\"' >> ~/.bashrc; x=1; export Y=2");
    expect(run("echo before; bash")).toBe("before");
    expect(run("hey; echo [$x] $Y; cd /tmp")).toBe("hey\n[] 2");
    expect(sh.execute("exit 3").exit).toBeUndefined();
    expect(run("echo $? $x; pwd")).toBe(`3 1\n${HOME}`);
    expect(sh.execute("exit").exit).toBe(true);
  });

  it("chown gives a file away", () => {
    run("sudo chown root:sudo notes.md");
    expect(mode("notes.md")).toBe("-rw-r--r-- root sudo");
    expect(run("echo x >> notes.md")).toBe("bash: notes.md: Permission denied");
    expect(run("sudo chown ghost notes.md")).toBe("chown: invalid user: ‘ghost’");
  });

  it("new users get their own files and groups", () => {
    expect(run("useradd -m ana")).toContain("Permission denied");
    run("sudo groupadd dev; sudo useradd -m -G dev ana");
    expect(run("id ana")).toMatch(/^uid=(\d+)\(ana\) gid=\1\(ana\) groups=\1\(ana\),\d+\(dev\)$/);
    run("sudo usermod -aG dev user");
    // The session keeps the groups it logged in with, as on a real system.
    expect(run("groups user")).toBe("user : user adm sudo dev");
    run("sudo su - ana");
    expect(run("whoami; pwd; touch mine; stat -c %U mine")).toBe("ana\n/home/ana\nana");
    expect(run("sudo ls")).toBe("ana is not in the sudoers file.");
    run("exit");
    expect(run("sudo userdel -r ana; ls /home")).toBe("userdel: ana mail spool (/var/mail/ana) not found\nuser");
  });

  it("the sticky bit protects files in /tmp", () => {
    run("sudo touch /tmp/theirs");
    expect(run("rm -f /tmp/theirs")).toBe("rm: cannot remove '/tmp/theirs': Operation not permitted");
  });

  it("survives saving and loading", () => {
    run("sudo chown root notes.md");
    const again = new ShellSession(VirtualFileSystem.deserialize(sh.vfs.serialize()));
    expect(again.getFile("notes.md")?.owner).toBe("root");
  });
});
