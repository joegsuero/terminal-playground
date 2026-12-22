import { beforeEach, describe, expect, it } from "vitest";
import { fromBytes, toBytes } from "@/lib/bytes";
import { ShellSession } from "@/lib/ShellSession";
import { VirtualFileSystem } from "@/lib/vfs";

let sh: ShellSession;
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

it("any bytes survive being kept as text", () => {
  const all = Uint8Array.from({ length: 600 }, (_, i) => (i * 7) % 256);
  expect(toBytes(fromBytes(all))).toEqual(all);
  expect(fromBytes(toBytes("ñ 漢 🎉"))).toBe("ñ 漢 🎉");
  const saved = JSON.parse(JSON.stringify(fromBytes(all)));
  expect(toBytes(saved)).toEqual(all);
});

describe("xxd and hexdump", () => {
  beforeEach(() => void run("printf 'hello world, this is xxd\\n\\x00\\x01' > f"));

  it("show bytes and text side by side", () => {
    expect(run("xxd f")).toBe("00000000: 6865 6c6c 6f20 776f 726c 642c 2074 6869  hello world, thi\n00000010: 7320 6973 2078 7864 0a00 01              s is xxd...");
    expect(run("xxd -c 8 -g 1 -s 8 -l 9 f")).toBe("00000008: 72 6c 64 2c 20 74 68 69  rld, thi\n00000010: 73                       s");
    expect(run("hexdump -C f")).toBe("00000000  68 65 6c 6c 6f 20 77 6f  72 6c 64 2c 20 74 68 69  |hello world, thi|\n00000010  73 20 69 73 20 78 78 64  0a 00 01                 |s is xxd...|\n0000001b");
    expect(run("head -c4 f | hexdump")).toBe(`0000000 6568 6c6c${" ".repeat(30)}\n0000004`);
  });

  it("turn hexadecimal into bytes", () => {
    expect(run("xxd f | xxd -r | cmp - f && echo same")).toBe("same");
    expect(run("xxd -p f | xxd -r -p | cmp - f && echo same")).toBe("same");
    expect(run("xxd f | sed 's/6865 6c6c/4845 4c4c/' | xxd -r | head -c5")).toBe("HELLO".slice(0, 4) + "o");
    expect(run("printf hi | xxd -i -; printf hi > a.b; xxd -i a.b")).toBe("  0x68, 0x69\nunsigned char a_b[] = {\n  0x68, 0x69\n};\nunsigned int a_b_len = 2;");
  });
});

it("dos2unix and unix2dos change the line endings", () => {
  run("printf 'a\\r\\nb\\r\\n' > w");
  expect(run("cat -A w; file w")).toBe("a^M$\nb^M$\nw: ASCII text, with CRLF line terminators");
  expect(run("dos2unix w; cat -A w")).toBe("dos2unix: converting file w to Unix format...\na$\nb$");
  expect(run("unix2dos -q w; wc -c w")).toBe("6 w");
});

it("tar squeezes with bzip2 and xz, and works out which one when reading", () => {
  for (const [flag, ending, kind] of [["j", "bz2", "bzip2"], ["J", "xz", "XZ"], ["a", "xz", "XZ"]]) {
    run(`rm -rf out; mkdir out; tar c${flag}f n.tar.${ending} notes.md`);
    expect(run(`file n.tar.${ending}`)).toContain(`${kind} compressed data`);
    expect(run(`tar xf n.tar.${ending} -C out; diff out/notes.md notes.md && echo same`)).toBe("same");
  }
});

it("zless opens a compressed file", () => {
  run("gzip -k notes.md");
  expect(run("zless notes.md.gz | head -1")).toBe("# Notes");
});
