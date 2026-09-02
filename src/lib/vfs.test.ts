import { describe, it, expect, beforeEach } from "vitest";
import { VirtualFileSystem, createInitialData, HOME } from "./vfs";

let fs: VirtualFileSystem;

beforeEach(() => {
  fs = new VirtualFileSystem();
});

describe("initial data", () => {
  it("seeds the standard tree", () => {
    expect(fs.isDir("/")).toBe(true);
    expect(fs.isDir(HOME)).toBe(true);
    expect(fs.getItem(`${HOME}/welcome.txt`)?.type).toBe("file");
  });

  it("hands out a fresh copy each time", () => {
    const a = createInitialData();
    a["/"].push({
      name: "extra",
      type: "directory",
      permissions: "drwxr-xr-x",
      owner: "root",
      group: "root",
      size: 4096,
      modified: new Date(),
    });
    expect(createInitialData()["/"].some((i) => i.name === "extra")).toBe(false);
  });
});

describe("mkdir", () => {
  it("creates a directory and registers it in the parent", () => {
    expect(fs.mkdir(`${HOME}/newdir`)).toBe(true);
    expect(fs.isDir(`${HOME}/newdir`)).toBe(true);
    expect(fs.list(HOME).some((i) => i.name === "newdir")).toBe(true);
  });

  it("refuses to recreate an existing path", () => {
    expect(fs.mkdir(`${HOME}/Documents`)).toBe(false);
  });

  it("refuses a missing parent without -p", () => {
    expect(fs.mkdir(`${HOME}/a/b`)).toBe(false);
  });

  it("creates the whole chain with parents", () => {
    expect(fs.mkdir(`${HOME}/a/b/c`, true)).toBe(true);
    expect(fs.isDir(`${HOME}/a`)).toBe(true);
    expect(fs.isDir(`${HOME}/a/b`)).toBe(true);
    expect(fs.isDir(`${HOME}/a/b/c`)).toBe(true);
  });

  it("is idempotent with parents and does not duplicate entries", () => {
    fs.mkdir(`${HOME}/a/b`, true);
    fs.mkdir(`${HOME}/a/b`, true);
    expect(fs.list(`${HOME}/a`).filter((i) => i.name === "b")).toHaveLength(1);
  });

  it("never recreates the root", () => {
    expect(fs.mkdir("/")).toBe(false);
  });
});

describe("writeFile / touch", () => {
  it("creates a file with content and the right size", () => {
    expect(fs.writeFile(`${HOME}/a.txt`, "hello")).toBe(true);
    expect(fs.getItem(`${HOME}/a.txt`)?.content).toBe("hello");
    expect(fs.getItem(`${HOME}/a.txt`)?.size).toBe(5);
  });

  it("overwrites in place without duplicating the entry", () => {
    fs.writeFile(`${HOME}/a.txt`, "one");
    fs.writeFile(`${HOME}/a.txt`, "two");
    expect(fs.list(HOME).filter((i) => i.name === "a.txt")).toHaveLength(1);
    expect(fs.getItem(`${HOME}/a.txt`)?.content).toBe("two");
  });

  it("refuses a missing parent directory", () => {
    expect(fs.writeFile("/nope/a.txt", "x")).toBe(false);
  });

  it("refuses to overwrite a directory", () => {
    expect(fs.writeFile(`${HOME}/Documents`, "x")).toBe(false);
  });

  it("touch creates an empty file and preserves content on an existing one", () => {
    expect(fs.touch(`${HOME}/t.txt`)).toBe(true);
    expect(fs.getItem(`${HOME}/t.txt`)?.content).toBe("");
    fs.writeFile(`${HOME}/t.txt`, "kept");
    fs.touch(`${HOME}/t.txt`);
    expect(fs.getItem(`${HOME}/t.txt`)?.content).toBe("kept");
  });
});

describe("remove", () => {
  it("removes a file", () => {
    fs.writeFile(`${HOME}/a.txt`, "x");
    expect(fs.remove(`${HOME}/a.txt`)).toBe(true);
    expect(fs.exists(`${HOME}/a.txt`)).toBe(false);
  });

  it("refuses a directory without recursive", () => {
    expect(fs.remove(`${HOME}/Documents`)).toBe(false);
    expect(fs.isDir(`${HOME}/Documents`)).toBe(true);
  });

  it("removes a directory and every descendant path with recursive", () => {
    fs.mkdir(`${HOME}/a/b/c`, true);
    fs.writeFile(`${HOME}/a/b/deep.txt`, "x");
    expect(fs.remove(`${HOME}/a`, true)).toBe(true);
    expect(fs.isDir(`${HOME}/a`)).toBe(false);
    expect(fs.isDir(`${HOME}/a/b`)).toBe(false);
    expect(fs.isDir(`${HOME}/a/b/c`)).toBe(false);
    expect(fs.exists(`${HOME}/a/b/deep.txt`)).toBe(false);
  });

  it("returns false for a path that does not exist", () => {
    expect(fs.remove(`${HOME}/ghost`)).toBe(false);
  });
});

describe("copy", () => {
  it("copies a file to a new name", () => {
    fs.writeFile(`${HOME}/a.txt`, "content");
    expect(fs.copy(`${HOME}/a.txt`, `${HOME}/b.txt`)).toBe(true);
    expect(fs.getItem(`${HOME}/b.txt`)?.content).toBe("content");
    expect(fs.getItem(`${HOME}/a.txt`)?.content).toBe("content");
  });

  it("copying into a directory keeps the source basename", () => {
    fs.writeFile(`${HOME}/a.txt`, "content");
    expect(fs.copy(`${HOME}/a.txt`, `${HOME}/Documents`)).toBe(true);
    expect(fs.getItem(`${HOME}/Documents/a.txt`)?.content).toBe("content");
  });

  it("refuses a directory without recursive", () => {
    expect(fs.copy(`${HOME}/Documents`, `${HOME}/Docs2`)).toBe(false);
  });

  it("copies a tree with recursive", () => {
    fs.mkdir(`${HOME}/src/nested`, true);
    fs.writeFile(`${HOME}/src/nested/deep.txt`, "deep");
    expect(fs.copy(`${HOME}/src`, `${HOME}/dst`, true)).toBe(true);
    expect(fs.isDir(`${HOME}/dst/nested`)).toBe(true);
    expect(fs.getItem(`${HOME}/dst/nested/deep.txt`)?.content).toBe("deep");
  });

  it("returns false when the source is missing", () => {
    expect(fs.copy(`${HOME}/ghost`, `${HOME}/x`)).toBe(false);
  });
});

describe("diskUsage", () => {
  it("reports the byte length of a file", () => {
    fs.writeFile(`${HOME}/a.txt`, "12345");
    expect(fs.diskUsage(`${HOME}/a.txt`)).toBe(5);
  });

  it("sums nested files on top of the directory block", () => {
    fs.mkdir(`${HOME}/d/e`, true);
    fs.writeFile(`${HOME}/d/one.txt`, "aaa");
    fs.writeFile(`${HOME}/d/e/two.txt`, "bb");
    expect(fs.diskUsage(`${HOME}/d`)).toBe(4096 + 3 + 4096 + 2);
  });

  it("reports 0 for a missing path", () => {
    expect(fs.diskUsage(`${HOME}/ghost`)).toBe(0);
  });
});

describe("serialize / deserialize", () => {
  it("round-trips the tree", () => {
    fs.mkdir(`${HOME}/a/b`, true);
    fs.writeFile(`${HOME}/a/b/f.txt`, "payload");
    const restored = VirtualFileSystem.deserialize(fs.serialize());
    expect(restored.isDir(`${HOME}/a/b`)).toBe(true);
    expect(restored.getItem(`${HOME}/a/b/f.txt`)?.content).toBe("payload");
  });

  it("revives modified as a Date", () => {
    const restored = VirtualFileSystem.deserialize(fs.serialize());
    expect(restored.getItem(`${HOME}/welcome.txt`)?.modified).toBeInstanceOf(Date);
  });

  it("falls back to a fresh tree on corrupt input", () => {
    const restored = VirtualFileSystem.deserialize("{not json");
    expect(restored.isDir(HOME)).toBe(true);
    expect(restored.getItem(`${HOME}/welcome.txt`)).not.toBeNull();
  });
});
