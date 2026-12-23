import { beforeEach, describe, expect, it } from "vitest";
import { ShellSession } from "@/lib/ShellSession";
import { VirtualFileSystem } from "@/lib/vfs";

let sh: ShellSession;
const run = (cmd: string) => sh.execute(cmd).lines.map((l) => l.content).join("\n");

beforeEach(() => {
  sh = new ShellSession(new VirtualFileSystem());
});

describe("jq", () => {
  it("colours keys and texts on the screen only", () => {
    const [line] = sh.execute(`echo '{"a":"x"}' | jq -c .`).lines;
    expect(line.segments).toEqual([{ text: "{" }, { text: '"a"', color: "dir" }, { text: ":" }, { text: '"x"', color: "exec" }, { text: "}" }, { text: "\n" }].map((s) => expect.objectContaining(s)));
    expect(run(`echo '{"a":"x"}' | jq -c . > f; cat f`)).toBe('{"a":"x"}');
  });

  it("repeats, lists leaves and trims as its manual says", () => {
    // Not recorded: the copy of jq the other cases come from does these another way.
    expect(run("echo 1 | jq -c '[limit(5; repeat(. * 2))]'")).toBe("[1,2,4,8,16]");
    expect(run(`echo '{"a":[1,{"b":2}]}' | jq -c '[leaf_paths]'`)).toBe('[["a",0],["a",1,"b"]]');
    expect(run(`echo '" x "' | jq trim`)).toBe('"x"');
  });

  it("stops a program that never ends", () => {
    expect(run("jq -n 'def f: f; f'")).toMatch(/calls itself too many times|go on for this long/);
    expect(run("jq -n '[range(infinite)] | length'")).toContain("go on for this long");
  });

  it("keeps what comes from a mistake in the program apart from the data", () => {
    expect(run("echo '{}' | jq '.a | if . then 1'; echo $?")).toBe("jq: error: syntax error, unexpected end of file (Unix shell quoting issues?) at <top-level>, line 1:\n.a | if . then 1\njq: 1 compile error\n3");
    expect(run("echo '{}' | jq '{(1): 2}'; echo $?")).toBe("jq: error (at <stdin>:1): Object keys must be strings\n5");
  });
});

describe("bc", () => {
  it("answers line by line on a terminal", () => {
    const { lines, stream } = sh.execute("bc");
    expect(lines[0].content).toContain("bc 1.07.1");
    expect(stream!.tick("x = 4").lines).toEqual([]);
    expect(stream!.tick("x * 2.5").lines.map((l) => l.content)).toEqual(["10.0"]);
    expect(stream!.tick("if (x > 3) {").lines).toEqual([]);
    expect(stream!.tick("x }").lines.map((l) => l.content)).toEqual(["4"]);
    expect(stream!.tick("quit").done).toBe(true);
  });

  it("stops what never ends", () => {
    expect(run("echo 'while (1) x += 1' | bc")).toContain("go on for this long");
    expect(run("echo '9^9^9' | bc")).toContain("exponent too large");
  });
});
