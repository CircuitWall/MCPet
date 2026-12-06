import { describe, expect, it } from "vitest";
import {
  clampBoundsIntoWorkArea,
  dragWindowPosition,
  isWindowOnScreen,
  nearestWorkArea,
  recoverWindowPosition,
  type Rect,
} from "./window-guard";

const primary: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
const secondary: Rect = { x: 1920, y: 0, width: 2560, height: 1400 };

const pet: Rect = { x: 1500, y: 600, width: 360, height: 420 };
const petOnSecondary: Rect = { x: 3500, y: 900, width: 360, height: 420 };

describe("isWindowOnScreen", () => {
  it("accepts a window fully inside a work area", () => {
    expect(isWindowOnScreen(pet, [primary])).toBe(true);
  });

  it("accepts a window spanning two displays", () => {
    const straddling = { x: 1800, y: 400, width: 360, height: 420 };
    expect(isWindowOnScreen(straddling, [primary, secondary])).toBe(true);
  });

  it("rejects a window entirely outside every work area", () => {
    expect(isWindowOnScreen({ ...pet, x: 5000 }, [primary, secondary])).toBe(false);
    expect(isWindowOnScreen({ ...pet, y: -2000 }, [primary, secondary])).toBe(false);
  });

  it("rejects a sliver that is only a few pixels on screen", () => {
    expect(
      isWindowOnScreen({ ...pet, x: primary.width - 4 }, [primary]),
    ).toBe(false);
  });
});

describe("nearestWorkArea", () => {
  it("picks the display the window sits on", () => {
    expect(nearestWorkArea(petOnSecondary, [primary, secondary])).toBe(secondary);
  });

  it("picks the closer display for an off-screen window", () => {
    expect(nearestWorkArea({ ...pet, x: -400 }, [primary, secondary])).toBe(primary);
  });

  it("returns null when no displays are known", () => {
    expect(nearestWorkArea(pet, [])).toBeNull();
  });
});

describe("clampBoundsIntoWorkArea", () => {
  it("leaves an inside window alone", () => {
    expect(clampBoundsIntoWorkArea(pet, primary)).toEqual(pet);
  });

  it("pushes an oversized window to the work-area origin", () => {
    const huge = { x: 40, y: 40, width: 4000, height: 3000 };
    expect(clampBoundsIntoWorkArea(huge, primary)).toMatchObject({ x: 0, y: 0 });
  });

  it("keeps a window that is larger than the work area anchored at the origin", () => {
    const wide = { x: -200, y: 100, width: 2400, height: 420 };
    expect(clampBoundsIntoWorkArea(wide, primary)).toMatchObject({ x: 0, y: 100 });
  });
});

describe("recoverWindowPosition", () => {
  it("returns null when the pet is already reachable", () => {
    expect(recoverWindowPosition(pet, [primary, secondary])).toBeNull();
  });

  it("pulls back a pet left on a disconnected display", () => {
    const orphaned = { x: 3500, y: 900, width: 360, height: 420 };
    expect(recoverWindowPosition(orphaned, [primary])).toEqual({
      x: primary.width - orphaned.width,
      y: primary.height - orphaned.height,
    });
  });

  it("pulls back a pet dragged above the top edge", () => {
    const above = { x: 500, y: -800, width: 360, height: 420 };
    expect(recoverWindowPosition(above, [primary])).toEqual({ x: 500, y: 0 });
  });

  it("does nothing when there are no displays", () => {
    expect(recoverWindowPosition(pet, [])).toBeNull();
  });
});

describe("dragWindowPosition", () => {
  it("moves freely when the drag stays on screen", () => {
    expect(dragWindowPosition(pet, -100, -50, [primary, secondary])).toEqual({
      x: 1400,
      y: 550,
    });
  });

  it("stops at the bottom edge instead of leaving the screen", () => {
    expect(dragWindowPosition(pet, 0, 5000, [primary])).toEqual({
      x: pet.x,
      y: primary.height - pet.height,
    });
  });

  it("stops at the right edge", () => {
    expect(dragWindowPosition(pet, 5000, 0, [primary])).toEqual({
      x: primary.width - pet.width,
      y: pet.y,
    });
  });

  it("follows a drag onto the second display", () => {
    const next = dragWindowPosition(pet, 1000, 0, [primary, secondary]);
    expect(next.x).toBe(2500);
    expect(next.y).toBe(pet.y);
  });

  it("rounds fractional pointer deltas", () => {
    expect(dragWindowPosition(pet, 0.4, 0.6, [primary])).toEqual({
      x: 1500,
      y: 601,
    });
  });

  it("ignores non-finite deltas", () => {
    expect(dragWindowPosition(pet, Number.NaN, 10, [primary])).toEqual({
      x: pet.x,
      y: pet.y,
    });
  });
});
