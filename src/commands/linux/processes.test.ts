import { beforeEach, describe, expect, it } from "vitest";
import { ShellSession } from "@/lib/ShellSession";
import { VirtualFileSystem } from "@/lib/vfs";

let sh: ShellSession;
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");
/** The same, for what takes its time. */
const wait = async (cmd: string) => {
  const first = sh.execute(cmd);
  const lines = [...first.lines];
  for (let step: { done?: boolean; next?: number | null } = { next: first.stream?.delay }; first.stream && !step.done; ) {
    await new Promise((r) => setTimeout(r, step.next ?? 0));
    const tick = first.stream.tick();
    lines.push(...tick.lines);
    step = tick;
  }
  return lines.map((l) => l.content).join("\n");
};

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

describe("ps", () => {
  it("shows the columns asked for, in the order asked for", () => {
    expect(run("ps -eo pid,comm --sort=-pid | head -3")).toBe("    PID COMMAND\n   1201 ps\n   1200 bash");
    expect(run("ps -p 1 -o pid=,args=")).toBe("      1 /sbin/init");
    expect(run("ps -p 812 -o user=WHO,ppid,ni,stat,cmd")).toBe("WHO         PPID  NI STAT CMD\nroot           1   0 Ss   sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups");
    expect(run("ps -eo nothing; echo $?")).toMatch(/^error: unknown user-defined format specifier "nothing"[^]*\n1$/);
    expect(run("ps -e --sort=nothing")).toContain("error: unknown sort specifier");
  });

  it("chooses by number, user, program and parent", () => {
    expect(run("ps -C sshd -o pid=; ps -u www-data -o pid=; ps --ppid 812 -o pid=; ps -C none -o pid=; echo $?")).toBe("    812\n    934\n   1200\n1");
    expect(run("ps -p x")).toContain("error: process ID list syntax error");
  });

  it("draws children under their parents", () => {
    run("sleep 50 &");
    const tree = run("ps axf -o pid,args").split("\n").map((l) => l.slice(8));
    expect(tree).toEqual(expect.arrayContaining(["/sbin/init", " \\_ sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups", " |   \\_ -bash", " |       \\_ sleep 50"]));
  });
});

describe("pstree, pidof and killall", () => {
  it("joins what looks the same", () => {
    run("sleep 50 & sleep 60 &");
    expect(run("pstree 1200")).toBe("bash─┬─pstree\n     └─2*[sleep]");
    expect(run("pstree 1200 | cat")).toBe("bash-+-pstree\n     `-2*[sleep]");
    expect(run("pstree -p 1200 | cat")).toBe("bash(1200)-+-pstree(1205)\n           |-sleep(1203)\n           `-sleep(1204)");
    expect(run("pidof sleep; pidof -s sleep; pidof none; echo $?")).toBe("1204 1203\n1204\n1");
  });

  it("ends every process with a name", () => {
    run("sleep 50 & sleep 60 &");
    expect(run("killall -v sleep; echo $?")).toMatch(/^Killed sleep\(1203\) with signal 15\nKilled sleep\(1204\) with signal 15\n0\n/);
    expect(run("killall sleep; echo $?")).toBe("sleep: no process found\n1");
    expect(run("killall sshd; echo $?")).toBe("sshd(812): Operation not permitted\n1");
  });
});

describe("lsof and fuser", () => {
  it("say who has a port, to those who may know", () => {
    expect(run("lsof -i :22; echo $?")).toBe("1");
    expect(run("sudo lsof -i :22")).toBe("COMMAND PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME\nsshd    812 root    3u  IPv4  20812      0t0  TCP *:ssh (LISTEN)");
    expect(run("sudo lsof -nP -i tcp:22 | tail -1")).toContain("TCP *:22 (LISTEN)");
    expect(run("sudo fuser 22/tcp")).toBe("22/tcp:                 812");
    expect(run("sudo lsof -ti :81; echo $?")).toBe("1");
  });

  it("say who has a file open", () => {
    run("tail -f notes.md &");
    expect(run("lsof -t notes.md; lsof none")).toBe("1203\nlsof: status error on none: No such file or directory");
    run("fuser -k notes.md");
    expect(run("lsof -t notes.md; echo $?")).toBe("1");
  });
});

describe("another way to run a command", () => {
  it("timeout stops what takes too long", async () => {
    expect(await wait("timeout 0.05 sleep 5; echo $?")).toBe("124");
    expect(await wait("timeout -s KILL 0.05 sleep 5; echo $?")).toBe("137");
    expect(await wait("timeout -v 0.05 sleep 5")).toBe("timeout: sending signal TERM to command ‘sleep’");
    expect(run("timeout 5 echo hi; timeout 5 false; echo $?")).toBe("hi\n1");
    expect(run("timeout x ls; echo $?; timeout 1 none; echo $?")).toBe("timeout: invalid time interval ‘x’\nTry 'timeout --help' for more information.\n125\ntimeout: failed to run command ‘none’: No such file or directory\n127");
  });

  it("nice and renice change who goes first", () => {
    expect(run("nice; nice -n 5 nice; nice -7 nice; nice")).toBe("0\n5\n7\n0");
    run("nice -n 10 sleep 50 &");
    expect(run("ps -C sleep -o ni=,args=")).toBe(" 10 sleep 50");
    expect(run("renice -n 12 -p 1203; renice 5 1203; renice 5 1; renice 5 99999")).toBe(
      "1203 (process ID) old priority 10, new priority 12\nrenice: failed to set priority for 1203 (process ID): Permission denied\nrenice: failed to set priority for 1 (process ID): Operation not permitted\nrenice: failed to get priority for 99999 (process ID): No such process"
    );
    expect(run("nice -n -5 nice")).toBe("nice: cannot set niceness: Permission denied\n0");
    expect(run("sudo nice -n -5 nice")).toBe("-5");
  });

  it("nohup writes to a file what would go to the terminal", () => {
    expect(run("nohup echo hi; cat nohup.out; stat -c %a nohup.out")).toBe("nohup: ignoring input and appending output to 'nohup.out'\nhi\n600");
    expect(run("nohup echo there > f; cat f; nohup none; echo $?")).toBe("there\nnohup: ignoring input and appending output to 'nohup.out'\nnohup: failed to run command 'none': No such file or directory\n127");
  });
});

describe("free, vmstat and uptime", () => {
  it("agree on how much memory there is", () => {
    expect(run("free -h | head -2 | tail -1")).toMatch(/^Mem: +7\.8Gi +1\.2Gi +6\.1Gi +16Mi +536Mi +6\.6Gi$/);
    expect(run("free -m -t | tail -1")).toMatch(/^Total: +10048 +\d+ +\d+$/);
    expect(run("vmstat -s | head -1")).toBe("      8192000 K total memory");
    expect(run("free -z; echo $?")).toMatch(/^free: invalid option -- 'z'\n[^]*1$/);
  });

  it("vmstat goes on for as many lines as asked", async () => {
    expect((await wait("vmstat 1 1")).split("\n")).toHaveLength(3);
  });

  it("uptime says it in words", () => {
    expect(run("uptime -p")).toBe("up 1 hour, 23 minutes");
    expect(run("kill -l 9 TERM")).toBe("KILL\n15");
  });
});
