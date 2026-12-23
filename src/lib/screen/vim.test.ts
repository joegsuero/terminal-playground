import { describe, expect, it } from "vitest";
import golden from "./fixtures/vim.json";
import { splitKeys } from "./frame";
import { Vim } from "./vim";

const open = (content: string | null = "one two\nthree\n", path = "f.txt", readonly = false) => {
  const files: Record<string, string | null> = { [path]: content };
  const vim = new Vim(path, content, { read: (p) => files[p] ?? null, save: (p, c) => ((files[p] = c), null) }, readonly);
  const type = (keys: string) => {
    for (const k of splitKeys(keys)) {
      vim.key(k);
      vim.frame(10, 60);
    }
    // eslint-disable-next-line no-control-regex
    return vim.frame(10, 60).lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").trimEnd());
  };
  return { vim, files, type, bottom: (keys = "") => type(keys)[9] };
};

/**
 * What the real vim 9.1 did with the same keys (`vim -u NONE -N -s keys`):
 * where the cursor ended, and the text. A number stands for that line of the
 * original.
 */
describe("the same keys do what they do in vim", () => {
  it.each(golden.cases as [string, string, (string | number)[]][])("%j", (keys, position, expected) => {
    const { vim, type } = open(golden.text.join("\n") + "\n");
    type(keys);
    vim.key("\x1b");
    expect(vim.lines).toEqual(expected.map((l) => (typeof l === "number" ? golden.text[l] : l)));
    expect(`${vim.row + 1},${vim.col + 1}`).toBe(position);
  });
});

describe("undo", () => {
  it("takes back one change at a time, and Ctrl+R does it again", () => {
    const { vim, type } = open("a b c d\n");
    type("dw.");
    expect(vim.lines).toEqual(["c d"]);
    type("u");
    expect(vim.lines).toEqual(["b c d"]);
    type("u\x12\x12");
    expect(vim.lines).toEqual(["c d"]);
    expect(vim.dirty).toBe(true);
    type("uu");
    expect(vim.dirty).toBe(false);
  });

  it("everything typed in one go is one change", () => {
    const { vim, type } = open("x\n");
    type("Ohello");
    vim.key("\r");
    type("world");
    vim.key("\x1b");
    expect(vim.lines).toEqual(["hello", "world", "x"]);
    type("u");
    expect(vim.lines).toEqual(["x"]);
  });
});

describe("saving and leaving", () => {
  it(":w writes, :q refuses to lose changes and :q! does not mind", () => {
    const { vim, files, type, bottom } = open();
    type("x");
    expect(bottom(":q\r")).toContain("E37: No write since last change (add ! to override)");
    expect(bottom(":w\r")).toContain('"f.txt" 2L, 13B written');
    expect(files["f.txt"]).toBe("ne two\nthree\n");
    type("x:q!\r");
    expect(vim.closed).toBe(0);
    expect(files["f.txt"]).toBe("ne two\nthree\n");
  });

  it("ZZ saves and leaves", () => {
    const { vim, files, type } = open();
    type("ddZZ");
    expect(vim.closed).toBe(0);
    expect(files["f.txt"]).toBe("three\n");
  });

  it("says what a new, an existing and a read-only file are", () => {
    expect(open(null).bottom()).toContain('"f.txt" [New]');
    expect(open().bottom()).toContain('"f.txt" 2L, 14B');
    const r = open("a\n", "f.txt", true);
    expect(r.bottom()).toContain("[readonly]");
    expect(r.bottom("x:w\r")).toContain("E45: 'readonly' option is set (add ! to override)");
  });

  it("a wrong command says so, and Ctrl+C tells how to leave", () => {
    const { bottom } = open();
    expect(bottom(":foo\r")).toContain("E492: Not an editor command: foo");
    expect(bottom("\x03")).toContain("Type  :qa  and press <Enter> to exit Vim");
  });
});

describe("the screen", () => {
  it("shows the mode, the keys of a half-typed command and the position", () => {
    const { vim, bottom, type } = open();
    expect(bottom("i")).toContain("-- INSERT --");
    vim.key("\x1b");
    expect(bottom("V")).toContain("-- VISUAL LINE --");
    vim.key("\x1b");
    expect(bottom("2d")).toMatch(/2d +1,1 +All$/);
    vim.key("\x1b");
    expect(type("")[2]).toBe("~");
    expect(type(":set number\r")[0]).toBe("  1 one two");
  });

  it("folds long lines and keeps the cursor in view", () => {
    const { vim, type } = open("a".repeat(100) + "\n" + Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n") + "\n");
    expect(type("")[1]).toBe("a".repeat(40));
    vim.key("$");
    expect(vim.frame(10, 60).cursor).toEqual([1, 39]);
    expect(type("G")[8]).toBe("line 29");
  });

  it("types in the style of the file: indents, and spaces for yaml", () => {
    const { vim, type } = open("a:\n", "x.yaml");
    type("A");
    vim.key("\r");
    type("b: 1");
    vim.key("\r");
    vim.key("\t");
    type("c: 2");
    vim.key("\x1b");
    expect(vim.lines).toEqual(["a:", "  b: 1", "    c: 2"]);
  });

  it(":help opens a page and :q comes back", () => {
    const { vim, type } = open();
    expect(type(":help\r")[0]).toContain("*help.txt*");
    type(":q\r");
    expect(vim.lines[0]).toBe("one two");
    expect(vim.closed).toBeUndefined();
    expect(vim.dirty).toBe(false);
  });
});
