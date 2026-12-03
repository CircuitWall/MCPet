export interface HitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HitRegions {
  pet: HitRect;
  bubble: HitRect | null;
  chat: HitRect | null;
}

/**
 * Whether the transparent pet window should let mouse events fall through to
 * whatever is underneath. Only the pet, bubble and chat panel are solid.
 *
 * While a drag is active the window must stay solid: it follows the cursor
 * with a lag, so the cursor can briefly leave the pet's rect, and passing the
 * mouse-up through to the desktop leaves the renderer believing the button is
 * still down, after which it receives no input at all.
 */
export function shouldIgnoreMouse(
  regions: HitRegions | null,
  windowBounds: { x: number; y: number },
  cursor: { x: number; y: number },
  dragging: boolean,
): boolean {
  if (dragging) return false;
  if (!regions) return true;

  const contains = (rect: HitRect): boolean =>
    cursor.x >= windowBounds.x + rect.x &&
    cursor.x <= windowBounds.x + rect.x + rect.width &&
    cursor.y >= windowBounds.y + rect.y &&
    cursor.y <= windowBounds.y + rect.y + rect.height;

  return !(
    contains(regions.pet) ||
    (regions.bubble !== null && contains(regions.bubble)) ||
    (regions.chat !== null && contains(regions.chat))
  );
}
