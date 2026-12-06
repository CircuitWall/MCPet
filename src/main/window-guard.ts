/**
 * Pure geometry helpers that keep the pet window reachable.
 *
 * The pet is a frameless, taskbar-less window, so any position outside every
 * display leaves it with no way to be clicked or found. These helpers decide
 * when a window has genuinely vanished (a monitor was unplugged, a drag ran
 * past an edge) and where it should go back to. They take plain rectangles so
 * they are unit-testable without Electron.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How much of the window must overlap a work area to count as reachable. */
const MIN_VISIBLE_EDGE_PX = 24;

function overlap(a: Rect, b: Rect): { width: number; height: number } {
  return {
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
    height: Math.max(
      0,
      Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
    ),
  };
}

function center(rect: Rect): { x: number; y: number } {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

function squaredDistanceToRect(point: { x: number; y: number }, rect: Rect): number {
  const x = Math.min(Math.max(point.x, rect.x), rect.x + rect.width);
  const y = Math.min(Math.max(point.y, rect.y), rect.y + rect.height);
  return (point.x - x) ** 2 + (point.y - y) ** 2;
}

/**
 * True when a usable piece of the window is inside any work area. A window
 * that is only a few pixels on screen is effectively lost, so require a
 * minimum overlap in both dimensions.
 */
export function isWindowOnScreen(
  bounds: Rect,
  workAreas: readonly Rect[],
): boolean {
  return workAreas.some((area) => {
    const visible = overlap(bounds, area);
    return (
      visible.width >= MIN_VISIBLE_EDGE_PX &&
      visible.height >= MIN_VISIBLE_EDGE_PX
    );
  });
}

/** The work area whose rectangle is closest to the window's center. */
export function nearestWorkArea(
  bounds: Rect,
  workAreas: readonly Rect[],
): Rect | null {
  if (workAreas.length === 0) return null;
  const point = center(bounds);
  let nearest = workAreas[0];
  let distance = squaredDistanceToRect(point, nearest);
  for (const area of workAreas.slice(1)) {
    const candidate = squaredDistanceToRect(point, area);
    if (candidate < distance) {
      nearest = area;
      distance = candidate;
    }
  }
  return nearest;
}

/** Move the window as little as possible while keeping it fully inside one display. */
export function clampBoundsIntoWorkArea(bounds: Rect, workArea: Rect): Rect {
  return {
    ...bounds,
    x: Math.round(
      Math.min(
        Math.max(bounds.x, workArea.x),
        Math.max(workArea.x, workArea.x + workArea.width - bounds.width),
      ),
    ),
    y: Math.round(
      Math.min(
        Math.max(bounds.y, workArea.y),
        Math.max(workArea.y, workArea.y + workArea.height - bounds.height),
      ),
    ),
  };
}

/**
 * If the window is on no display, return the position that pulls it back onto
 * the nearest work area. Returns null when the window is already reachable or
 * no displays are known.
 */
export function recoverWindowPosition(
  bounds: Rect,
  workAreas: readonly Rect[],
): { x: number; y: number } | null {
  if (isWindowOnScreen(bounds, workAreas)) return null;
  const workArea = nearestWorkArea(bounds, workAreas);
  if (!workArea) return null;
  const clamped = clampBoundsIntoWorkArea(bounds, workArea);
  return { x: clamped.x, y: clamped.y };
}

/**
 * Clamp a drag by (dx, dy) so the pet cannot be dragged completely off screen.
 * The window follows whichever display its center is nearest.
 */
export function dragWindowPosition(
  bounds: Rect,
  dx: number,
  dy: number,
  workAreas: readonly Rect[],
): { x: number; y: number } {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return { x: bounds.x, y: bounds.y };
  }
  const proposed: Rect = {
    ...bounds,
    x: bounds.x + dx,
    y: bounds.y + dy,
  };
  const workArea = nearestWorkArea(proposed, workAreas);
  if (!workArea) {
    return { x: Math.round(proposed.x), y: Math.round(proposed.y) };
  }
  const clamped = clampBoundsIntoWorkArea(proposed, workArea);
  return { x: clamped.x, y: clamped.y };
}
