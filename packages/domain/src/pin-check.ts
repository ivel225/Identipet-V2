/**
 * Whether a household's point sits where its record says it does.
 *
 * A point can be wrong in a way no single number shows: a pin dropped one
 * street over lands in the next barangay, a fix taken at the office lands in
 * the city centre, a transposed pair lands in the sea. Each is a valid pair of
 * coordinates, and each would be saved without complaint.
 *
 * So the point is compared with two outlines the register already holds: the
 * barangay on the household's record, and the city.
 *
 * ## It warns, it never refuses
 *
 * The outlines are NAMRIA/PSA's, not a survey of the city's own, and a fix is
 * only as good as its accuracy figure. A household on a boundary street, or a
 * reading forty metres out, must not be turned away by arithmetic. The answer
 * here is advice for the person holding the phone, and whether an out-of-area
 * capture should ever be refused remains the office's decision.
 *
 * ## Why a margin, and why it grows with the reading
 *
 * A point a few metres over a line is indistinguishable from a point a few
 * metres inside it once GPS error is counted, and warning about it teaches
 * people to ignore the warning. The margin is the larger of a fixed slack and
 * the reading's own accuracy, so a coarse fix earns a wide margin rather than
 * a false alarm.
 *
 * Shared by the web and mobile apps for the same reason as
 * `location-quality.ts`: one rule, one wording.
 */

/** `[longitude, latitude]`, GeoJSON order. */
export type Position = readonly [number, number];

export interface PolygonGeometry {
  type: "Polygon";
  coordinates: readonly (readonly Position[])[];
}

export interface MultiPolygonGeometry {
  type: "MultiPolygon";
  coordinates: readonly (readonly (readonly Position[])[])[];
}

export type AreaGeometry = PolygonGeometry | MultiPolygonGeometry;

/**
 * Metres a point may sit outside an outline before it is reported.
 *
 * Thirty, because the outlines themselves are not exact. Most are drawn to
 * tens of metres, and a boundary along a river or a road can sit a lane's
 * width from where the city would put it. Thirteen upland and small poblacion
 * outlines are coarser still -- see migration 034 -- which is one more reason
 * this only ever advises.
 */
export const PIN_BOUNDARY_SLACK_M = 30;

export type PinPlacement =
  | { kind: "inside" }
  | { kind: "within_margin"; distanceM: number }
  | { kind: "outside"; distanceM: number };

/** Narrows an unknown geometry (a JSON import, an RPC row) to one this can test. */
export function isAreaGeometry(value: unknown): value is AreaGeometry {
  if (typeof value !== "object" || value === null) return false;
  const { type, coordinates } = value as { type?: unknown; coordinates?: unknown };
  return (type === "Polygon" || type === "MultiPolygon") && Array.isArray(coordinates);
}

function polygonsOf(geometry: AreaGeometry): readonly (readonly (readonly Position[])[])[] {
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

/** Even-odd crossing test against one closed ring. */
function insideRing(longitude: number, latitude: number, ring: readonly Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (
      yi > latitude !== yj > latitude &&
      longitude < ((xj - xi) * (latitude - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/** Whether the point is inside the outline: inside an exterior ring and in none of its holes. */
export function containsPoint(
  geometry: AreaGeometry,
  longitude: number,
  latitude: number,
): boolean {
  return polygonsOf(geometry).some(
    ([exterior, ...holes]) =>
      exterior !== undefined &&
      insideRing(longitude, latitude, exterior) &&
      !holes.some((hole) => insideRing(longitude, latitude, hole)),
  );
}

/**
 * Metres from the point to the nearest edge of the outline.
 *
 * Measured on a flat projection centred on the point. Over the width of one
 * city that is well under one percent from the true distance, and a warning
 * that says "about 240 m" does not need more.
 */
export function distanceToEdgeM(
  geometry: AreaGeometry,
  longitude: number,
  latitude: number,
): number {
  const kx = 111_320 * Math.cos((latitude * Math.PI) / 180);
  const ky = 110_574;
  let best = Infinity;

  for (const polygon of polygonsOf(geometry)) {
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const ax = (ring[i - 1]![0] - longitude) * kx;
        const ay = (ring[i - 1]![1] - latitude) * ky;
        const bx = (ring[i]![0] - longitude) * kx;
        const by = (ring[i]![1] - latitude) * ky;
        const dx = bx - ax;
        const dy = by - ay;
        const length2 = dx * dx + dy * dy;
        const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length2));
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      }
    }
  }
  return best;
}

/** Where a point falls relative to an outline, with the margin applied. */
export function placePoint(
  geometry: AreaGeometry,
  longitude: number,
  latitude: number,
  accuracyM: number | null | undefined,
): PinPlacement {
  if (containsPoint(geometry, longitude, latitude)) return { kind: "inside" };

  const distanceM = distanceToEdgeM(geometry, longitude, latitude);
  const margin = Math.max(
    PIN_BOUNDARY_SLACK_M,
    accuracyM != null && Number.isFinite(accuracyM) ? accuracyM : 0,
  );
  return distanceM <= margin
    ? { kind: "within_margin", distanceM }
    : { kind: "outside", distanceM };
}

/** "about 240 m" or "about 3.4 km". */
function roughly(distanceM: number): string {
  if (distanceM < 1000) return `about ${Math.max(10, Math.round(distanceM / 10) * 10)} m`;
  if (distanceM < 100_000) return `about ${(distanceM / 1000).toFixed(1)} km`;
  return `about ${Math.round(distanceM / 1000).toLocaleString("en-PH")} km`;
}

/**
 * What to tell the person placing the point, or null when there is nothing
 * worth saying.
 *
 * The city is checked first because it explains the barangay: a point in the
 * sea is also outside every barangay, and saying so twice buries the useful
 * half. Both messages say the point can still be saved, because it can.
 */
export function pinAdvice(input: {
  longitude: number;
  latitude: number;
  accuracyM: number | null | undefined;
  city: AreaGeometry | null;
  barangay: { name: string; geometry: AreaGeometry } | null;
}): string | null {
  const { longitude, latitude, accuracyM } = input;

  // Not a coordinate pair at all. The form's own range error says so, and a
  // distance "outside the city" measured from the far side of the planet adds
  // nothing to it.
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    Math.abs(longitude) > 180 ||
    Math.abs(latitude) > 90
  ) {
    return null;
  }

  if (input.city) {
    const city = placePoint(input.city, longitude, latitude, accuracyM);
    if (city.kind === "outside") {
      return (
        `This point is ${roughly(city.distanceM)} outside Cagayan de Oro. ` +
        "Check that longitude and latitude are the right way round before saving; it can still be saved."
      );
    }
  }

  if (input.barangay) {
    const barangay = placePoint(input.barangay.geometry, longitude, latitude, accuracyM);
    if (barangay.kind === "outside") {
      return (
        `This point is ${roughly(barangay.distanceM)} outside ${input.barangay.name}, the barangay on this household's record. ` +
        "Either the point or the barangay may be wrong; check both before saving. It can still be saved."
      );
    }
  }

  return null;
}
