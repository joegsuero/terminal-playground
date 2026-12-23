import { beforeEach, describe, expect, it } from "vitest";
import type { ExecResult } from "@/lib/repl";
import { ShellSession } from "@/lib/ShellSession";
import { VirtualFileSystem } from "@/lib/vfs";

let sh: ShellSession;
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");
/** What a line says, and its exit status, without the notes of the simulator. */
const both = (cmd: string) => {
  const { lines } = sh.execute(cmd);
  return `${lines.filter((l) => l.segments?.[0]?.color !== "note").map((l) => l.content).join("\n")}\n=> ${sh.current.lastExit}`;
};

/** Answer the questions of a command. Returns everything it said, questions too. */
const talk = (cmd: string, ...answers: string[]) => {
  let step: Pick<ExecResult, "lines" | "ask"> = sh.execute(cmd);
  const { stream } = step as ExecResult;
  const said = step.lines.map((l) => l.content);
  for (const answer of answers) {
    said.push(`${step.ask?.prompt}${step.ask?.secret ? "" : answer}`);
    step = stream!.tick(answer);
    said.push(...step.lines.map((l) => l.content));
  }
  return said.join("\n");
};

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
  run("sudo -i");
});

// What the real programs of Ubuntu 24.04 answer.
describe("groups", () => {
  it.each([
    ["groupadd dev; groupadd dev", "groupadd: group 'dev' already exists\n=> 9"],
    ["groupadd -g 1 x", "groupadd: GID '1' already exists\n=> 4"],
    ["groupadd a:b", "groupadd: 'a:b' is not a valid group name\n=> 3"],
    ["groupdel ghost", "groupdel: group 'ghost' does not exist\n=> 6"],
    ["groupdel user", "groupdel: cannot remove the primary group of user 'user'\n=> 8"],
    ["gpasswd -a user users", "Adding user user to group users\n=> 0"],
    ["gpasswd -d user users", "Removing user user from group users\ngpasswd: user 'user' is not a member of 'users'\n=> 3"],
    ["gpasswd -a ghost users", "gpasswd: user 'ghost' does not exist\n=> 3"],
    ["gpasswd -a user ghost", "gpasswd: group 'ghost' does not exist in /etc/group\n=> 3"],
    ["adduser user users", "info: Adding user `user' to group `users' ...\n=> 0"],
    ["adduser user sudo", "info: The user `user' is already a member of `sudo'.\n=> 0"],
    ["adduser user ghost", "fatal: The group `ghost' does not exist.\n=> 12"],
    ["deluser user users", "fatal: The user `user' is not a member of group `users'.\n=> 42"],
    ["addgroup team", "info: Selecting GID from range 1000 to 59999 ...\ninfo: Adding group `team' (GID 1001) ...\n=> 0"],
    ["delgroup team", "warn: The group `team' does not exist.\n=> 12"],
  ])("%s", (cmd, expected) => expect(both(cmd)).toBe(expected));

  it("changes who is in them", () => {
    run("groupadd dev; gpasswd -a user dev");
    expect(run("getent group dev; id -nG user")).toBe("dev:x:1001:user\nuser adm sudo dev");
    run("gpasswd -d user dev; groupdel dev");
    expect(both("getent group dev")).toBe("\n=> 2");
  });

  it("only for root", () => {
    run("exit");
    expect(both("groupadd x")).toBe("groupadd: Permission denied.\ngroupadd: cannot lock /etc/group; try again later.\n=> 10");
    expect(both("gpasswd -a user users")).toBe("gpasswd: Permission denied.\n=> 1");
    expect(both("adduser x")).toBe("fatal: Only root may add a user or group to the system.\n=> 54");
    expect(both("deluser user")).toBe("fatal: Only root may remove a user or group from the system.\n=> 54");
  });
});

describe("adduser and deluser", () => {
  it("asks for the password and the details", () => {
    const said = talk("adduser ana", "one", "two", "y", "secret1", "secret1", "Ana Perez", "12", "", "", "", "Y");
    expect(said).toBe(`info: Adding user \`ana' ...
info: Selecting UID/GID from range 1000 to 59999 ...
info: Adding new group \`ana' (1001) ...
info: Adding new user \`ana' (1001) with group \`ana (1001)' ...
info: Creating home directory \`/home/ana' ...
info: Copying files from \`/etc/skel' ...
New password: 
Retype new password: 
Sorry, passwords do not match.
passwd: Authentication token manipulation error
passwd: password unchanged
Try again? [y/N] y
New password: 
Retype new password: 
passwd: password updated successfully
Passwords are simulated: what you type is not saved. Once the page is loaded again, any password works for this user.
Changing the user information for ana
Enter the new value, or press ENTER for the default
\tFull Name []: Ana Perez
\tRoom Number []: 12
\tWork Phone []: 
\tHome Phone []: 
\tOther []: 
Is the information correct? [Y/n] Y
info: Adding new user \`ana' to supplemental / extra groups \`users' ...
info: Adding user \`ana' to group \`users' ...`);
    expect(run("getent passwd ana; id ana; stat -c '%A %U' /home/ana /home/ana/.bashrc")).toBe("ana:x:1001:1001:Ana Perez,12,,:/home/ana:/bin/bash\nuid=1001(ana) gid=1001(ana) groups=1001(ana),100(users)\ndrwxr-x--- ana\n-rw-r--r-- ana");
  });

  it("for scripts, and for programs", () => {
    expect(run("adduser --disabled-password --gecos '' deploy; passwd -S deploy")).toMatch(/deploy L \d{4}-\d\d-\d\d 0 99999 7 -1$/);
    run("adduser --system svc");
    expect(run("getent passwd svc")).toMatch(/^svc:x:\d{3}:65534::\/nonexistent:\/usr\/sbin\/nologin$/);
    expect(both("adduser deploy")).toBe("fatal: The user `deploy' already exists.\n=> 11");
    expect(both("adduser --zz x")).toContain("Unknown option: zz");
  });

  it("takes away the user, their files and their jobs", () => {
    run("adduser --disabled-password --gecos '' ana; echo '@daily true' | crontab -u ana -");
    expect(both("deluser --remove-home ana")).toBe("info: Looking for files to backup/remove ...\ninfo: Removing files ...\ninfo: Removing crontab ...\ninfo: Removing user `ana' ...\n=> 0");
    expect(run("ls /home /var/spool/cron/crontabs; id ana")).toBe("/home:\nuser\n\n/var/spool/cron/crontabs:\nid: 'ana': no such user");
    expect(both("deluser ana")).toBe("fatal: The user `ana' does not exist.\n=> 12");
    expect(both("deluser root")).toContain("WARNING: You are just about to delete the root account");
  });
});

describe("useradd, usermod and userdel", () => {
  it.each([
    ["useradd user", "useradd: user 'user' already exists\n=> 9"],
    ["useradd -G nope x", "useradd: group 'nope' does not exist\n=> 6"],
    ["useradd a:b", "useradd: invalid user name 'a:b': use --badname to ignore\n=> 3"],
    ["useradd -s /nope a1", "useradd: Warning: missing or non-executable shell '/nope'\n=> 0"],
    ["usermod -L ghost", "usermod: user 'ghost' does not exist\n=> 6"],
    ["usermod -aG nope user", "usermod: group 'nope' does not exist\n=> 6"],
    ["userdel ghost", "userdel: user 'ghost' does not exist\n=> 6"],
    ["userdel user", "userdel: user user is currently used by process 1200\n=> 8"],
  ])("%s", (cmd, expected) => expect(both(cmd)).toBe(expected));

  it("does not take an option it does not know in silence", () => {
    for (const name of ["useradd", "usermod", "userdel", "groupadd", "gpasswd", "chage"]) expect(both(`${name} -z user`)).toMatch(new RegExp(`^${name}: invalid option -- 'z'\\nUsage: ${name} [^]*=> 2$`));
  });

  it("changes a user", () => {
    run("useradd -m tom; usermod -s /bin/bash -c 'Tom T' -d /srv/tom -m tom; usermod -G adm,sudo tom");
    expect(run("getent passwd tom; ls -d /srv/tom; id -nG tom")).toBe("tom:x:1001:1001:Tom T:/srv/tom:/bin/bash\n/srv/tom\ntom adm sudo");
    run("usermod -G adm tom; usermod -aG users tom; usermod -l tim tom");
    expect(run("id -nG tim; stat -c %U /srv/tom")).toBe("tom adm users\ntim");
  });
});

describe("passwd and chage", () => {
  beforeEach(() => void run("useradd -m ana"));

  it("root sets a password, and it opens the door", () => {
    expect(talk("passwd ana", "secret1", "secret1")).toContain("passwd: password updated successfully");
    run("exit");
    expect(talk("su ana", "wrong")).toBe("Password: \nsu: Authentication failure");
    talk("su - ana", "secret1");
    expect(run("whoami; pwd")).toBe("ana\n/home/ana");
    expect(talk("passwd", "secret1", "abc", "abc", "secret1", "secret1", "better22", "better22")).toBe("Changing password for ana.\nCurrent password: \nNew password: \nRetype new password: \nYou must choose a longer password.\nNew password: \nRetype new password: \nThe password has not been changed.\nNew password: \nRetype new password: \npasswd: password updated successfully\nPasswords are simulated: what you type is not saved. Once the page is loaded again, any password works for this user.");
    expect(both("passwd root")).toBe("passwd: You may not view or modify password information for root.\n=> 1");
    expect(both("passwd -l ana")).toBe("passwd: Permission denied.\n=> 1");
  });

  it("keeps nothing of what was typed", () => {
    talk("passwd ana", "correct horse", "correct horse");
    const saved = JSON.stringify(sh.vfs.serialize());
    expect(saved).not.toMatch(/correct|horse/);
    expect(run("tail -5 /var/log/auth.log; history")).not.toMatch(/correct|horse/);
    // The same password looks different every time.
    const first = run("grep ana /etc/shadow");
    talk("passwd ana", "correct horse", "correct horse");
    expect(run("grep ana /etc/shadow")).not.toBe(first);
  });

  it("locks and unlocks", () => {
    expect(both("passwd -u ana")).toBe("passwd: unlocking the password would result in a passwordless account.\nYou should set a password with usermod -p to unlock the password of this account.\n=> 3");
    talk("passwd ana", "secret1", "secret1");
    expect(both("passwd -l ana")).toBe("passwd: password changed.\n=> 0");
    expect(run("passwd -S ana")).toMatch(/^ana L /);
    run("usermod -U ana");
    expect(run("passwd -S ana")).toMatch(/^ana P /);
    expect(both("passwd ghost")).toBe("passwd: user 'ghost' does not exist\n=> 1");
  });

  it("gives up after three empty ones", () => {
    expect(both("printf '\\n\\n\\n\\n\\n\\n' | passwd ana")).toBe("New password: Retype new password: No password has been supplied.\nNew password: Retype new password: No password has been supplied.\nNew password: Retype new password: No password has been supplied.\npasswd: Authentication token manipulation error\npasswd: password unchanged\n=> 10");
  });

  it("chage shows the dates and changes them", () => {
    run("chage -d 2026-12-23 -M 90 -W 14 -E 2027-01-31 ana");
    expect(run("chage -l ana")).toBe(`Last password change					: Dec 23, 2026
Password expires					: Mar 23, 2027
Password inactive					: never
Account expires						: Jan 31, 2027
Minimum number of days between password change		: 0
Maximum number of days between password change		: 90
Number of days of warning before password expires	: 14`);
    run("chage -d 0 ana");
    expect(run("chage -l ana | head -3 | sort -u | wc -l; passwd -S ana")).toBe("3\nana L 1970-01-01 0 90 14 -1");
    expect(both("chage -l ghost")).toBe("chage: user 'ghost' does not exist in /etc/passwd\n=> 1");
    expect(both("chage -M x ana")).toMatch(/^chage: invalid numeric argument 'x'\n[^]*=> 2$/);
    run("exit");
    expect(run("chage -l user | wc -l")).toBe("7");
    expect(both("chage -l root")).toBe("chage: Permission denied.\n=> 1");
  });
});
