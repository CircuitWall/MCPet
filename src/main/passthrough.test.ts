import { describe, expect, it } from "vitest";
import { shouldIgnoreMouse, type HitRegions } from "./passthrough";

const bounds = { x: 1000, y: 200 };
const regions: HitRegions = {
  pet: { x: 100, y: 300, width: 96, height: 104 },
  bubble: null,
  chat: null,
};

describe("shouldIgnoreMouse", () => {
  it("passes clicks through before the renderer reports regions", () => {
    expect(shouldIgnoreMouse(null, bounds, { x: 1150, y: 550 }, false)).toBe(true);
  });

  it("captures the cursor over the pet and ignores it elsewhere", () => {
    expect(shouldIgnoreMouse(regions, bounds, { x: 1150, y: 550 }, false)).toBe(false);
    expect(shouldIgnoreMouse(regions, bounds, { x: 1500, y: 550 }, false)).toBe(true);
  });

  it("captures bubble and chat regions", () => {
    const withPanels: HitRegions = {
      ...regions,
      bubble: { x: 0, y: 0, width: 50, height: 50 },
      chat: { x: 200, y: 0, width: 50, height: 50 },
    };
    expect(shouldIgnoreMouse(withPanels, bounds, { x: 1010, y: 210 }, false)).toBe(false);
    expect(shouldIgnoreMouse(withPanels, bounds, { x: 1210, y: 210 }, false)).toBe(false);
  });

  it("keeps capturing while a drag is active, even if the window lags the cursor", () => {
    // The window trails the cursor during a fast drag, so the cursor can sit
    // outside the pet rect. Ignoring it then loses the mouse-up and wedges
    // the renderer's input.
    const outside = { x: 1500, y: 700 };
    expect(shouldIgnoreMouse(regions, bounds, outside, true)).toBe(false);
    expect(shouldIgnoreMouse(null, bounds, outside, true)).toBe(false);
  });
});
