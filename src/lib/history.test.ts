import { describe, expect, it } from "vitest";
import { expandHistory, remembered } from "./history";
import { ShellSession } from "./ShellSession";
import { VirtualFileSystem } from "./vfs";

const HISTORY = ["cd /var/log", "tar -czf backup.tar.gz notes docs", "echo 'a b' last", "ls /etc/nginx/nginx.conf"];
const expand = (line: string) => expandHistory(line, HISTORY).line;

describe("history expansion", () => {
  // The answers of bash 5.2 with the same history.
  it.each([
    ["sudo !!", "sudo ls /etc/nginx/nginx.conf"],
    ["!2", "tar -czf backup.tar.gz notes docs"],
    ["!-2", "echo 'a b' last"],
    ["!tar", "tar -czf backup.tar.gz notes docs"],
    ["!?backup?", "tar -czf backup.tar.gz notes docs"],
    ["cat !$", "cat /etc/nginx/nginx.conf"],
    ["cat !$:h/x !$:t", "cat /etc/nginx/x nginx.conf"],
    ["ls !tar:$ !tar:2", "ls docs backup.tar.gz"],
    ["ls !tar:3* !tar^", "ls notes docs -czf"],
    ["rm !tar*", "rm -czf backup.tar.gz notes docs"],
    ["!tar:s/backup/copy/", "tar -czf copy.tar.gz notes docs"],
    ["!tar:gs/a/A/", "tAr -czf bAckup.tAr.gz notes docs"],
    ["echo !tar:2:r", "echo backup.tar"],
    ["echo !echo:1", "echo 'a b'"],
    ["^nginx.conf^mime.types^", "ls /etc/nginx/mime.types"],
  ])("%s", (typed, expected) => expect(expand(typed)).toBe(expected));

  it.each(["echo 'hey !!'", "echo \\!ls", "echo hi!", "echo $!", "[ a != b ]", "ls [!a]*", 'echo "wow!"', "#!/bin/bash", "echo a #!nope"])("leaves %s alone", (line) => expect(expand(line)).toBe(line));

  it("does not look inside a here-document or a quote that goes on, typed or pasted", () => {
    const sh = new ShellSession(new VirtualFileSystem());
    const print = (line: string) => sh.execute(line).lines.map((l) => l.content).join("\n");
    for (const line of ["cat > a.sh <<E", "#!/bin/bash", "a!b", "E"]) expect(print(line)).toBe("");
    expect(sh.getFile("a.sh")?.content).toBe("#!/bin/bash\na!b\n");
    expect(print("cat <<'E'\n#!/bin/bash\necho a!b\nE\necho 'x\n!y'")).toBe("#!/bin/bash\necho a!b\nx\n!y");
    expect(print("cat <<E\nE\necho !nope")).toBe("bash: !nope: event not found");
  });

  it("says what it did not find", () => {
    expect(() => expand("!nope")).toThrow("!nope: event not found");
    expect(() => expand("^zzz^a")).toThrow(":s^zzz^a: substitution failed");
    expect(() => expand("echo !tar:9")).toThrow("bad word specifier");
  });

  it(":p shows the command without running it", () => {
    const sh = new ShellSession(new VirtualFileSystem());
    sh.execute("touch made");
    sh.execute("rm made");
    expect(sh.execute("!touch:p")).toMatchObject({ echo: "touch made", lines: [] });
    expect(sh.pathExists("made")).toBe(false);
    expect(sh.commandHistory).toEqual(["touch made", "rm made", "touch made"]);
  });
});

describe("what is remembered", () => {
  const keep = (control: string, line: string, ignore = "") => remembered(["ls", "pwd"], line, { control, ignore });

  it("follows HISTCONTROL and HISTIGNORE", () => {
    expect(keep("", "pwd")).toEqual(["ls", "pwd", "pwd"]);
    expect(keep("ignoredups", "pwd")).toEqual(["ls", "pwd"]);
    expect(keep("ignorespace", " secret")).toEqual(["ls", "pwd"]);
    expect(keep("ignoreboth", " secret")).toEqual(["ls", "pwd"]);
    expect(keep("erasedups", "ls")).toEqual(["pwd", "ls"]);
    expect(keep("", "history 3", "history*:clear")).toEqual(["ls", "pwd"]);
  });

  it("history -d and -c forget lines, and HISTSIZE limits them", () => {
    const sh = new ShellSession(new VirtualFileSystem());
    const text = (line: string) => sh.execute(line).lines.map((l) => l.content).join("\n");
    for (const n of [1, 2, 3, 4]) sh.execute(`echo ${n}`);
    text("history -d 2");
    expect(sh.commandHistory).toEqual(["echo 1", "echo 3", "echo 4", "history -d 2"]);
    text("history -d 1-2");
    expect(sh.commandHistory).toEqual(["echo 4", "history -d 2", "history -d 1-2"]);
    expect(text("history -d 50")).toBe("bash: history: 50: history position out of range");
    text("HISTSIZE=2");
    text("pwd");
    expect(sh.commandHistory).toHaveLength(2);
    text("history -c");
    expect(sh.commandHistory).toEqual([]);
  });
});
