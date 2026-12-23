import { beforeEach, describe, expect, it } from "vitest";
import { ShellSession } from "@/lib/ShellSession";
import { VirtualFileSystem } from "@/lib/vfs";
import { banner } from "./figletFont";

let sh: ShellSession;
/** Run a line. Its output goes to a pipe, so nothing in it waits. */
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");
const install = (names: string) => run(`sudo apt-get install -y ${names} | tail -1`);

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

describe("apt", () => {
  it("brings a program that was not here, for this visit and the next", () => {
    expect(run("cowsay hi; echo $?")).toBe("Command 'cowsay' not found, but can be installed with:\nsudo apt install cowsay\n127");
    const out = run("sudo apt-get install -y cowsay | cat");
    expect(out).toContain("The following NEW packages will be installed:\n  cowsay\n0 upgraded, 1 newly installed, 0 to remove and 0 not upgraded.\nNeed to get 29.5 kB of archives.\nAfter this operation, 95.2 kB of additional disk space will be used.\nGet:1 http://archive.ubuntu.com/ubuntu noble/universe amd64 cowsay all 3.03+dfsg2-8 [29.5 kB]");
    expect(out).toContain("Setting up cowsay (3.03+dfsg2-8) ...");
    expect(run("which cowsay; cowsay hi | head -2")).toBe("/usr/games/cowsay\n ____ \n< hi >");
    sh = new ShellSession(VirtualFileSystem.deserialize(sh.vfs.serialize()));
    expect(run("which cowsay; grep Commandline /var/log/apt/history.log")).toBe("/usr/games/cowsay\nCommandline: apt-get install -y cowsay");
  });

  it("needs root", () => {
    expect(run("apt-get install tree; echo $?")).toBe("E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)\nE: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend), are you root?\n100");
    expect(run("apt-get update; echo $?")).toContain("E: Unable to lock directory /var/lib/apt/lists/");
  });

  it("removes, and what needs it too", () => {
    expect(run("sudo apt-get remove -y tree | grep Removing; tree; ls /usr/bin/tree")).toBe("Removing tree (2.1.1-2ubuntu3) ...\nCommand 'tree' not found, but can be installed with:\nsudo apt install tree\nls: cannot access '/usr/bin/tree': No such file or directory");
    install("cowsay");
    expect(run("sudo apt-get remove -s perl | grep -A1 REMOVED")).toBe("The following packages will be REMOVED:\n  cowsay git perl rename");
    expect(run("(sudo apt-get remove -y coreutils; echo $?) 2>&1 | cat")).toContain("E: Removing essential system-critical packages is not permitted. This might break the system.\n100");
    expect(run("sudo apt-get remove -y sl | cat")).toContain("Package 'sl' is not installed, so not removed");
  });

  it("asks before it does more than it was told", () => {
    const first = sh.execute("sudo apt remove tree");
    let step = first.stream!.tick();
    for (let i = 0; !step.ask && i < 20; i++) step = first.stream!.tick();
    expect(step.ask?.prompt).toBe("Do you want to continue? [Y/n] ");
    step = first.stream!.tick("n");
    expect(step.lines.map((l) => l.content)).toEqual(["Abort."]);
    expect(run("which tree")).toBe("/usr/bin/tree");
  });

  it("autoremove takes away what nobody needs", () => {
    install("build-essential");
    expect(run("sudo apt-get remove -y build-essential | grep -A2 longer")).toBe("The following packages were automatically installed and are no longer required:\n  g++ gcc make\nUse 'sudo apt autoremove' to remove them.");
    expect(run("sudo apt-get autoremove -y | grep -c Removing; dpkg -l gcc")).toBe("3\ndpkg-query: no packages found matching gcc");
  });

  it("update finds newer versions and upgrade brings them", () => {
    expect(run("sudo apt-get upgrade -y | tail -1")).toBe("0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.");
    run("sudo apt-get update | cat");
    expect(run("apt list --upgradable 2>/dev/null | grep curl")).toBe("curl/noble-updates 8.5.0-2ubuntu10.7 amd64 [upgradable from: 8.5.0-2ubuntu10.6]");
    expect(run("sudo apt-get upgrade -y | grep 'upgraded,'; dpkg -s curl | grep Version")).toBe("4 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\nVersion: 8.5.0-2ubuntu10.7");
  });

  it("purging nginx takes its files and its service, and installing it brings them back", () => {
    run("sudo apt-get remove -y nginx | cat");
    expect(run("curl -s localhost; echo $?; ls -d /etc/nginx; dpkg -l nginx | tail -1 | cut -c1-9")).toBe("7\n/etc/nginx\nrc  nginx");
    run("sudo apt-get purge -y nginx | cat");
    expect(run("ls /etc/nginx; systemctl is-enabled nginx")).toBe("ls: cannot access '/etc/nginx': No such file or directory\nnot-found");
    run("sudo apt-get install -y nginx | cat");
    expect(run("systemctl is-active nginx; systemctl is-enabled nginx; curl -s localhost | grep -c Welcome")).toBe("active\nenabled\n2");
  });

  it("shows, searches and says what it does not know", () => {
    expect(run("apt-cache policy cowsay")).toBe("cowsay:\n  Installed: (none)\n  Candidate: 3.03+dfsg2-8\n  Version table:\n     3.03+dfsg2-8 500\n        500 http://archive.ubuntu.com/ubuntu noble/universe amd64 Packages");
    expect(run("apt-cache search talking")).toBe("cowsay - configurable talking cow");
    expect(run("apt-get show tree | head -2")).toContain("Package: tree\nVersion: 2.1.1-2ubuntu3");
    expect(run("sudo apt-get install -y nope 2>&1 | cat")).toContain("E: Unable to locate package nope");
    expect(run("apt-get foo; echo $?")).toBe("E: Invalid operation foo\n100");
  });
});

describe("dpkg", () => {
  it("knows where files come from", () => {
    expect(run("dpkg -S /usr/bin/ls; dpkg -S /etc/nope; echo $?")).toBe("coreutils: /usr/bin/ls\ndpkg-query: no path found matching pattern /etc/nope\n1");
    expect(run("dpkg -L tree | head -4; dpkg -L nope")).toBe("/.\n/usr\n/usr/bin\n/usr/bin/tree\ndpkg-query: package 'nope' is not installed\nUse dpkg --contents (= dpkg-deb --contents) to list archive files contents.");
    expect(run("dpkg -s nope; dpkg -i x.deb")).toBe("dpkg-query: package 'nope' is not installed and no information is available\nUse dpkg --info (= dpkg-deb --info) to examine archive files.\ndpkg: error: requested operation requires superuser privilege");
    expect(run("dpkg -l tree | tail -2")).toBe("+++-==============-==============-============-==================================================\nii  tree           2.1.1-2ubuntu3 amd64        displays an indented directory tree, in color".replace("==================================================", "=".repeat(45)));
  });
});

describe("the programs it brings", () => {
  it("figlet joins letters as the real one", () => {
    expect(banner("Hello World", 80).split("\n").slice(0, 5)).toEqual([
      " _   _      _ _        __        __         _     _ ",
      "| | | | ___| | | ___   \\ \\      / /__  _ __| | __| |",
      "| |_| |/ _ \\ | |/ _ \\   \\ \\ /\\ / / _ \\| '__| |/ _` |",
      "|  _  |  __/ | | (_) |   \\ V  V / (_) | |  | | (_| |",
      "|_| |_|\\___|_|_|\\___/     \\_/\\_/ \\___/|_|  |_|\\__,_|",
    ]);
  });

  it("cowsay breaks long texts, changes its face and reads a pipe", () => {
    install("cowsay fortune-mod sl");
    expect(run("cowsay a b c | tail -5")).toBe("        \\   ^__^\n         \\  (oo)\\_______\n            (__)\\       )\\/\\\n                ||----w |\n                ||     ||");
    expect(run("echo one two | cowsay -d")).toContain("(xx)\\_______\n            (__)\\       )\\/\\\n             U  ||----w |");
    expect(run("cowsay a longer text that has to be broken in lines | head -3")).toBe(` ${"_".repeat(40)} \n/ a longer text that has to be broken in \\\n\\ lines${" ".repeat(33)} /`);
    expect(run("fortune | wc -l")).toMatch(/^\d$/);
    expect(sh.execute("sl").stream).toBeDefined();
  });
});
