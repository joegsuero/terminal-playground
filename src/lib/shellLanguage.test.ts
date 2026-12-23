import type { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReadlineShell } from "./ReadlineShell";
import type { LiveStep } from "./repl";
import { ShellSession } from "./ShellSession";
import { VirtualFileSystem } from "./vfs";

// What a script cannot show: the keyboard, the clock and Ctrl+C.
let sh: ShellSession;
beforeEach(() => {
  vi.useFakeTimers();
  sh = new ShellSession(new VirtualFileSystem());
});
afterEach(() => vi.useRealTimers());

const text = (step: { lines: LiveStep["lines"] }) => step.lines.map((l) => l.content).join("\n");
const run = (line: string) => text(sh.execute(line));

/** The keyboard of a terminal, and everything it printed. */
const terminal = () => {
  let printed = "";
  let listener: (data: string) => void = () => {};
  const screen = {
    cols: 80,
    rows: 24,
    options: {},
    onResize: () => ({ dispose: () => {} }),
    onData: (l: typeof listener) => {
      listener = l;
      return { dispose: () => {} };
    },
    write: (data: string) => void (printed += data),
    focus: () => {},
  };
  sh.prompt = () => "$ ";
  new ReadlineShell(screen as unknown as Terminal, sh, { onExit: () => {}, onUpdate: () => {} }).start(false);
  return {
    type: (keys: string) => {
      for (const key of keys) listener(key);
    },
    /** What was printed since the last call. */
    printed: () => {
      // eslint-disable-next-line no-control-regex
      const out = printed.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");
      printed = "";
      return out;
    },
  };
};

describe("words and files", () => {
  it("a file is read before > empties it", () => {
    expect(run('echo a > f; echo "$(cat f)b" > f; cat f')).toBe("ab");
    expect(run('x=$(echo in) > g; echo "$x"; $nothing > h; ls g h')).toBe("in\ng\nh");
  });

  it("names go by the alphabet, or by their bytes with LC_ALL=C", () => {
    run("mkdir n; cd n; touch b B a A _z");
    expect(run("echo *")).toBe("_z a A b B");
    expect(run("LC_ALL=C ls")).toBe("A\nB\n_z\na\nb");
    expect(run("LC_ALL=C; echo *; ls | LC_ALL=C sort | head -1; [[ -n $LC_ALL ]] && unset LC_ALL; echo *")).toBe("A B _z a b\nA\n_z a A b B");
  });
});

describe("read at the keyboard", () => {
  it("-n takes a key without Enter", () => {
    const t = terminal();
    t.type('read -n 1 -p "sure? " a; echo; echo "[$a]"\r');
    expect(t.printed()).toContain("sure? ");
    t.type("y");
    expect(t.printed()).toContain("[y]");
  });

  it("-t gives up after a while", () => {
    const t = terminal();
    t.type('read -t 2 -p "name: " a; echo "$? [$a]"\r');
    vi.advanceTimersByTime(1500);
    expect(t.printed()).not.toContain("142");
    vi.advanceTimersByTime(600);
    expect(t.printed()).toContain("142 []");
    t.type("echo next\r");
    expect(t.printed()).toContain("next");
  });

  it("-s hides what is typed", () => {
    const t = terminal();
    t.type('read -sp "Password: " a; echo; echo ${#a}\r');
    t.printed();
    t.type("secret");
    expect(t.printed()).not.toContain("secret");
    t.type("\r");
    expect(t.printed()).toContain("6");
  });

  it("select shows a menu and asks until there is a break", () => {
    const t = terminal();
    t.type('select f in one two; do echo "$REPLY: $f"; [ "$f" ] && break; done\r');
    expect(t.printed()).toContain("1) one\n2) two\n#? ");
    t.type("7\r");
    expect(t.printed()).toContain("7: \n#? ");
    t.type("2\r");
    expect(t.printed()).toContain("2: two");
  });
});

describe("signals", () => {
  it("Ctrl+C runs the trap, and the script goes on", () => {
    sh.vfs.writeFile("/home/user/t.sh", "trap 'echo stopping' INT\nsleep 10\necho after\n");
    const t = terminal();
    t.type("bash t.sh\r");
    t.printed();
    t.type("\x03");
    vi.advanceTimersByTime(1);
    expect(t.printed()).toContain("stopping\nafter");
  });

  it("Ctrl+C does nothing when INT is ignored", () => {
    const t = terminal();
    t.type("trap '' INT; sleep 5; echo done\r");
    t.printed();
    t.type("\x03");
    vi.advanceTimersByTime(3000);
    expect(t.printed()).not.toContain("done");
    vi.advanceTimersByTime(2100);
    expect(t.printed()).toContain("done");
  });

  it("Ctrl+C without a trap runs the one for EXIT", () => {
    sh.vfs.writeFile("/home/user/t.sh", "trap 'echo cleaning' EXIT\nsleep 10\necho after\n");
    const t = terminal();
    t.type("bash t.sh\r\x03");
    const out = t.printed();
    expect(out).toContain("cleaning");
    expect(out).not.toContain("after");
  });
});

describe("the prompt", () => {
  it("runs PROMPT_COMMAND before each prompt, and keeps $?", () => {
    run("PROMPT_COMMAND='echo \"<$?>\"'");
    expect(run("false")).toBe("<1>");
    expect(run("echo $?")).toBe("1\n<0>");
    run("unset PROMPT_COMMAND");
    expect(run("true")).toBe("");
  });

  it("disown leaves a job out of the list, and closing the pane does not end it", () => {
    sh.execute("sleep 100 &");
    sh.execute("sleep 200 &");
    sh.execute("disown %1");
    expect(run("jobs")).toMatch(/^\[2\]\+ +Running +sleep 200 &$/);
    const other = new ShellSession(sh.vfs);
    sh.close();
    expect(text(other.execute("pgrep -a sleep"))).toMatch(/^\d+ sleep 100$/);
  });

  it("time says how long it took", () => {
    const first = sh.execute("time sleep 1.5");
    vi.advanceTimersByTime(1500);
    expect(text(first.stream!.tick())).toMatch(/^\nreal\t0m1\.50\ds\nuser\t0m0\.00\ds\nsys\t0m0\.00\ds$/);
    expect(run("time -p true")).toBe("real 0.00\nuser 0.00\nsys 0.00");
  });

  it("pushd, popd and dirs keep a stack of places", () => {
    expect(run("pushd /etc")).toBe("/etc ~");
    expect(run("pushd /var/log")).toBe("/var/log /etc ~");
    expect(run("pushd")).toBe("/etc /var/log ~");
    expect(run("dirs -v")).toBe(" 0  /etc\n 1  /var/log\n 2  ~");
    expect(run("popd; pwd")).toBe("/var/log ~\n/var/log");
    expect(run("popd; popd")).toBe("~\nbash: popd: directory stack empty");
    expect(run("pushd /nope")).toBe("bash: pushd: /nope: No such file or directory");
  });

  it("options that change how files are found", () => {
    run("mkdir -p t/a/b; touch t/x.md t/a/y.md t/a/b/z.md t/.hidden; cd t");
    expect(run("echo **/*.md")).toBe("a/y.md");
    expect(run("shopt -s globstar; echo **/*.md")).toBe("a/b/z.md a/y.md x.md");
    expect(run("shopt -s dotglob; echo *")).toBe(".hidden a x.md");
    expect(run("shopt -s nocaseglob; echo X*")).toBe("x.md");
    expect(run("shopt -s nullglob; echo *.zip")).toBe("");
    expect(run("shopt -s failglob; echo *.zip")).toBe("bash: no match: *.zip");
    run("shopt -s extglob");
    expect(run("echo !(a|.*)")).toBe("x.md");
  });
});
