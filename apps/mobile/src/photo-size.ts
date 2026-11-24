/**
 * How big a stored photograph is allowed to be.
 *
 * A phone camera photo is ~12 megapixels and 1–2 MB even at quality 0.6, and
 * every one crosses a field connection and sits in cloud storage. 1280 px on
 * the longest side is plenty to recognise an animal on a phone or a desk
 * screen, and at JPEG 0.7 is ~150–250 KB — about a tenth of the original.
 */
export const MAX_PHOTO_EDGE = 1280;
export const PHOTO_JPEG_QUALITY = 0.7;

/**
 * The size to scale to, keeping the shape, or null when the photo is already
 * small enough (never upscaled). Unknown dimensions are treated as "resize to
 * the limit on the width", which the manipulator applies proportionally.
 */
export function resizeTarget(
  width: number | undefined,
  height: number | undefined,
  maxEdge = MAX_PHOTO_EDGE,
): { width: number } | { height: number } | null {
  if (!width || !height || width <= 0 || height <= 0) return { width: maxEdge };
  if (Math.max(width, height) <= maxEdge) return null;
  return width >= height ? { width: maxEdge } : { height: maxEdge };
}
