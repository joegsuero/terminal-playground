import { describe, expect, it } from "vitest";
import { byteLength, fromBytes, sliceBytes, toBytes } from "./bytes";

describe("bytes kept in text", () => {
  it("any bytes survive the trip", () => {
    const all = Uint8Array.from({ length: 1024 }, (_, i) => (i * 167 + (i >> 3)) % 256);
    expect([...toBytes(fromBytes(all))]).toEqual([...all]);
  });
  it("text is its UTF-8", () => {
    expect(fromBytes(toBytes("añ€😀"))).toBe("añ€😀");
    expect(byteLength("añ€😀")).toBe(10);
    expect(byteLength(fromBytes(Uint8Array.of(0xff, 0x41, 0xc3)))).toBe(3);
  });
  it("cutting a character in two keeps its bytes", () => {
    expect(byteLength(sliceBytes("ñ", 0, 1))).toBe(1);
    expect(sliceBytes("ñ", 0, 1) + sliceBytes("ñ", 1)).not.toBe("ñ");
    expect(fromBytes(toBytes(sliceBytes("ñ", 0, 1) + sliceBytes("ñ", 1)))).toBe("ñ");
  });
});
