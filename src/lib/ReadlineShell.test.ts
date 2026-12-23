import { describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { ReadlineShell } from "./ReadlineShell";
import { ShellSession } from "./ShellSession";
import { ProcessIO, Running, settled } from "./process";
import { VirtualFileSystem } from "./vfs";

/** Just enough of a terminal to see what the user would see. */
class Screen {
  cells: string[][] = [[]];
  rows = 10;
  row = 0;
  col = 0;
  private listener: (data: string) => void = () => {};

  /** The screen below a full-screen program. */
  private below: { cells: string[][]; row: number; col: number } | null = null;
  private resized: () => void = () => {};

  constructor(public cols: number) {}

  onResize(listener: () => void) {
    this.resized = listener;
    return { dispose: () => {} };
  }

  resize(cols: number) {
    this.cols = cols;
    this.resized();
  }

  onData(listener: (data: string) => void) {
    this.listener = listener;
    return { dispose: () => {} };
  }

  focus() {}

  type(keys: string) {
    // One key per event, as a keyboard sends them.
    // eslint-disable-next-line no-control-regex
    for (const key of keys.match(/\x1b\[[0-9;]*[A-Za-z~]|\x1b[^[]|[^]/g) ?? []) this.listener(key);
  }

  write(data: string) {
    // eslint-disable-next-line no-control-regex
    for (const token of data.match(/\x1b\[[0-9;?]*[A-Za-z]|[^]/g) ?? []) {
      // eslint-disable-next-line no-control-regex
      const escape = token.match(/^\x1b\[(\d*)[0-9;?]*([A-Za-z])$/);
      if (!escape) {
        if (token === "\r") this.col = 0;
        else if (token === "\n") this.row++;
        else {
          if (this.col === this.cols) {
            this.row++;
            this.col = 0;
          }
          (this.cells[this.row] ??= [])[this.col++] = token;
        }
        this.cells[this.row] ??= [];
        continue;
      }
      if (token === "\x1b[?1049h") {
        this.below = { cells: this.cells, row: this.row, col: this.col };
        this.cells = [[]];
      }
      if (token === "\x1b[?1049l") Object.assign(this, this.below);
      const n = Number(escape[1] || 1);
      if (escape[2] === "A") this.row = Math.max(0, this.row - n);
      if (escape[2] === "B") this.row = Math.min(this.cells.length - 1, this.row + n);
      if (escape[2] === "C") this.col = Math.min(this.cols - 1, this.col + n);
      if (escape[2] === "D") this.col = Math.max(0, this.col - n);
      if (escape[2] === "H") {
        const [, row = 1, col = 1] = (token.match(/(\d+);(\d+)/) ?? []).map(Number);
        this.row = row - 1;
        this.col = col - 1;
        while (this.cells.length <= this.row) this.cells.push([]);
      }
      if (escape[2] === "K") this.cells[this.row].length = Math.min(this.cells[this.row].length, this.col);
      if (escape[2] === "J" && escape[1] === "2") this.cells = [[]];
      else if (escape[2] === "J") {
        this.cells.length = this.row + 1;
        this.cells[this.row].length = Math.min(this.cells[this.row].length, this.col);
      }
    }
  }

  get text() {
    return this.cells.map((r) => Array.from(r, (c) => c ?? " ").join("").trimEnd());
  }
}

const open = (cols: number) => {
  const screen = new Screen(cols);
  const session = new ShellSession(new VirtualFileSystem());
  session.prompt = () => "\x1b[1mme\x1b[0m$ ";
  const shell = new ReadlineShell(screen as unknown as Terminal, session, { onExit: () => {}, onUpdate: () => {} });
  shell.start(false);
  return { screen, session, shell };
};

const LEFT = "\x1b[D";
/** The row with the cursor, and where in it. */
const line = ({ screen }: { screen: Screen }) => screen.text[screen.row];

describe("the input line", () => {
  it("wraps without repeating the prompt", () => {
    const { screen } = open(20);
    screen.type("echo aaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(screen.text).toEqual(["me$ echo aaaaaaaaaaa", "aaaaaaaaaaaaaa"]);
  });

  it("puts the cursor on the next row when a row is exactly full", () => {
    const { screen } = open(20);
    screen.type("echo 12345678901");
    expect(screen.text).toEqual(["me$ echo 12345678901", ""]);
    expect([screen.row, screen.col]).toEqual([1, 0]);
  });

  it("edits in the middle of a wrapped line", () => {
    const { screen } = open(20);
    screen.type("echo bbbbbbbbbbbbbbbbbb" + LEFT.repeat(18) + "X");
    expect(screen.text).toEqual(["me$ echo Xbbbbbbbbbb", "bbbbbbbb"]);
    expect([screen.row, screen.col]).toEqual([0, 10]);
  });

  it("clears the rows a shorter line no longer needs", () => {
    const { screen } = open(20);
    screen.type("echo cccccccccccccccccccccccccccc\x15pwd");
    expect(screen.text).toEqual(["me$ pwd"]);
  });

  it("prints output below the whole line, wherever the cursor was", () => {
    const { screen } = open(20);
    screen.type("echo ddddddddddddddddd\x01\r");
    expect(screen.text).toEqual(["me$ echo ddddddddddd", "dddddd", "ddddddddddddddddd", "me$"]);
  });

  it("recalls and searches long commands", () => {
    const { screen } = open(20);
    screen.type("echo eeeeeeeeeeeeeeeee\r");
    screen.type("\x1b[A");
    expect(screen.text.slice(3)).toEqual(["me$ echo eeeeeeeeeee", "eeeeee"]);
    screen.type("\x03\x12ech");
    expect(screen.text.slice(5)).toEqual(["(reverse-i-search)`e", "ch': echo eeeeeeeeee", "eeeeeee"]);
    screen.type("\x07");
    expect(screen.text.slice(5)).toEqual(["me$"]);
  });

  it("counts wide characters as two columns", () => {
    const { screen } = open(10);
    screen.type("日本" + LEFT + "x");
    // The fake screen gives them one cell each; the cursor math is what counts.
    expect(screen.col).toBe(7);
  });
});

describe("editing keys", () => {
  const typed = (keys: string) => {
    const { screen } = open(80);
    screen.type(keys);
    return screen.text[screen.row].slice(4);
  };

  it("move and cut by words", () => {
    expect(typed("one two-three\x1bb\x1bbX")).toBe("one Xtwo-three");
    expect(typed("one two three\x01\x1bf\x1bd")).toBe("one three");
    expect(typed("one two three\x17\x17\x19!")).toBe("one two !");
    expect(typed("one two\x01\x1bu\x1bc")).toBe("ONE Two");
  });

  it("Ctrl+Y brings back what Ctrl+U cut, and Ctrl+_ undoes", () => {
    expect(typed("rm -rf x\x15ls \x19")).toBe("ls rm -rf x");
    expect(typed("abc\x15\x1f")).toBe("abc");
  });

  it("Ctrl+D deletes forward, Ctrl+T swaps", () => {
    expect(typed("abc\x01\x04")).toBe("bc");
    expect(typed("sl\x14")).toBe("ls");
  });

  it("an emoji is one character", () => {
    expect(typed("a👍b" + LEFT + "\x7fc")).toBe("acb");
  });

  it("Alt+. brings the last word of earlier commands", () => {
    const { screen } = open(80);
    screen.type("echo one\recho 'two words'\rls \x1b.");
    expect(line({ screen })).toBe("me$ ls 'two words'");
    screen.type("\x1b.");
    expect(line({ screen })).toBe("me$ ls one");
  });
});

describe("suggestions", () => {
  const withHistory = () => {
    const o = open(80);
    o.screen.type("echo hello there\r");
    return o;
  };

  it("show how the last similar command went on, and are not typed", () => {
    const { screen, session } = withHistory();
    screen.type("ec");
    expect(line({ screen })).toBe("me$ echo hello there");
    expect(screen.col).toBe(6);
    screen.type("\r");
    expect(session.commandHistory).toContain("ec");
  });

  it("leave the screen when the line is run or dropped", () => {
    const { screen } = withHistory();
    screen.type("echo\r");
    expect(screen.text).toContain("me$ echo");
    screen.type("ech\x03");
    expect(screen.text).toContain("me$ ech^C");
  });

  it("are taken whole with the right arrow, or word by word with Alt+F", () => {
    const { screen } = withHistory();
    screen.type("ec\x1bf\x1bf");
    expect(screen.col).toBe("me$ echo hello".length);
    screen.type("\x1b[C");
    expect(screen.col).toBe("me$ echo hello there".length);
  });
});

describe("history", () => {
  it("is there for the next pane, without repeats or lines that start with a space", () => {
    const { screen, session } = open(80);
    screen.type("pwd\rpwd\r whoami\recho a\r");
    expect(session.commandHistory).toEqual(["pwd", "echo a"]);
    expect(new ShellSession(session.vfs).commandHistory).toEqual(["pwd", "echo a"]);
  });

  it("Ctrl+R again goes further back, and says when there is nothing", () => {
    const { screen } = open(80);
    screen.type("echo 1\rls\recho 2\r\x12echo");
    expect(line({ screen })).toBe("(reverse-i-search)`echo': echo 2");
    screen.type("\x12");
    expect(line({ screen })).toBe("(reverse-i-search)`echo': echo 1");
    screen.type("zz");
    expect(line({ screen })).toMatch(/^\(failed reverse-i-search\)`echozz': /);
  });

  it("a key that is not for the search ends it with what it found", () => {
    const { screen } = open(80);
    screen.type("echo 1\r\x12ec\x01X");
    expect(line({ screen })).toBe("me$ Xecho 1");
  });
});

describe("coloured output", () => {
  it("ends its lines once", () => {
    const { screen } = open(80);
    screen.type("echo '{\"a\":[1]}' | jq -c .; echo end\r");
    expect(screen.text.slice(1)).toEqual(['{"a":[1]}', "end", "me$"]);
  });
});

describe("a command that asks for a line", () => {
  it.each(["cat", "read x; echo $x", "read -t 5 x; echo $x"])("%s waits for it as long as it takes", (command) => {
    vi.useFakeTimers();
    try {
      const { screen, session } = open(80);
      screen.type(`clear; ${command}\r`);
      vi.advanceTimersByTime(3000);
      for (const key of "hola") {
        screen.type(key);
        vi.advanceTimersByTime(300);
      }
      screen.type("\r");
      expect(screen.text.slice(0, 2)).toEqual(["hola", "hola"]);
      expect(session.commandHistory).toEqual([`clear; ${command}`]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("paste", () => {
  it("of several lines waits for Enter", () => {
    const { screen, session } = open(80);
    screen.type("\x1b[200~echo a\necho b\n\x1b[201~");
    expect(session.commandHistory).toEqual([]);
    screen.type("\r");
    expect(screen.text.slice(-3)).toEqual(["a", "b", "me$"]);
  });

  it("keeps tabs, for Makefiles and <<-", () => {
    const { screen, session } = open(80);
    screen.type("\x1b[200~cat > a <<-X\n\tone\ttwo\n\tX\x1b[201~");
    expect(screen.text.slice(0, 3)).toEqual(["me$ cat > a <<-X", "    one    two", "    X"]);
    screen.type("\x1b[A\x1b[B\r");
    expect(session.getFile("a")?.content).toBe("one\ttwo\n");
  });
});

describe("completion", () => {
  it("lists in columns and keeps the line", () => {
    const { screen } = open(80);
    screen.type("touch aa ab ac; clear\rcat a\t");
    expect(screen.text).toEqual(["me$ cat a", "aa  ab  ac", "me$ cat a"]);
  });

  it("asks before a long list", () => {
    const { screen } = open(80);
    screen.type("touch f{1..120}; clear\rcat f\t");
    expect(line({ screen })).toBe("Display all 120 possibilities? (y or n)");
    screen.type("n");
    expect(line({ screen })).toBe("me$ cat f");
  });
});

describe("full-screen programs", () => {
  it("get the keys, and give the screen back as it was", () => {
    const { screen, session } = open(40);
    screen.type("echo before\rvim a.txt\r");
    expect(screen.text[0]).toBe("");
    expect(screen.text[1]).toBe("~");
    screen.type("ihola\x1b");
    expect(screen.text[0]).toBe("hola");
    screen.type(":x\r");
    expect(screen.text).toEqual(["me$ echo before", "before", "me$ vim a.txt", "me$"]);
    expect(session.getFile("a.txt")?.content).toBe("hola\n");
  });

  it("are drawn again when the pane changes size", () => {
    const { screen } = open(40);
    screen.type("seq 30 | less\r");
    expect(screen.text[0]).toBe("1");
    screen.resize(20);
    expect(screen.text.slice(0, 2)).toEqual(["1", "2"]);
    screen.type("q");
    expect(screen.text).toEqual(["me$ seq 30 | less", "me$"]);
  });

  it("Ctrl+Z gives the prompt back, and fg the program", () => {
    const { screen } = open(60);
    screen.type("vim a.txt\rihi\x1a");
    expect(screen.text.slice(1)).toEqual(["[1]+  Stopped                 vim a.txt", "me$"]);
    screen.type("fg\r");
    expect(screen.text[0]).toBe("hi");
    screen.type("\x1b:q!\r");
    expect(screen.text.slice(-2)).toEqual(["vim a.txt", "me$"]);
  });

  it("Ctrl+Z also stops an ordinary command", () => {
    const { screen } = open(60);
    screen.type("sleep 50\r\x1a");
    expect(screen.text).toEqual(["me$ sleep 50", "^Z", "[1]+  Stopped                 sleep 50", "me$"]);
    screen.type("kill %1\r");
  });
});

describe("commands that wait for a promise", () => {
  /** A session whose `slow` command waits for `promise`. */
  const open = (promise: Promise<string>, startWith?: string) => {
    class Slow extends ShellSession {
      startWith = startWith;
      protected programCode(name: string) {
        if (name !== "slow") return super.programCode(name);
        return {
          name,
          description: "",
          execute: () => [],
          *run(_args: string[], _session: unknown, io: ProcessIO): Running<number> {
            const text = yield* settled(promise);
            io.write([{ id: "1", type: text === "bad" ? "error" : "output", content: text, timestamp: new Date() }]);
            return text === "bad" ? 1 : 0;
          },
        };
      }
      protected programNames() {
        return ["slow", ...super.programNames()];
      }
    }
    const screen = new Screen(60);
    const reports: [string, boolean][] = [];
    new ReadlineShell(screen as unknown as Terminal, new Slow(new VirtualFileSystem()), { onExit() {}, onUpdate() {}, onCommand: (line, ok) => reports.push([line, ok]) }).start(false);
    const text = () => screen.cells.map((row) => row.join("").trimEnd()).join("\n");
    return { screen, reports, text };
  };
  const turn = () => new Promise((done) => setTimeout(done));

  it("go on when it settles, and say then how it went", async () => {
    let settle: (text: string) => void = () => {};
    const { screen, reports, text } = open(new Promise((done) => (settle = done)));
    screen.type("slow && echo next\r");
    screen.type("echo ahead");
    await turn();
    expect(reports).toEqual([]);
    settle("bad");
    await turn();
    expect(reports).toEqual([["slow && echo next", false]]);
    expect(text()).toContain("bad\nuser@linux-playground:~$ echo ahead");
  });

  it("stop with Ctrl+C", async () => {
    const { screen, text } = open(new Promise(() => {}));
    screen.type("slow\r");
    screen.type("\x03");
    expect(text()).toMatch(/slow\n\^C\n.*\$$/);
  });

  it("work in a pipe, and in the background", async () => {
    const { screen, text } = open(Promise.resolve("good"));
    screen.type("slow | tr o 0\r");
    await turn();
    screen.type("slow > f & wait; cat f\r");
    await new Promise((done) => setTimeout(done, 60));
    expect(text()).toMatch(/g00d\n[^]*\ngood\n/);
  });

  it("can be the first thing a pane does", async () => {
    const { reports, text } = open(Promise.resolve("ready"), "slow");
    await turn();
    expect(text()).toMatch(/^\S+ slow\nready\n\S+$/);
    expect(reports).toEqual([]);
  });
});
