import { beforeEach, describe, expect, it } from "vitest";
import { ShellSession } from "./ShellSession";
import { HOME, VirtualFileSystem } from "./vfs";

let sh: ShellSession;
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

describe("programs", () => {
  it("are files in /usr/bin and /usr/sbin", () => {
    expect(run("which ls sudo; type cd")).toBe("/usr/bin/ls\n/usr/bin/sudo\ncd is a shell builtin");
    expect(run("ls /bin/grep /usr/bin/[")).toBe("/bin/grep\n/usr/bin/[");
    expect(run("stat -c '%A %U' /usr/bin/sudo")).toBe("-rwsr-xr-x root");
    expect(run("/bin/echo hi; /usr/bin/test -d /etc; echo $?; /usr/sbin/ls")).toBe("hi\n0\nbash: /usr/sbin/ls: No such file or directory");
  });

  it("can be copied, removed and hidden by one of yours", () => {
    run("cp /bin/ls lister; mkdir dir; touch dir/x");
    expect(run("./lister dir")).toBe("x");
    expect(run("rm -f /usr/bin/tree")).toContain("Permission denied");
    run("sudo rm -f /usr/bin/tree");
    expect(run("tree; ls /usr/bin/tree")).toBe("tree: command not found\nls: cannot access '/usr/bin/tree': No such file or directory");
    run("mkdir bin; printf '#!/bin/bash\\necho mine\\n' > bin/df; chmod +x bin/df");
    expect(run("PATH=~/bin:$PATH; df")).toBe("mine");
    expect(run("PATH=/nowhere; ls; /bin/ls dir; echo still")).toBe("ls: command not found\nx\nstill");
  });

  it("stay removed on the next visit, and are not saved", () => {
    run("sudo rm /usr/bin/tree");
    const saved = sh.vfs.serialize();
    expect(saved).not.toContain("program grep");
    sh = new ShellSession(VirtualFileSystem.deserialize(saved));
    expect(run("which tree grep")).toBe("/usr/bin/grep");
  });
});

describe("/dev", () => {
  it("has devices, with their numbers", () => {
    expect(run("ls -l /dev/null")).toMatch(/^crw-rw-rw- 1 root root 1, 3 .* \/dev\/null$/);
    expect(run("file /dev/zero; [ -c /dev/tty ] && [ -b /dev/sda ] && [ ! -f /dev/null ] && echo ok")).toBe("/dev/zero: character special (1/5)\nok");
  });

  it("read and write as they should", () => {
    expect(run("cat /dev/null; echo gone > /dev/null; head -c 5 /dev/zero | wc -c")).toBe("5");
    expect(run("head -c 100 /dev/urandom | wc -c; tr -dc a-z < /dev/urandom | head -c 8 | wc -c")).toBe("100\n8");
    expect(run("echo hi > /dev/full; echo $?")).toBe("bash: echo: write error: No space left on device\n1");
    expect(run("cat welcome.txt > /dev/full; echo $?")).toBe("cat: write error: No space left on device\n1");
    expect(run("(echo a > /dev/tty) | wc -l")).toBe("a\n0");
    expect(run("echo b | tee /dev/stderr | wc -l")).toBe("b\n1");
    expect(run("echo no > /dev/new")).toBe("bash: /dev/new: Permission denied");
  });

  it("the terminal of another pane shows what is sent to it", () => {
    const other = new ShellSession(sh.vfs);
    const seen: string[] = [];
    other.onOutput = (lines) => seen.push(...lines.map((l) => l.content));
    run(`echo hello > /dev/${other.process.tty}`);
    expect(seen).toEqual(["hello"]);
  });
});

describe("/proc", () => {
  it("describes the computer", () => {
    expect(run("grep -c ^processor /proc/cpuinfo")).toBe("4");
    expect(run("head -1 /proc/meminfo; stat -c %s /proc/meminfo")).toBe("MemTotal:        8192000 kB\n0");
    expect(run("cut -d. -f1 /proc/uptime")).toMatch(/^\d+$/);
    expect(run("cat /proc/sys/kernel/hostname")).toBe("linux-playground");
    expect(run("echo 1 > /proc/uptime; sudo rm /proc/uptime")).toBe("bash: /proc/uptime: Permission denied\nrm: cannot remove '/proc/uptime': Operation not permitted");
  });

  it("describes the processes", () => {
    expect(run("grep -E '^(Name|PPid|Uid)' /proc/$$/status")).toBe("Name:\tbash\nPPid:\t812\nUid:\t1000\t1000\t1000\t1000");
    expect(run("tr '\\0' ' ' < /proc/1/cmdline")).toBe("/sbin/init ");
    expect(run("cat /proc/1/environ")).toBe("cat: /proc/1/environ: Permission denied");
    expect(run("FOO=bar; export FOO; tr '\\0' '\\n' < /proc/$$/environ | grep FOO")).toBe("FOO=bar");
    expect(run("cat /proc/self/comm; readlink /proc/$$/cwd")).toBe(`cat\n${HOME}`);
    expect(run("ls /proc/99999")).toBe("ls: cannot access '/proc/99999': No such file or directory");
  });
});

describe("saved data of earlier visitors", () => {
  it("gets the new places and keeps what it had", () => {
    const entry = (name: string, type: string, content?: string) => ({ name, type, content, permissions: type === "directory" ? "drwxr-xr-x" : "-rw-r--r--", owner: "root", group: "root", size: 1, modified: "2026-01-01T00:00:00.000Z" });
    const dirs = ["home", "etc", "var", "usr", "bin", "tmp"].map((n) => entry(n, "directory"));
    const old = JSON.stringify({ version: 2, data: { "/": dirs, "/home": [entry("user", "directory")], "/home/user": [entry("mine.txt", "file", "kept\n")], "/etc": [entry("passwd", "file", "root:x:0:0:root:/root:/bin/bash\nana:x:1001:1001::/home/ana:/bin/bash\nuser:x:1000:1000::/home/user:/bin/bash\n")], "/var": [], "/usr": [], "/bin": [], "/tmp": [] } });
    sh = new ShellSession(VirtualFileSystem.deserialize(old));
    expect(run("cat mine.txt; id -u ana")).toBe("kept\n1001");
    expect(run("ls -d /bin/ls /dev/null /proc/cpuinfo /etc/services /var/log/syslog")).toBe("/bin/ls\n/dev/null\n/etc/services\n/proc/cpuinfo\n/var/log/syslog");
  });

  it("zeros stay cheap to keep, and can be added to", () => {
    expect(run("head -c 3000 /dev/zero > z; echo x >> z; stat -c %s z; tail -c 2 z")).toBe("3002\nx");
    expect(run("head -c 5000 /dev/zero > y; cat y z | wc -c")).toBe("8002");
    expect(run("dd if=/dev/zero of=big bs=1M count=100 status=none; stat -c %s big")).toBe("104857600");
    expect(run("dd if=/dev/zero of=/dev/full bs=1 count=1")).toBe("dd: error writing '/dev/full': No space left on device");
  });

  it("/proc and the commands about the computer agree", () => {
    expect(run("free | awk '/Mem/ { print $2 }'")).toBe(run("awk '/MemTotal/ { print $2 }' /proc/meminfo"));
    expect(run("uname -r")).toBe(run("cat /proc/sys/kernel/osrelease"));
    expect(run("mount | grep -c ext4")).toBe(run("grep -c ext4 /proc/mounts"));
    expect(run("lscpu | sed -n 's/.*Model name: *//p'")).toBe(run("grep -m1 'model name' /proc/cpuinfo | cut -d: -f2 | xargs"));
  });
});
