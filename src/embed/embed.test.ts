import type { CommandHandler } from "../../package";
import type { LiveStep } from "@/lib/repl";
import { ShellSession } from "@/lib/ShellSession";
import { afterEach, describe, expect, it } from "vitest";
// Vitest gets stuck when two dynamic imports begin at once in modules that import each other. Browsers do not.
import "@/lib/KubernetesSession";
import { HOME, VirtualFileSystem } from "@/lib/vfs";
import { installCommands } from "./commands";
import { Computer, COMPUTERS } from "./environments";
import { placeFiles } from "./files";
import { defineCommand, definitions } from "./registry";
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
  const computer = async (env: keyof typeof COMPUTERS) => {
    const c = await COMPUTERS[env]();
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

describe("a command of the page", () => {
  afterEach(() => definitions.clear());

  const shell = (commands: Record<string, CommandHandler>) => {
    for (const [name, handler] of Object.entries(commands)) defineCommand(name, handler, { description: "Mine" });
    const vfs = new VirtualFileSystem();
    installCommands(vfs, definitions.values());
    return new ShellSession(vfs);
  };

  /** Run a line to its end, answering what it asks. */
  const run = async (sh: ShellSession, input: string, ...answers: (string | null)[]) => {
    const first = sh.execute(input);
    const lines = [...first.lines];
    let step: LiveStep = { ...first, next: first.stream?.delay ?? null, done: !first.stream };
    while (!step.done) {
      if (step.until) await step.until;
      else if (step.next) await new Promise((done) => setTimeout(done, step.next!));
      step = first.stream!.tick(step.ask ? answers.shift() : undefined);
      lines.push(...step.lines);
    }
    return { text: lines.map((l) => l.content + (l.partial ? "" : "\n")).join(""), code: step.code };
  };

  it("prints what it returns, with its arguments", async () => {
    const sh = shell({ hello: ([who = "you"]) => `Hello, ${who}` });
    expect(await run(sh, "hello")).toEqual({ text: "Hello, you\n", code: 0 });
    expect(await run(sh, "hello 'big world' | tr a-z A-Z")).toEqual({ text: "HELLO, BIG WORLD\n", code: 0 });
    expect((await run(sh, "for i in 1 2; do hello $i; done > out; cat out")).text).toBe("Hello, 1\nHello, 2\n");
  });

  it("is a program like any other", async () => {
    const sh = shell({ acme: () => "", git: () => "mine" });
    expect((await run(sh, "which acme")).text).toBe("/usr/local/bin/acme\n");
    expect((await run(sh, "acme --help; help acme")).text).toBe("acme: mine\n");
    expect(sh.complete("acm").options).toEqual(["acme"]);
    expect((await run(sh, "git status")).text).toBe("mine\n");
  });

  it("fails with a number or an error", async () => {
    const sh = shell({
      two: () => 2,
      broken: () => {
        throw new Error("no project here");
      },
      late: async () => {
        throw new Error("no network");
      },
    });
    expect(await run(sh, "two")).toEqual({ text: "", code: 2 });
    expect(await run(sh, "broken || echo again")).toEqual({ text: "broken: no project here\nagain\n", code: 0 });
    expect(await run(sh, "late 2>/dev/null")).toEqual({ text: "", code: 1 });
  });

  it("can take its time, ask, and use the files", async () => {
    const sh = shell({
      init: async (_, t) => {
        t.write("Working");
        await t.sleep(5);
        t.print("... done");
        const name = await t.ask("Name: ");
        if (name === null) return 1;
        await new Promise((done) => setTimeout(done, 5));
        t.writeFile("acme.json", name);
        return `${t.cwd} ${t.env.USER} ${t.readFile("acme.json")} ${t.readFile("nothing")}`;
      },
      count: async (_, t) => String(t.stdin?.length),
    });
    expect(await run(sh, "init", "shop")).toEqual({ text: "Working... done\n/home/user user shop null\n", code: 0 });
    expect((await run(sh, "init", null)).code).toBe(1);
    expect((await run(sh, "cat acme.json | count")).text).toBe("4\n");
    expect((await run(sh, "echo $(count < acme.json)")).text).toBe("4\n");
  });

  it("stops with Ctrl+C, and what it says after that is not heard", async () => {
    let go = () => {};
    const sh = shell({
      forever: async (_, t) => {
        t.print("one");
        await new Promise<void>((done) => (go = done));
        t.print("two");
      },
    });
    const { stream } = sh.execute("forever");
    expect(stream!.interrupt().map((l) => l.content).join()).not.toContain("two");
    go();
    await new Promise((done) => setTimeout(done));
    expect((await run(sh, "echo $?")).text).toBe("130\n");
  });

  it("needs a name that the shell leaves free", () => {
    for (const name of ["a b", "../x", "", "-x", "echo", "if"]) expect(() => defineCommand(name, () => "")).toThrow(TypeError);
  });
});
