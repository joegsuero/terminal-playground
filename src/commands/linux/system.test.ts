import { beforeEach, describe, expect, it } from "vitest";
import { ShellSession } from "@/lib/ShellSession";
import { HOME, VirtualFileSystem } from "@/lib/vfs";

let sh: ShellSession;
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

describe("the computer", () => {
  it("the disks agree in df, lsblk and mount", () => {
    expect(run("df -h / | tail -1")).toBe("/dev/sda1        20G  8.5G   11G  45% /");
    expect(run("df . | tail -1 | awk '{print $1, $6}'; lsblk -no NAME,MOUNTPOINT | tail -1; mount -t ext4 | tail -1")).toBe("/dev/sda2 /home\n└─sda2 /home\n/dev/sda2 on /home type ext4 (rw,relatime)");
    expect(run("df -t none; umount /home; mount /dev/sdb1 /mnt; echo $?")).toBe(
      "df: no file systems processed\numount: /home: must be superuser to unmount.\nmount: /mnt: must be superuser to use mount.\n       dmesg(1) may have more information after failed mount system call.\n32"
    );
  });

  it("hostnamectl changes the name, for root", () => {
    expect(run("hostnamectl set-hostname web1")).toBe("Could not set static hostname: Interactive authentication required.");
    run("sudo hostnamectl set-hostname web1");
    expect(run("hostname; uname -n; hostnamectl | head -1")).toBe("web1\nweb1\n  Static hostname: web1");
  });

  it("dmesg is for root", () => {
    expect(run("dmesg")).toBe("dmesg: read kernel buffer failed: Operation not permitted");
    expect(run("sudo dmesg | head -1")).toMatch(/^\[ {4}0\.000000\] Linux version 5\.15/);
  });

  it("lsb_release reads /etc/os-release", () => {
    run("printf 'NAME=\"Ubuntu\"\\nVERSION_ID=\"24.04\"\\nPRETTY_NAME=\"Ubuntu 24.04 LTS\"\\nVERSION_CODENAME=noble\\n' | sudo tee /etc/os-release");
    expect(run("lsb_release -a 2>/dev/null; lsb_release -ds 2>/dev/null")).toBe("Distributor ID:\tUbuntu\nDescription:\tUbuntu 24.04 LTS\nRelease:\t24.04\nCodename:\tnoble\nUbuntu 24.04 LTS");
  });
});

describe("cal", () => {
  it("prints a month, three or a year", () => {
    expect(run("cal 2 2028 | cat")).toBe("   February 2028    \nSu Mo Tu We Th Fr Sa\n       1  2  3  4  5\n 6  7  8  9 10 11 12\n13 14 15 16 17 18 19\n20 21 22 23 24 25 26\n27 28 29            ");
    expect(run("cal -m february 2028 | sed -n 2,3p")).toBe("Mo Tu We Th Fr Sa Su\n    1  2  3  4  5  6");
    expect(run("cal 2028 | wc -l; cal -3 1 2028 | head -1")).toBe("37\n   December 2027          January 2028         February 2028    ");
    expect(run("cal 13 2028; cal nonsense")).toBe("cal: illegal month value: use 1-12\ncal: unknown month name: nonsense");
  });
});

describe("finding things", () => {
  it("whatis, apropos and man -k read the descriptions", () => {
    expect(run("whatis ls none; echo $?")).toBe("ls (1)               - list directory contents\nnone: nothing appropriate.\n16");
    expect(run("man -k checksum; echo $?")).toMatch(/md5sum \(1\) +- [^]*\n0$/);
  });

  it("locate looks everywhere the user may", () => {
    run("mkdir -p projects/Site; touch projects/Site/index.html");
    expect(run("cd projects; locate index.html; locate -c none; locate -i projects/site; locate -b 'index.h*'")).toBe(`${HOME}/projects/Site/index.html\n0\n${HOME}/projects/Site\n${HOME}/projects/Site/index.html\n${HOME}/projects/Site/index.html`);
    expect(run("whereis ls none")).toBe("ls: /usr/bin/ls\nnone:");
  });
});

describe("envsubst and rename", () => {
  it("envsubst fills in what is exported", () => {
    run("export PORT=80 NAME=web; local=1");
    expect(run("echo 'listen $PORT ${NAME} $local $5' | envsubst; echo '$PORT $NAME' | envsubst '$PORT'")).toBe("listen 80 web  $5\n80 $NAME");
  });

  it("rename understands Perl's s/// and y///", () => {
    run("mkdir r; cd r; touch a.txt b.txt IMG_1.JPG");
    expect(run("rename -n 's/\\.txt$/.md/' *.txt; rename -v 's/\\.txt$/.md/' *.txt; rename 'y/A-Z/a-z/' *; rename 's/^(\\w)/\\U$1/' a.md; ls")).toBe("rename(a.txt, a.md)\nrename(b.txt, b.md)\na.txt renamed as a.md\nb.txt renamed as b.md\nA.md\nb.md\nimg_1.jpg");
    expect(run("rename 's/A/b/' A.md; rename s/x A.md")).toBe('A.md not renamed: b.md already exists\nsyntax error at (user-supplied code), near "s/x"');
  });
});

describe("rsync", () => {
  beforeEach(() => void run("mkdir -p site/css; echo hi > site/index.html; echo b > site/css/a.css; echo log > site/x.log"));
  const said = (cmd: string) => run(cmd).split("\n").slice(0, -3);

  it("copies what is new, and nothing the second time", () => {
    expect(said("rsync -av --exclude='*.log' site/ backup/")).toEqual(["sending incremental file list", "created directory backup", "./", "index.html", "css/", "css/a.css"]);
    expect(run("find backup | sort")).toBe("backup\nbackup/css\nbackup/css/a.css\nbackup/index.html");
    expect(said("rsync -av --exclude='*.log' site/ backup/")).toEqual(["sending incremental file list"]);
    run("echo more >> site/index.html");
    expect(said("rsync -avn --exclude='*.log' site/ backup/")).toEqual(["sending incremental file list", "index.html"]);
    expect(run("cat backup/index.html")).toBe("hi");
  });

  it("without the final slash copies the directory itself", () => {
    run("rsync -a site backup/");
    expect(run("ls backup")).toBe("site");
  });

  it("--delete removes what the source does not have", () => {
    run("rsync -a site/ backup/; rm site/x.log; rm -r site/css");
    expect(said("rsync -av --delete site/ backup/").slice(0, 4)).toEqual(["sending incremental file list", "deleting x.log", "deleting css/a.css", "deleting css/"]);
    expect(run("ls backup")).toBe("index.html");
  });

  it("says what it cannot do", () => {
    expect(run("rsync site backup; ls backup")).toMatch(/^skipping directory site\nls: cannot access/);
    expect(run("rsync -a none backup; echo $?")).toMatch(/^rsync: \[sender\] link_stat "\/home\/user\/none" failed: No such file or directory \(2\)\n[^]*code 23[^]*\n23$/);
    expect(run("rsync -a site/ user@example.com:/srv; echo $?")).toMatch(/^ssh: connect to host example\.com port 22: Connection refused[^]*\n255$/);
  });
});
