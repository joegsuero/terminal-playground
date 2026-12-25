import { afterEach, describe, expect, it } from "vitest";
// Vitest gets stuck when two dynamic imports begin at once in modules that import each other. Browsers do not.
import "@/lib/KubernetesSession";
import { HOME, VirtualFileSystem } from "@/lib/vfs";
import { Computer, openComputer } from "./environments";
import { placeFiles } from "./files";
import { readAddress, typedLines } from "./url";

describe("the address of an embed", () => {
  it("opens an empty Linux terminal by itself", () => {
    expect(readAddress("")).toEqual({ env: "linux", theme: "dark", files: [], run: "" });
  });

  it("chooses the terminal, its files, what it runs and its colours", () => {
    expect(readAddress("?env=git&file=notes.txt:one:two%0A&file=src/&run=git+init&run=git+status&theme=light")).toEqual({
      env: "git",
      theme: "light",
      files: [["notes.txt", "one:two\n"], ["src/", ""]],
      run: "git init\ngit status",
    });
  });

  it("reads the same after a #, which wins", () => {
    expect(readAddress("?env=linux&file=a:1", "#env=docker&file=b:2")).toMatchObject({ env: "docker", files: [["a", "1"], ["b", "2"]] });
  });

  it("says what is wrong to whoever wrote it", () => {
    expect(readAddress("?env=mysql")).toEqual({ problem: 'There is no terminal called "mysql". Use linux, docker, git, kubernetes or sql.' });
    expect(readAddress("?env=constructor")).toHaveProperty("problem");
    expect(readAddress("?theme=pink")).toEqual({ problem: 'There is no theme called "pink". Use light, dark or auto.' });
    expect(readAddress("?file=notes.txt")).toHaveProperty("problem");
    expect(readAddress("?file=:x")).toHaveProperty("problem");
  });

  it("types text and nothing else", () => {
    expect(typedLines("")).toBe("");
    expect(typedLines("\n")).toBe("");
    expect(typedLines("ls\r\npwd\n")).toBe("ls\rpwd\r");
    // Neither Ctrl+C, nor Tab, nor an escape code.
    expect(typedLines("a\x03b\tc\x1b[A")).toBe("a b c [A\r");
  });
});

describe("the files of an embed", () => {
  const placed = (...files: [string, string][]) => {
    const vfs = new VirtualFileSystem();
    placeFiles(vfs, HOME, files);
    return vfs;
  };
  const names = (vfs: VirtualFileSystem, folder = HOME) => vfs.list(folder).map((f) => f.name).filter((n) => !n.startsWith(".")).sort();

  it("keeps those of the playground when there are none", () => {
    expect(names(placed())).toContain("welcome.txt");
  });

  it("takes their place when there are", () => {
    const vfs = placed(["notes.txt", "hello"], ["src/app/main.js", "1"], ["empty/", ""], ["~/b", "2"], ["/etc/motd", "3"]);
    expect(names(vfs)).toEqual(["b", "empty", "notes.txt", "src"]);
    expect(vfs.stat(`${HOME}/src/app/main.js`)?.content).toBe("1");
    expect(vfs.stat("/etc/motd")?.content).toBe("3");
  });

  it("can run a script", () => {
    const vfs = placed(["run.sh", "#!/bin/bash\necho hi\n"], ["notes.txt", "hello"]);
    expect(vfs.stat(`${HOME}/run.sh`)?.permissions).toBe("-rwxr-xr-x");
    expect(vfs.stat(`${HOME}/notes.txt`)?.permissions).toBe("-rw-r--r--");
  });

  it("does not mind a path that makes no sense", () => {
    const vfs = placed(["a", "x"], ["a/b", "y"], ["../../../../up", "z"], ["__proto__", "p"], ["/", "r"], ["..", "d"], ["/etc", "e"]);
    expect(names(vfs)).toEqual(["__proto__", "a"]);
    expect(vfs.stat("/up")?.content).toBe("z");
    expect(vfs.isDir("/etc")).toBe(true);
  });
});

describe("the computer of an embed", () => {
  const open: Computer[] = [];
  const computer = async (env: Parameters<typeof openComputer>[0]) => {
    const c = await openComputer(env);
    open.push(c);
    return c;
  };
  afterEach(() => open.splice(0).forEach((c) => c.close()));

  it.each(["linux", "git", "docker", "kubernetes"] as const)("%s opens where its files are, and two do not mix", async (env) => {
    const [one, two] = [await computer(env), await computer(env)];
    placeFiles(one.vfs, one.folder, [["mine.txt", "1"]]);
    const text = (c: Computer) => c.createSession().execute("ls").lines.map((l) => l.content).join("\n");
    expect(text(one)).toBe("mine.txt");
    expect(text(two)).not.toContain("mine.txt");
  });

  it("says nothing of panes, for there are none", async () => {
    const { createSession } = await computer("linux");
    const session = createSession();
    const help = () => session.execute("help").lines.map((l) => l.content).join("\n");
    expect(help()).toContain("Ctrl+B");
    session.panes = false;
    expect(help()).not.toContain("Ctrl+B");
    expect(session.execute("cat welcome.txt").lines.map((l) => l.content).join("\n")).toContain("Try: ls, cat welcome.txt or help");
  });
});
