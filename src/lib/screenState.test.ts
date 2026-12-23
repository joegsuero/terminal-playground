import { describe, expect, it } from "vitest";
import { screenState } from "./screenState";

describe("screenState", () => {
  it("sees the keyboard of a phone upright", () => {
    expect(screenState(740, 430)).toEqual({ typing: true, tight: false, height: 430 });
  });

  it("sees that a phone on its side has little room left", () => {
    expect(screenState(340, 160)).toEqual({ typing: true, tight: true, height: 160 });
  });

  it("does not take the browser's own bars for a keyboard", () => {
    expect(screenState(800, 740).typing).toBe(false);
    expect(screenState(740, 740).typing).toBe(false);
  });
});
