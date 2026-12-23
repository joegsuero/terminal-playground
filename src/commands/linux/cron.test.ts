import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDue, parseCrontab } from "@/lib/cron";
import type { ExecResult } from "@/lib/repl";
import { ShellSession } from "@/lib/ShellSession";
import { VirtualFileSystem } from "@/lib/vfs";

let sh: ShellSession;
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");
/** A log without its times and process numbers. */
const log = (file = "syslog", word = "cron") => run(`grep -i ${word} /var/log/${file}`).split("\n").map((l) => l.replace(/^\S+ \S+ /, "").replace(/\[\d+\]/, ""));
const minutes = (n: number) => vi.advanceTimersByTime(n * 60_000);

beforeEach(() => {
  // A Tuesday.
  vi.useFakeTimers({ now: new Date(2026, 11, 22, 12, 0, 30) });
  sh = new ShellSession(new VirtualFileSystem());
});
afterEach(() => vi.useRealTimers());

describe("the five fields", () => {
  const due = (fields: string, ...at: [number, number, number, number, number]) => isDue(parseCrontab(`${fields} x`).jobs[0].schedule, new Date(...at));
  it.each([
    ["* * * * *", true], ["0 12 * * *", true], ["5 12 * * *", false], ["*/15 * * * *", true], ["0-10/5 9-17 * * mon-fri", true], ["0 12 1 * *", false], ["0 12 1 * tue", true], ["0 12 22 dec *", true], ["0 12 * * 0,7", false], ["@hourly", true], ["@daily", false],
  ])("%s", (fields, expected) => expect(due(fields, 2026, 11, 22, 12, 0)).toBe(expected));

  it.each([["61 * * * *", "bad minute"], ["* 24 * * *", "bad hour"], ["* * 0 * *", "bad day-of-month"], ["* * * foo *", "bad month"], ["* * * * 8", "bad day-of-week"], ["@never", "bad time specifier"], ["* * * * *", "bad command"]])("%s is wrong", (line, reason) =>
    expect(parseCrontab(`# one\n${line}${reason === "bad command" ? "" : " x"}\n`).problem).toEqual({ line: 2, reason }));
});

describe("crontab", () => {
  it("installs, shows and removes", () => {
    expect(run("crontab -l; echo $?")).toBe("no crontab for user\n1");
    expect(run("echo '0 3 * * * ./backup.sh' | crontab -; (crontab -l; echo '@daily true') | crontab -; crontab -l")).toBe("0 3 * * * ./backup.sh\n@daily true");
    expect(run("sudo ls -l /var/spool/cron/crontabs")).toMatch(/-rw------- 1 user crontab +\d+ .* user$/);
    expect(run("sudo crontab -u user -l | wc -l; sudo crontab -l; crontab -u root -l")).toBe("2\nno crontab for root\nmust be privileged to use -u");
    const sure = sh.execute("crontab -ri");
    expect(sure.ask?.prompt).toBe("crontab: really delete user's crontab? (y/n) ");
    sure.stream!.tick("n");
    expect(run("crontab -r; crontab -r")).toBe("no crontab for user");
  });

  it("does not install what is wrong", () => {
    run("echo '61 * * * * x' > jobs");
    expect(run("crontab jobs; echo $?")).toBe(`"jobs":1: bad minute\nerrors in crontab file, can't install.\n1`);
    expect(run("printf '* * * * * x' | crontab -")).toBe("new crontab file is missing newline before EOF, can't install.");
    expect(run("crontab nope; crontab -l")).toBe("nope: No such file or directory\nno crontab for user");
  });

  it("-e opens the editor on the usual comments", () => {
    run("export EDITOR=vim");
    const first = sh.execute("crontab -e");
    const said = first.lines.map((l) => l.content);
    let step: Pick<ExecResult, "lines" | "ask" | "frame"> = first;
    const send = (...keys: string[]) => {
      for (const key of keys) {
        step = first.stream!.tick(key);
        said.push(...step.lines.map((l) => l.content));
      }
    };
    expect(first.frame?.lines[0]).toContain("# Edit this file to introduce tasks to be run by cron.");
    send(..."Go* * * * * date >> ticks", "\x1b", ..."0r9ir\x1b:wq\r");
    expect(said[0]).toBe("no crontab for user - using an empty one");
    expect(said[1]).toBe("crontab: installing new crontab");
    expect(said[2]).toMatch(/^"\/tmp\/crontab\.\w{6}\/crontab":24: bad minute\nerrors in crontab file, can't install\.$/);
    expect(step.ask?.prompt).toBe("Do you want to retry the same edit? (y/n) ");
    send("y", ..."Gddo* * * * * date >> ticks\x1b:wq\r");
    expect(said[3]).toBe("crontab: installing new crontab");
    expect(run("crontab -l | tail -1; ls /tmp | grep crontab")).toBe("* * * * * date >> ticks");
    const again = sh.execute("crontab -e").stream!;
    expect([...":q\r"].flatMap((k) => again.tick(k).lines.map((l) => l.content))).toEqual(["No modification made"]);
  });
});

describe("the clock", () => {
  it("runs the jobs every minute, and logs them", () => {
    run("echo '* * * * * echo hi; whoami >> ~/ticks; pwd >> ~/ticks' | crontab -");
    minutes(3);
    expect(run("cat ticks")).toBe("user\n/home/user\nuser\n/home/user\nuser\n/home/user");
    expect(log()).toEqual(expect.arrayContaining(["CRON: (user) CMD (echo hi; whoami >> ~/ticks; pwd >> ~/ticks)", "CRON: (CRON) info (No MTA installed, discarding output)"]));
    expect(log().filter((l) => l === "cron: (user) RELOAD (crontabs/user)")).toHaveLength(1);
    expect(run("sudo tail -20 /var/log/auth.log")).toContain("pam_unix(cron:session): session opened for user user(uid=1000)");
    run("crontab -r");
    minutes(2);
    expect(run("wc -l < ticks")).toBe("6");
  });

  it("has little in the environment", () => {
    run("echo 'export PATH=$PATH:/opt GREETING=hi' >> .bashrc");
    run("printf 'WHO=me\\n* * * * * echo \"$PATH $WHO $GREETING.\" > out\\n* * * * * cat > in%%one%%two\\n' | crontab -");
    minutes(1);
    expect(run("cat out in")).toBe("/usr/bin:/bin me .\none\ntwo");
  });

  it("the tables of the system say who", () => {
    run("echo '* * * * * www-data id -un >> /tmp/who' | sudo tee /etc/cron.d/test; sudo cp /etc/cron.d/test /etc/cron.d/not.this");
    minutes(1);
    expect(run("cat /tmp/who")).toBe("www-data");
    run("printf '#!/bin/sh\\nid -un > /tmp/hourly\\n' | sudo tee /etc/cron.hourly/mine; sudo chmod +x /etc/cron.hourly/mine");
    minutes(20);
    expect(run("cat /tmp/hourly")).toBe("root");
  });

  it("stops with the service", () => {
    run("echo '* * * * * date >> ticks' | crontab -; sudo systemctl stop cron");
    minutes(2);
    expect(run("cat ticks")).toBe("cat: ticks: No such file or directory");
    expect(run("crontab -l | crontab -")).toMatch(/cron is not running/);
    run("sudo systemctl start cron");
    minutes(1);
    expect(run("wc -l < ticks")).toBe("1");
  });

  it("@reboot is the next visit", () => {
    run("echo '@reboot echo up >> boots' | crontab -");
    minutes(1);
    sh = new ShellSession(VirtualFileSystem.deserialize(sh.vfs.serialize()));
    expect(run("cat boots")).toBe("up");
  });
});

it("run-parts leaves out names with a dot", () => {
  run("mkdir d; for n in a b c.sh; do printf '#!/bin/sh\\necho %s\\n' $n > d/$n; chmod +x d/$n; done; echo x > d/plain; printf '#!/bin/sh\\nexit 3\\n' > d/b");
  expect(run("run-parts d; echo $?")).toBe("a\nrun-parts: d/b exited with return code 3\n3");
  expect(run("run-parts --report d")).toBe("d/a:\na\nrun-parts: d/b exited with return code 3");
  expect(run("run-parts --test d; run-parts --list d")).toBe("d/a\nd/b\nd/a\nd/b\nd/plain");
  expect(run("run-parts /nope")).toBe("run-parts: failed to open directory /nope: No such file or directory");
});

describe("logger", () => {
  it("writes in the log it is told", () => {
    run("logger hello there; logger -t app -p auth.warning careful; printf 'a\\nb\\n' | logger -t two");
    expect(log("syslog", "'hello\\|two'")).toEqual(["user: hello there", "two: a", "two: b"]);
    expect(run("tail -1 /var/log/auth.log")).toMatch(/ app: careful$/);
    expect(run("journalctl -p warning -n 1 -o cat")).toBe("careful");
    expect(run("logger -s -t app -p local0.err bad")).toMatch(/^<131>Dec 22 12:00:30 app: bad$/);
  });
  it.each([["logger -p nope.err x", "logger: unknown facility name: nope"], ["logger -p user.nope x", "logger: unknown priority name: nope"], ["logger -f /nope", "logger: file /nope: No such file or directory"], ["logger -z", "logger: invalid option -- 'z'\nTry 'logger --help' for more information."]])("%s", (cmd, said) => expect(run(cmd)).toBe(said));
});

describe("who is here", () => {
  it("shows each terminal", () => {
    const other = new ShellSession(sh.vfs);
    minutes(5);
    other.execute("sleep 1000 &");
    expect(run("who; users; who am i; who -q")).toBe("user     pts/0        2026-12-22 12:00 (192.168.1.20)\nuser     pts/1        2026-12-22 12:00 (192.168.1.20)\nuser user\nuser     pts/0        2026-12-22 12:00 (192.168.1.20)\nuser user\n# users=2");
    minutes(3);
    expect(run("w")).toBe(` 12:08:30 up 1:31,  2 users,  load average: 0.15, 0.25, 0.18
USER     TTY      FROM             LOGIN@   IDLE   JCPU   PCPU  WHAT
user     pts/0    192.168.1.20     12:00   0.00s  0.05s  0.01s  w
user     pts/1    192.168.1.20     12:00   3:00   0.05s  0.02s  sleep 1000`);
    other.close();
    expect(run("who | wc -l; uptime")).toMatch(/^1\n.* 1 user, /);
  });

  it("remembers who has been", () => {
    const other = new ShellSession(sh.vfs);
    minutes(90);
    other.close();
    expect(run("last")).toBe(`user     pts/1        192.168.1.20     Tue Dec 22 12:00 - 13:30  (01:30)
user     pts/0        192.168.1.20     Tue Dec 22 12:00   still logged in
reboot   system boot  5.15.0-generic   Tue Dec 22 10:37   still running

wtmp begins Tue Dec 22 10:37:30 2026`);
    vi.setSystemTime(new Date(2026, 11, 24, 12, 0));
    sh = new ShellSession(VirtualFileSystem.deserialize(sh.vfs.serialize()));
    expect(run("last -2 user")).toMatch(/pts\/0 .* Thu Dec 24 12:00 {3}still logged in\nuser {5}pts\/1 .*\n\nwtmp begins/);
    expect(run("last pts/0 | sed -n 2p")).toMatch(/Tue Dec 22 12:00 - crash \(1\+22:36\)$/);
    expect(run("last reboot | grep -c boot")).toBe("2");
  });
});
