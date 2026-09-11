import type { PolygonGeometry } from "@identipet/domain";

/**
 * The ground a GPS reading could have come from, as a polygon to draw.
 *
 * A fix is a circle, not a point. The browser says so — `coords.accuracy` is
 * the radius, in metres, within which the device is fairly confident it is —
 * and the form reports the number, but "±64 m" beside a pin reads as a
 * decoration. Drawn at its real size on the map, the same figure shows a
 * clerk that the circle covers the house next door and the one across the
 * road, which is the thing the number was trying to say.
 *
 * Returns null for a point with no measured accuracy. A hand-placed pin has
 * none, and a circle drawn around it would be a measurement nobody took.
 */
export function accuracyCircle(
  longitude: number,
  latitude: number,
  radiusM: number | null | undefined,
  steps = 64,
): PolygonGeometry | null {
  if (radiusM == null || !Number.isFinite(radiusM) || radiusM <= 0) return null;

  // Metres per degree at this latitude. Over the size of any usable fix the
  // flat approximation is far inside the error of the fix itself.
  const perLongitude = 111_320 * Math.cos((latitude * Math.PI) / 180);
  const perLatitude = 110_574;

  const ring: [number, number][] = [];
  for (let i = 0; i < steps; i++) {
    const angle = (2 * Math.PI * i) / steps;
    ring.push([
      longitude + (radiusM * Math.cos(angle)) / perLongitude,
      latitude + (radiusM * Math.sin(angle)) / perLatitude,
    ]);
  }
  ring.push(ring[0]!);

  return { type: "Polygon", coordinates: [ring] };
}
