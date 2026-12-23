import { describe, expect, it } from "vitest";
import golden from "./fixtures/nano.json";
import { splitKeys } from "./frame";
import { Nano } from "./nano";

const open = (content: string | null, columns = 80) => {
  const files: Record<string, string | null> = { "f.txt": content };
  const nano = new Nano("f.txt", content, { read: (p) => files[p] ?? null, save: (p, c) => ((files[p] = c), null) });
  const type = (keys: string) => {
    for (const k of splitKeys(keys)) {
      nano.key(k);
      nano.frame(24, columns);
    }
    // eslint-disable-next-line no-control-regex
    return nano.frame(24, columns).lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").trim());
  };
  return { nano, files, type };
};

/** What the real nano 7.2 left in the file after the same keys. */
describe("the same keys do what they do in nano", () => {
  it.each(golden.cases as [string, string][])("%j", (keys, expected) => {
    const { files, type } = open(golden.text);
    type(keys);
    expect(files["f.txt"]).toBe(expected);
  });
});

describe("the screen", () => {
  it("shows the file, whether it changed, and the keys", () => {
    const { type } = open("a\nb\n");
    let rows = type("");
    expect(rows[0]).toMatch(/^GNU nano 7.2 +f.txt$/);
    expect(rows[21]).toBe("[ Read 2 lines ]");
    expect(rows[22]).toMatch(/^\^G Help +\^O Write Out/);
    rows = type("x");
    expect(rows[0]).toMatch(/Modified$/);
  });

  it("asks before it drops changes, and Ctrl+C goes back", () => {
    const { nano, files, type } = open("a\n");
    expect(type("x\x18")[21]).toBe("Save modified buffer?");
    expect(type("\x03")[21]).toBe("[ Cancelled ]");
    expect(nano.closed).toBeUndefined();
    type("\x18n");
    expect(nano.closed).toBe(0);
    expect(files["f.txt"]).toBe("a\n");
  });

  it("moves only the line with the cursor when it is long", () => {
    const { type } = open("x".repeat(200) + "\nshort\n", 40);
    expect(type("")[1]).toBe("x".repeat(39) + ">");
    expect(type("\x05")[1].length).toBeLessThan(40);
    expect(type("")[2]).toBe("short");
  });
});
