import { describe, expect, it } from "vitest";
import { windowPoint } from "./window-point";

describe("windowPoint", () => {
  it("rounds finite coordinates", () => {
    expect(windowPoint(10.4, 20.6)).toEqual({ x: 10, y: 21 });
  });

  it("rejects NaN and Infinity so Electron never sees them", () => {
    expect(windowPoint(1, Number.NaN)).toBeNull();
    expect(windowPoint(Number.NaN, 1)).toBeNull();
    expect(windowPoint(Infinity, 1)).toBeNull();
    expect(windowPoint(1, -Infinity)).toBeNull();
  });

  it("rejects values outside the 32-bit range Electron accepts", () => {
    expect(windowPoint(2 ** 31, 0)).toBeNull();
    expect(windowPoint(0, -(2 ** 31) - 1)).toBeNull();
  });
});
