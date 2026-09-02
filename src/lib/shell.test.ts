import { describe, it, expect } from "vitest";
import { tokenize, parseCommandLine, expandBraces } from "./shell";

const words = (input: string) =>
  parseCommandLine(input).pipelines[0].stages.map((s) => s.words.map((w) => w.value));

describe("tokenize", () => {
  it("splits on whitespace", () => {
    expect(tokenize("ls -la /tmp").map((t) => t.value)).toEqual(["ls", "-la", "/tmp"]);
  });

  it("keeps single-quoted strings literal", () => {
    const toks = tokenize("echo 'hello  world'");
    expect(toks[1]).toMatchObject({ value: "hello  world", quoted: true, singleQuoted: true });
  });

  it("marks double-quoted strings as quoted but not single-quoted", () => {
    const toks = tokenize('echo "hello world"');
    expect(toks[1]).toMatchObject({ value: "hello world", quoted: true, singleQuoted: false });
  });

  it("unescapes escaped quotes and dollars inside double quotes", () => {
    expect(tokenize('echo "a \\"b\\" \\$c"')[1].value).toBe('a "b" $c');
  });

  it("honors backslash escapes outside quotes", () => {
    expect(tokenize("echo a\\ b")[1].value).toBe("a b");
  });

  it("prefers the longest operator match", () => {
    expect(tokenize("cmd 2>&1").map((t) => t.value)).toEqual(["cmd", "2>&1"]);
    expect(tokenize("a && b").map((t) => t.value)).toEqual(["a", "&&", "b"]);
    expect(tokenize("a &>> f").map((t) => t.value)).toEqual(["a", "&>>", "f"]);
  });

  it("does not treat operators inside quotes as operators", () => {
    expect(tokenize("echo 'a | b'").map((t) => t.value)).toEqual(["echo", "a | b"]);
  });
});

describe("parseCommandLine", () => {
  it("splits a pipeline into stages", () => {
    expect(words("ls -l | grep txt | wc -l")).toEqual([
      ["ls", "-l"],
      ["grep", "txt"],
      ["wc", "-l"],
    ]);
  });

  it("collects every redirection type", () => {
    const cases: Array<[string, string, string | undefined]> = [
      ["cmd > f", "out", "f"],
      ["cmd >> f", "append", "f"],
      ["cmd < f", "in", "f"],
      ["cmd 2> f", "errout", "f"],
      ["cmd 2>> f", "errappend", "f"],
      ["cmd &> f", "bothout", "f"],
      ["cmd &>> f", "bothappend", "f"],
      ["cmd 2>&1", "mergeerr", undefined],
    ];
    for (const [line, type, file] of cases) {
      const { pipelines } = parseCommandLine(line);
      expect(pipelines[0].redirects, line).toEqual([{ type, ...(file ? { file } : {}) }]);
    }
  });

  it("records the connector joining pipelines", () => {
    const { pipelines } = parseCommandLine("a && b || c ; d");
    expect(pipelines.map((p) => p.connector)).toEqual(["&&", "||", ";", null]);
  });

  it("rejects a dangling pipe", () => {
    expect(parseCommandLine("ls |").error).toMatch(/syntax error/);
    expect(parseCommandLine("| ls").error).toMatch(/syntax error/);
  });

  it("rejects a redirection with no target file", () => {
    expect(parseCommandLine("ls >").error).toMatch(/syntax error/);
  });

  it("returns no pipelines for an empty line", () => {
    expect(parseCommandLine("   ").pipelines).toEqual([]);
  });
});

describe("expandBraces", () => {
  it("expands a comma list", () => {
    expect(expandBraces("file{a,b}.txt")).toEqual(["filea.txt", "fileb.txt"]);
  });

  it("expands a numeric range", () => {
    expect(expandBraces("{1..4}")).toEqual(["1", "2", "3", "4"]);
  });

  it("expands a descending range", () => {
    expect(expandBraces("{3..1}")).toEqual(["3", "2", "1"]);
  });

  it("honors a step", () => {
    expect(expandBraces("{0..10..5}")).toEqual(["0", "5", "10"]);
  });

  it("zero-pads when the bounds are padded", () => {
    expect(expandBraces("{01..03}")).toEqual(["01", "02", "03"]);
  });

  it("expands a character range", () => {
    expect(expandBraces("{a..d}")).toEqual(["a", "b", "c", "d"]);
  });

  it("expands nested braces", () => {
    expect(expandBraces("{a,b{1,2}}")).toEqual(["a", "b1", "b2"]);
  });

  it("leaves a non-expandable group untouched", () => {
    expect(expandBraces("${HOME}")).toEqual(["${HOME}"]);
    expect(expandBraces("{single}")).toEqual(["{single}"]);
  });
});
