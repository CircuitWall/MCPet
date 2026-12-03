const INT32_MAX = 2 ** 31 - 1;
const INT32_MIN = -(2 ** 31);

function toInt(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return rounded >= INT32_MIN && rounded <= INT32_MAX ? rounded : null;
}

/**
 * Electron's BrowserWindow.setPosition throws "conversion failure" for NaN,
 * Infinity or out-of-int32 values. Callers inside timers cannot recover from
 * that throw, so validate first.
 */
export function windowPoint(
  x: number,
  y: number,
): { x: number; y: number } | null {
  const px = toInt(x);
  const py = toInt(y);
  return px === null || py === null ? null : { x: px, y: py };
}
