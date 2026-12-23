import { beforeEach, describe, expect, it } from "vitest";
import real from "@/lib/__fixtures__/visudo.json";
import type { ExecResult } from "@/lib/repl";
import { ShellSession } from "@/lib/ShellSession";
import { parseSudoers, showProblem } from "@/lib/sudoers";
import { VirtualFileSystem } from "@/lib/vfs";

let sh: ShellSession;
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");
const start = (cmd: string) => {
  const first = sh.execute(cmd);
  let step: Pick<ExecResult, "lines" | "ask" | "frame"> = first;
  const said = first.lines.map((l) => l.content);
  return {
    said,
    get step() {
      return step;
    },
    send(...answers: string[]) {
      for (const a of answers) {
        step = first.stream!.tick(a);
        said.push(...step.lines.map((l) => l.content));
      }
      return this;
    },
    /** Keys for an editor, one at a time. */
    keys(text: string) {
      return this.send(...text);
    },
  };
};
/** As root, a rule in a file of its own. */
const rule = (text: string) => run(`echo '${text}' | sudo tee /etc/sudoers.d/test`);
const asAna = (cmd: string) => run(`sudo su ana -c '${cmd}'`);

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
  run("sudo useradd -m ana; printf 'secret1\\nsecret1\\n' | sudo passwd ana");
});

describe("the rules", () => {
  it.each(Object.entries(real))("visudo -c: %s", (line, expected) => {
    const { problems } = parseSudoers(`# one\n${line}\n`, "FILE");
    expect(problems.map(showProblem).join("\n") || "FILE: parsed OK").toBe(expected);
  });

  it("the last one that says something counts", () => {
    rule("ana ALL=(root) NOPASSWD: /usr/bin/id, /usr/bin/cat /etc/hostname, !/usr/bin/whoami");
    expect(asAna("sudo id -un; sudo cat /etc/hostname")).toBe("root\nlinux-playground");
    expect(asAna("sudo whoami")).toBe("Sorry, user ana is not allowed to execute '/usr/bin/whoami' as root on linux-playground.");
    // It asks before it says no.
    expect(asAna("sudo -n cat /etc/shadow")).toBe("sudo: a password is required");
    expect(asAna("echo secret1 | sudo -S cat /etc/shadow")).toBe("[sudo] password for ana: Sorry, user ana is not allowed to execute '/usr/bin/cat /etc/shadow' as root on linux-playground.");
    expect(run("sudo -l -U ana")).toBe(`Matching Defaults entries for ana on linux-playground:
    env_reset,
    secure_path=/usr/local/sbin\\:/usr/local/bin\\:/usr/sbin\\:/usr/bin\\:/sbin\\:/bin

User ana may run the following commands on linux-playground:
    (root) NOPASSWD: /usr/bin/id, /usr/bin/cat /etc/hostname, !/usr/bin/whoami`);
  });

  it("aliases, groups and other users", () => {
    run("sudo groupadd ops; sudo gpasswd -a ana ops");
    run("printf 'Cmnd_Alias WEB = /usr/bin/systemctl reload nginx, /usr/bin/id\\nUser_Alias TEAM = %%ops\\nTEAM ALL=(www-data) NOPASSWD: WEB\\n' | sudo tee /etc/sudoers.d/test");
    expect(asAna("sudo -u www-data id -un")).toBe("www-data");
    expect(asAna("sudo -n id")).toBe("sudo: a password is required");
  });

  it("a broken line is left out, and said", () => {
    rule("ana ALL=(ALL ALL");
    expect(run("sudo whoami")).toBe("/etc/sudoers.d/test:1:14: syntax error\nana ALL=(ALL ALL\n             ^~~\nroot");
    expect(run("sudo visudo -c; echo $?")).toMatch(/\^~~\n1$/);
  });

  it("asks for the password three times, and remembers it for a while", () => {
    rule("ana ALL=(ALL) ALL");
    start("su - ana").send("secret1");
    const wrong = start("sudo whoami");
    expect(wrong.step.ask).toMatchObject({ prompt: "[sudo] password for ana: ", secret: true });
    expect(wrong.send("a", "b", "c").said.join("\n")).toBe("Sorry, try again.\nSorry, try again.\nsudo: 3 incorrect password attempts");
    expect(start("sudo whoami").send("a", "secret1").said).toEqual(["Sorry, try again.", "root"]);
    expect(run("sudo whoami")).toBe("root");
    run("sudo -k");
    expect(sh.execute("sudo whoami").ask).toBeDefined();
  });

  it("says who is not in them", () => {
    expect(asAna("echo secret1 | sudo -S id")).toBe("[sudo] password for ana: ana is not in the sudoers file.");
    expect(asAna("echo secret1 | sudo -S -l")).toMatch(/^Sorry, user ana may not run sudo on linux-playground\.$/);
    expect(run("sudo grep 'NOT in sudoers' /var/log/auth.log")).toContain("sudo:      ana : user NOT in sudoers ; TTY=pts/0");
  });
});

describe("sudo", () => {
  it("options together, and variables", () => {
    expect(run("sudo -nu ana whoami; sudo --user=ana whoami; sudo A=1 env | grep ^A=")).toBe("ana\nana\nA=1");
    expect(run("sudo -i pwd; sudo -s echo '$HOME'; sudo -s whoami")).toBe("/root\n/root\nroot");
    expect(run("sudo -z").split("\n")[0]).toBe("sudo: invalid option -- 'z'");
    expect(run("sudo -u ghost id")).toBe("sudo: unknown user ghost\nsudo: error initializing audit plugin sudoers_audit");
    expect(run("sudo -l whoami")).toBe("/usr/bin/whoami");
  });

  it("users for programs have no shell", () => {
    expect(run("sudo su - www-data; sudo -i -u www-data; whoami")).toBe("This account is currently not available.\nThis account is currently not available.\nuser");
    expect(run("sudo su -s /bin/bash www-data -c 'whoami'")).toBe("www-data");
    run("sudo su -s /bin/bash www-data");
    expect(run("whoami; echo $USER; exit")).toBe("www-data\nwww-data");
    expect(run("whoami")).toBe("user");
  });
});

describe("visudo", () => {
  beforeEach(() => void run("export EDITOR=vim"));
  const add = (text: string) => `Go${text}\x1b:wq\r`;
  const broken = "/etc/sudoers:17:14: syntax error\nana ALL=(ALL ALL\n             ^~~";

  it("saves what is right", () => {
    expect(start("sudo visudo").keys(add("ana ALL=(ALL) NOPASSWD: ALL")).said).toEqual([]);
    expect(run("sudo tail -1 /etc/sudoers; sudo stat -c '%A %U' /etc/sudoers; sudo ls /etc | grep tmp")).toBe("ana ALL=(ALL) NOPASSWD: ALL\n-r--r----- root");
    expect(asAna("sudo whoami")).toBe("root");
  });

  it("asks what to do with what is wrong", () => {
    const edit = start("sudo visudo").keys(add("ana ALL=(ALL ALL"));
    expect(edit.said).toEqual([broken]);
    expect(edit.step.ask?.prompt).toBe("What now? ");
    edit.send("?");
    expect(edit.said[1]).toBe("Options are:\n  (e)dit sudoers file again\n  e(x)it without saving changes to sudoers file\n  (Q)uit and save changes to sudoers file (DANGER!)\n");
    // Back in the editor, with the text as it was left.
    edit.send("e").keys("Gdd:wq\r");
    expect(edit.said[2]).toBe("visudo: /etc/sudoers.tmp unchanged");
    start("sudo visudo").keys(add("ana ALL=(ALL ALL")).send("x");
    expect(run("sudo grep -c ana /etc/sudoers")).toBe("0");
    start("sudo visudo").keys(add("ana ALL=(ALL ALL")).send("Q");
    expect(run("sudo whoami")).toBe(`${broken}\nroot`);
  });

  it("other files, and other people", () => {
    start("sudo visudo -f /etc/sudoers.d/ops").keys("iana ALL=(ALL) NOPASSWD: ALL\x1b:wq\r");
    expect(asAna("sudo whoami")).toBe("root");
    expect(run("sudo visudo -c")).toBe("/etc/sudoers: parsed OK\n/etc/sudoers.d/README: parsed OK\n/etc/sudoers.d/ops: parsed OK");
    expect(run("visudo; visudo -c; sudo visudo -c -f /nope")).toBe("visudo: /etc/sudoers: Permission denied\nvisudo: unable to open /etc/sudoers: Permission denied\nvisudo: unable to open /nope: No such file or directory");
  });
});
