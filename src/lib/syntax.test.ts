import { describe, expect, it } from "vitest";
import { evaluate } from "./arith";
import { check } from "./condition";
import { globRegex, hasGlob } from "./glob";
import { expandBraces, Incomplete, literal, Node, parse, SyntaxFailure } from "./syntax";

const only = (src: string): Node => parse(src)[0].pipeline.nodes[0];
const words = (src: string) => {
  const n = only(src);
  return n.kind === "simple" ? n.words.map((w) => literal(w) ?? w.raw) : [];
};

describe("parse", () => {
  it("splits words at spaces, and keeps quoted text together", () => {
    expect(words(`echo "a b" 'c d' e\\ f g"h"'i'`)).toEqual(["echo", "a b", "c d", "e f", "ghi"]);
  });

  it("drops comments but not a # inside a word", () => {
    expect(words("echo a#b # rest")).toEqual(["echo", "a#b"]);
  });

  it("builds lists and pipelines", () => {
    const list = parse("a | b && c || d; e &");
    expect(list.map((i) => [i.pipeline.nodes.length, i.then])).toEqual([[2, "&&"], [1, "||"], [1, ";"], [1, "&"]]);
    expect(parse("! a")[0].pipeline.negate).toBe(true);
  });

  it("reads redirections wherever they are", () => {
    const n = only("> out cmd 2>&1 < in");
    expect(n.redirections.map((r) => [r.fd, r.op, literal(r.target)])).toEqual([[1, ">", "out"], [2, "dup", "1"], [0, "<", "in"]]);
    expect(words("> out cmd 2>&1 < in")).toEqual(["cmd"]);
  });

  it("knows the compound commands", () => {
    const kinds = ["if a; then b; fi", "for x in 1; do b; done", "for ((;;)); do b; done", "while a; do b; done", "case x in a) b;; esac", "{ a; }", "(a)", "f() { a; }", "[[ a ]]", "((1))"];
    expect(kinds.map((src) => only(src).kind)).toEqual(["if", "for", "cfor", "while", "case", "group", "subshell", "function", "test", "arith"]);
  });

  it("says when more input is needed", () => {
    for (const src of ["echo 'a", 'echo "a', "if a; then", "for x in 1; do b", "ls |", "a &&", "cat <<END\nx", "echo $(ls", "a=(1", "(a", "case x in"]) {
      expect(() => parse(src), src).toThrow(Incomplete);
    }
  });

  it("names the word it did not expect", () => {
    const message = (src: string) => {
      try {
        parse(src);
      } catch (e) {
        if (e instanceof SyntaxFailure) return e.message;
      }
      return "";
    };
    expect(message("| ls")).toBe("syntax error near unexpected token `|'");
    expect(message("ls ;; ls")).toBe("syntax error near unexpected token `;;'");
    expect(message("fi")).toBe("syntax error near unexpected token `fi'");
    expect(message("echo )")).toBe("syntax error near unexpected token `)'");
  });

  it("replaces an alias by its text, once", () => {
    const alias = (name: string) => ({ ls: "ls -F", cnt: "ls | wc" })[name];
    const n = parse("ls x", alias)[0].pipeline.nodes[0];
    expect(n.kind === "simple" && n.words.map((w) => w.raw)).toEqual(["ls", "-F", "x"]);
    expect(parse("cnt -l", alias)[0].pipeline.nodes).toHaveLength(2);
  });
});

describe("expandBraces", () => {
  it.each([
    ["{a,b}", ["a", "b"]],
    ["x{1..3}y", ["x1y", "x2y", "x3y"]],
    ["{01..03}", ["01", "02", "03"]],
    ["{a..e..2}", ["a", "c", "e"]],
    ["{a,b{1,2}}", ["a", "b1", "b2"]],
    ["{a}", ["{a}"]],
    ["'{a,b}'", ["'{a,b}'"]],
  ])("%s", (src, expected) => expect(expandBraces(src)).toEqual(expected));
});

describe("arithmetic", () => {
  const vars: Record<string, string> = { x: "5", y: "x+1" };
  const scope = { get: (n: string) => vars[n], set: (n: string, v: string) => void (vars[n] = v) };
  it.each([
    ["1+2*3", 7], ["(1+2)*3", 9], ["2**3**2", 512], ["-2**2", 4], ["7/2", 3], ["-7%3", -1], ["1<2&&2<1", 0],
    ["x*2", 10], ["y", 6], ["0x10+010", 24], ["1?2:3", 2], ["", 0],
  ])("%s = %d", (src, value) => expect(evaluate(src, scope)).toBe(value));

  it("assigns and counts", () => {
    expect(evaluate("n = 3, n++, n *= 2", scope)).toBe(8);
    expect(vars.n).toBe("8");
  });

  it("refuses what bash refuses", () => {
    expect(() => evaluate("1/0", scope)).toThrow("division by 0");
    expect(() => evaluate("08", scope)).toThrow("value too great for base");
    expect(() => evaluate("1+", scope)).toThrow("operand expected");
  });
});

describe("conditions", () => {
  const scope = { file: () => null, isLink: () => false, same: () => false, can: () => false, owns: () => false, option: () => false, get: () => undefined, set: () => {} };
  const test = (...args: string[]) => check(args.map((text) => ({ text })), scope, false);
  it("compares text and numbers", () => {
    expect(test("a", "=", "a")).toBe(true);
    expect(test("10", "-gt", "9")).toBe(true);
    expect(test("!", "-z", "")).toBe(false);
    expect(test("a", "=", "b", "-o", "x")).toBe(true);
    expect(test("-f", "nope")).toBe(false);
    expect(() => test("a", "-gt", "1")).toThrow("integer expression expected");
  });
});

describe("globs", () => {
  it("match like the shell", () => {
    expect(globRegex("*.t?t").test("a.txt")).toBe(true);
    expect(globRegex("[!a-c]*").test("b")).toBe(false);
    expect(globRegex("[[:digit:]]").test("7")).toBe(true);
    expect(globRegex("a\\*").test("ab")).toBe(false);
    expect(hasGlob("a\\*")).toBe(false);
  });
});
