import { describe, it, expect, beforeEach } from "vitest";
import { ShellSession } from "./ShellSession";
import { VirtualFileSystem, HOME } from "./vfs";

let sh: ShellSession;

/** Joined stdout+stderr text of a command, the way the pane renders it. */
const run = (cmd: string): string =>
  sh.execute(cmd).lines.map((l) => l.content).join("\n");

/** Only the lines the engine classified as errors. */
const errors = (cmd: string): string =>
  sh
    .execute(cmd)
    .lines.filter((l) => l.type === "error")
    .map((l) => l.content)
    .join("\n");

const read = (path: string) => sh.getFile(path)?.content;

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

/**
 * Regression suite for issue #1 ("echo does not create files"). Output
 * redirection must write through to the file system, not just print.
 */
describe("issue #1 — output redirection creates files", () => {
  it("echo > file creates the file with the text", () => {
    expect(run("echo hello > out.txt")).toBe("");
    expect(read(`${HOME}/out.txt`)).toBe("hello\n");
  });

  it("the file is visible to ls and cat afterwards", () => {
    run("echo hello > out.txt");
    expect(run("ls")).toContain("out.txt");
    expect(run("cat out.txt")).toBe("hello");
  });

  it(">> appends instead of truncating", () => {
    run("echo one > out.txt");
    run("echo two >> out.txt");
    expect(read(`${HOME}/out.txt`)).toBe("one\ntwo\n");
  });

  it("> truncates an existing file", () => {
    run("echo one > out.txt");
    run("echo two > out.txt");
    expect(read(`${HOME}/out.txt`)).toBe("two\n");
  });

  it("redirection works with a quoted string", () => {
    run('echo "hello world" > out.txt');
    expect(read(`${HOME}/out.txt`)).toBe("hello world\n");
  });

  it("redirection resolves relative and absolute paths", () => {
    run("echo x > Documents/rel.txt");
    run(`echo y > ${HOME}/abs.txt`);
    expect(read(`${HOME}/Documents/rel.txt`)).toBe("x\n");
    expect(read(`${HOME}/abs.txt`)).toBe("y\n");
  });

  it("redirects the output of a pipeline, not just of echo", () => {
    run("cat Documents/todo.txt | sort > sorted.txt");
    expect(read(`${HOME}/sorted.txt`)).toBe(
      "buy milk\nread a book\nwrite code\nwrite code\n"
    );
  });

  it("/dev/null discards without creating a file", () => {
    run("echo noise > /dev/null");
    expect(sh.vfs.serialize()).not.toContain("\"noise");
    expect(sh.getFile("/dev/null")?.content).toBe("");
  });
});

describe("navigation", () => {
  it("starts in the home directory", () => {
    expect(run("pwd")).toBe(HOME);
  });

  it("cd moves and updates PWD", () => {
    run("cd /tmp");
    expect(run("pwd")).toBe("/tmp");
    expect(run("echo $PWD")).toBe("/tmp");
  });

  it("cd .. climbs one level", () => {
    run("cd /home/user/Documents");
    run("cd ..");
    expect(run("pwd")).toBe(HOME);
  });

  it("cd with no argument returns home", () => {
    run("cd /tmp");
    run("cd");
    expect(run("pwd")).toBe(HOME);
  });

  it("cd - returns to the previous directory", () => {
    run("cd /tmp");
    run("cd /etc");
    run("cd -");
    expect(run("pwd")).toBe("/tmp");
  });

  it("cd into a missing directory errors and leaves cwd alone", () => {
    expect(errors("cd /nope")).toMatch(/no such file or directory/i);
    expect(run("pwd")).toBe(HOME);
  });

  it("resolvePath normalizes ., .. and ~", () => {
    expect(sh.resolvePath("~/Documents")).toBe(`${HOME}/Documents`);
    expect(sh.resolvePath("./a/../b")).toBe(`${HOME}/b`);
    expect(sh.resolvePath("/a/b/../..")).toBe("/");
  });
});

describe("pipelines", () => {
  it("pipes stdout into the next stage", () => {
    expect(run("cat Documents/todo.txt | wc -l").trim()).toBe("4");
  });

  it("chains three stages", () => {
    expect(run("cat Documents/todo.txt | sort | uniq -c")).toContain(
      "2 write code"
    );
  });

  it("grep filters piped input", () => {
    expect(run("cat Documents/todo.txt | grep milk")).toBe("buy milk");
  });

  it("head limits piped input", () => {
    expect(run("cat Documents/todo.txt | head -1")).toBe("buy milk");
  });
});

describe("input redirection", () => {
  it("< feeds a file as stdin", () => {
    expect(run("wc -l < Documents/todo.txt").trim()).toBe("4");
  });

  it("< on a missing file errors", () => {
    expect(errors("wc -l < ghost.txt")).toMatch(/No such file or directory/);
  });

  it("< on a directory errors", () => {
    expect(errors("wc -l < Documents")).toMatch(/Is a directory/);
  });
});

describe("stderr redirection", () => {
  it("2> captures stderr into a file", () => {
    run("cat ghost.txt 2> err.txt");
    expect(read(`${HOME}/err.txt`)).toMatch(/No such file or directory/);
  });

  it("2> leaves stdout on screen", () => {
    expect(run("echo visible 2> err.txt")).toBe("visible");
  });

  it("&> captures stdout and stderr together", () => {
    run("cat ghost.txt &> both.txt");
    expect(read(`${HOME}/both.txt`)).toMatch(/No such file or directory/);
  });

  it("&> keeps stderr when the command also prints to stdout", () => {
    run("cat welcome.txt ghost.txt &> both.txt");
    const both = read(`${HOME}/both.txt`) ?? "";
    expect(both).toMatch(/No such file or directory/);
    expect(both).toMatch(/Welcome to the Linux Terminal Playground/);
  });

  it("2> belongs to the command it is written on; a group covers them all", () => {
    expect(errors("cat ghost1.txt | cat ghost2.txt 2> err.txt")).toMatch(/ghost1\.txt/);
    expect(read(`${HOME}/err.txt`)).toBe("cat: ghost2.txt: No such file or directory\n");
    expect(errors("{ cat ghost1.txt | cat ghost2.txt; } 2> err.txt")).toBe("");
    expect(read(`${HOME}/err.txt`)).toMatch(/ghost1\.txt[^]*ghost2\.txt/);
  });

  it("2>&1 folds stderr into the redirected stdout", () => {
    run("cat ghost.txt > merged.txt 2>&1");
    expect(read(`${HOME}/merged.txt`)).toMatch(/No such file or directory/);
  });
});

describe("connectors and exit status", () => {
  it("&& runs the second command only on success", () => {
    expect(run("mkdir made && echo ok")).toContain("ok");
    expect(sh.isDirectory("made")).toBe(true);
  });

  it("&& short-circuits after a failure", () => {
    expect(run("cd /nope && echo ok")).not.toContain("ok");
  });

  it("|| runs the second command only on failure", () => {
    expect(run("cd /nope || echo recovered")).toContain("recovered");
  });

  it("; runs both regardless", () => {
    expect(run("echo a ; echo b")).toBe("a\nb");
  });

  it("$? reports the previous exit status", () => {
    run("echo ok");
    expect(run("echo $?")).toBe("0");
    run("cd /nope");
    expect(run("echo $?")).toBe("1");
  });
});

describe("expansion", () => {
  it("expands environment variables", () => {
    expect(run("echo $HOME")).toBe(HOME);
    expect(run("echo ${USER}")).toBe("user");
  });

  it("expands an unset variable to the empty string", () => {
    expect(run("echo [$NOPE]")).toBe("[]");
  });

  it("does not expand inside single quotes", () => {
    expect(run("echo '$HOME'")).toBe("$HOME");
  });

  it("expands inside double quotes", () => {
    expect(run('echo "$HOME"')).toBe(HOME);
  });

  it("expands braces", () => {
    expect(run("echo file{1..3}.txt")).toBe("file1.txt file2.txt file3.txt");
  });

  it("globs against the file system", () => {
    run("touch a.log b.log c.txt");
    expect(run("ls *.log")).toContain("a.log");
    expect(run("ls *.log")).not.toContain("c.txt");
  });

  it("substitutes a command", () => {
    expect(run("echo $(pwd)")).toBe(HOME);
  });

  it("exports and reads a variable back", () => {
    run("export GREETING=hola");
    expect(run("echo $GREETING")).toBe("hola");
  });
});

describe("aliases", () => {
  it("defines and resolves an alias", () => {
    run("alias ll='ls -la'");
    expect(run("ll")).toContain("welcome.txt");
  });
});

describe("file commands", () => {
  it("mkdir -p creates a nested tree", () => {
    run("mkdir -p a/b/c");
    expect(sh.isDirectory("a/b/c")).toBe(true);
  });

  it("touch creates several empty files", () => {
    run("touch one.txt two.txt");
    expect(read(`${HOME}/one.txt`)).toBe("");
    expect(read(`${HOME}/two.txt`)).toBe("");
  });

  it("rm deletes a file", () => {
    run("touch gone.txt");
    run("rm gone.txt");
    expect(sh.pathExists("gone.txt")).toBe(false);
  });

  it("rm refuses a directory without -r", () => {
    expect(errors("rm Documents")).toMatch(/directory/i);
    expect(sh.isDirectory("Documents")).toBe(true);
  });

  it("rm -r deletes a directory tree", () => {
    run("mkdir -p tree/inner");
    run("rm -r tree");
    expect(sh.pathExists("tree")).toBe(false);
  });

  it("cp duplicates a file", () => {
    run("echo data > src.txt");
    run("cp src.txt copy.txt");
    expect(read(`${HOME}/copy.txt`)).toBe("data\n");
    expect(read(`${HOME}/src.txt`)).toBe("data\n");
  });

  it("mv renames a file", () => {
    run("echo data > src.txt");
    run("mv src.txt renamed.txt");
    expect(read(`${HOME}/renamed.txt`)).toBe("data\n");
    expect(sh.pathExists("src.txt")).toBe(false);
  });

  it("cat on a missing file errors", () => {
    expect(errors("cat ghost.txt")).toMatch(/No such file or directory/);
  });
});

describe("errors", () => {
  it("reports an unknown command", () => {
    expect(errors("definitelynotacommand")).toMatch(/command not found/);
  });

  it("reports a syntax error for a pipe with nothing before it", () => {
    expect(errors("| ls")).toBe("bash: syntax error near unexpected token `|'");
    expect(run("echo $?")).toBe("2");
  });

  it("ignores an empty line", () => {
    expect(sh.execute("   ").lines).toHaveLength(0);
  });

  it("ignores a comment line", () => {
    expect(sh.execute("# just a note").lines).toHaveLength(0);
  });
});

describe("history", () => {
  it("records executed commands", () => {
    run("echo one");
    run("echo two");
    expect(sh.commandHistory).toEqual(["echo one", "echo two"]);
  });

  it("!! re-runs the previous command", () => {
    run("echo repeat");
    expect(run("!!")).toBe("repeat");
  });
});

describe("session state sharing", () => {
  it("two sessions on one file system see each other's writes", () => {
    const vfs = new VirtualFileSystem();
    const a = new ShellSession(vfs);
    const b = new ShellSession(vfs);
    a.execute("echo shared > shared.txt");
    expect(b.getFile(`${HOME}/shared.txt`)?.content).toBe("shared\n");
  });

  it("each session keeps its own cwd", () => {
    const vfs = new VirtualFileSystem();
    const a = new ShellSession(vfs);
    const b = new ShellSession(vfs);
    a.execute("cd /tmp");
    expect(a.currentPath).toBe("/tmp");
    expect(b.currentPath).toBe(HOME);
  });
});
