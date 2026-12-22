import { describe, expect, it } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { ReadlineShell } from "./ReadlineShell";
import { ShellSession } from "./ShellSession";
import { VirtualFileSystem } from "./vfs";

/** Just enough of a terminal to see what the user would see. */
class Screen {
  rows: string[][] = [[]];
  row = 0;
  col = 0;
  private listener: (data: string) => void = () => {};

  constructor(public cols: number) {}

  onData(listener: (data: string) => void) {
    this.listener = listener;
    return { dispose: () => {} };
  }

  focus() {}

  type(keys: string) {
    // One key per event, as a keyboard sends them.
    // eslint-disable-next-line no-control-regex
    for (const key of keys.match(/\x1b\[[0-9;]*[A-Za-z~]|[^]/g) ?? []) this.listener(key);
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
          (this.rows[this.row] ??= [])[this.col++] = token;
        }
        this.rows[this.row] ??= [];
        continue;
      }
      const n = Number(escape[1] || 1);
      if (escape[2] === "A") this.row = Math.max(0, this.row - n);
      if (escape[2] === "B") this.row = Math.min(this.rows.length - 1, this.row + n);
      if (escape[2] === "C") this.col = Math.min(this.cols - 1, this.col + n);
      if (escape[2] === "D") this.col = Math.max(0, this.col - n);
      if (escape[2] === "H") this.row = this.col = 0;
      if (escape[2] === "J" && escape[1] === "2") this.rows = [[]];
      else if (escape[2] === "J") {
        this.rows.length = this.row + 1;
        this.rows[this.row].length = Math.min(this.rows[this.row].length, this.col);
      }
    }
  }

  get text() {
    return this.rows.map((r) => Array.from(r, (c) => c ?? " ").join("").trimEnd());
  }
}

const open = (cols: number) => {
  const screen = new Screen(cols);
  const session = new ShellSession(new VirtualFileSystem());
  session.prompt = () => "\x1b[1mme\x1b[0m$ ";
  const shell = new ReadlineShell(screen as unknown as Terminal, session, { onEditor: () => {}, onExit: () => {}, onUpdate: () => {} });
  shell.start(false);
  return { screen, session, shell };
};

const LEFT = "\x1b[D";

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
