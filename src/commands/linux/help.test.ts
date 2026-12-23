import { beforeEach, describe, expect, it } from "vitest";
import { commands } from "@/commands/linux";
import { builtins } from "@/lib/builtins";
import { SHELL_COMMANDS, ShellSession } from "@/lib/ShellSession";
import { VirtualFileSystem } from "@/lib/vfs";
import { manual } from "./manual";

let sh: ShellSession;
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

describe("help, man and which", () => {
  it("help only lists commands that exist", () => {
    const names = [...run("help").matchAll(/^ {2}([a-z][\w-]*) +[A-Z]/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(60);
    for (const name of names) expect(sh.locate(name), name).not.toBeNull();
  });

  it("every manual page is about a command that exists", () => {
    run("sudo apt-get install -y cowsay figlet fortune-mod lolcat sl | cat");
    // On the computer of the SQL tab: src/commands/sql/programs.test.ts asks there.
    const elsewhere = ["psql", "createdb", "dropdb", "pg_dump"];
    for (const name of Object.keys(manual).filter((n) => !elsewhere.includes(n))) expect(run(`man ${name} | cat`), name).toContain("EXAMPLES");
  });

  it("everything help lists has a page, and so has every command", () => {
    const names = [...run("help").matchAll(/^ {2}([a-z][\w-]*) +[A-Z]/gm)].map((m) => m[1]);
    const own = Object.keys(commands).filter((n) => !n.startsWith("_"));
    expect([...names, ...own].filter((n) => !manual[n])).toEqual([]);
    expect(own.filter((n) => !names.includes(n) && sh.findCommand(n))).toEqual([]);
  });

  it("a program that dpkg says is here runs, and one that runs has its file", () => {
    const files = run("ls /usr/bin /usr/sbin /usr/games | cat").split("\n").filter((l) => l && !l.endsWith(":"));
    // They start with the computer: nobody types them.
    const servers = ["agetty", "cron", "dbus-daemon", "nologin", "rsyslogd", "sshd"];
    expect(files.filter((n) => !sh.locate(n)?.path && !["builtin", "alias"].includes(sh.locate(n)?.kind ?? ""))).toEqual([]);
    expect(files.filter((n) => !sh.findCommand(n) && !Object.hasOwn(builtins, n)).sort()).toEqual(servers);
    expect(Object.keys(commands).filter((n) => !SHELL_COMMANDS.has(n) && sh.findCommand(n) && !files.includes(n))).toEqual([]);
  });

  it("man and --help explain options with examples", () => {
    expect(run("man grep")).toMatch(/OPTIONS[^]*-i +ignore/);
    expect(run("grep --help")).toBe(run("man grep"));
    expect(run("man nothing")).toBe("No manual entry for nothing");
  });

  it("which stays silent and fails for a name that is not there", () => {
    expect(run("which ls nothing; echo $?")).toBe("/usr/bin/ls\n1");
  });

  it("history lists, limits and forgets", () => {
    run("echo a");
    run("echo b");
    expect(run("history 2")).toBe("    2  echo b\n    3  history 2");
    run("history -c");
    expect(run("history")).toBe("    1  history");
  });
});

describe("date", () => {
  it("follows the format", () => {
    expect(run("date -d 2026-03-05 '+%F %A %d %b %y %j %-d'")).toBe("2026-03-05 Thursday 05 Mar 26 064 5");
    expect(run("date -d nonsense")).toBe("date: invalid date ‘nonsense’");
  });
});

describe("du", () => {
  it("adds up what each directory holds", () => {
    run("mkdir -p a/b; echo hi > a/b/f");
    expect(run("du a")).toBe("8\ta/b\n12\ta");
    expect(run("du -sh a")).toBe("12K\ta");
  });
});
