/**
 * Households gathered into their barangay, for the zoomed-out map.
 *
 * Past street level a pin per household stops answering anything: at city
 * zoom they sit on top of one another and the question a vaccination round is
 * planned from — how many households in WHICH barangay — has to be counted by
 * eye. So the map swaps the pins for one point per barangay carrying a count,
 * and MapLibre's clustering then merges neighbouring barangays as the view
 * widens.
 *
 * Each group is placed at its barangay's outline, never at an average of the
 * households in it, whenever an outline exists. An average moves every time
 * the viewport loads a different subset of the barangay, so a bubble would
 * slide about while somebody panned; the outline's centre stays put. Only
 * households with no barangay recorded, or one the outlines do not name, fall
 * back to the average of their own points.
 */

type Position = [number, number];

interface OutlineFeature {
  geometry: { type: string; coordinates: unknown } | null;
  properties: { name?: unknown } | null;
}

interface HouseholdFeature {
  geometry: { coordinates: unknown } | null;
  properties: { barangayName?: unknown } | null;
}

export interface BarangayPlace {
  center: Position;
  /** West, south, east, north. */
  bounds: [number, number, number, number];
}

export interface BarangayGroupFeature {
  type: "Feature";
  geometry: { type: "Point"; coordinates: Position };
  properties: {
    name: string;
    /** The name without its "Barangay " prefix, which every one of them has. */
    label: string;
    households: number;
    west: number;
    south: number;
    east: number;
    north: number;
  };
}

/** What a household with no barangay on file is grouped under. */
export const NO_BARANGAY = "No barangay recorded";

/** The centre and extent of every outline, by barangay name. */
export function barangayPlaces(outlines: readonly OutlineFeature[]): Map<string, BarangayPlace> {
  const places = new Map<string, BarangayPlace>();

  for (const feature of outlines) {
    const name = feature.properties?.name;
    if (typeof name !== "string" || !feature.geometry) continue;

    const polygons = polygonsOf(feature.geometry);
    if (polygons.length === 0) continue;

    // The centre of the largest part. A barangay split by a river into a big
    // piece and a sliver belongs, visually, to the big piece.
    let largest = polygons[0]![0]!;
    for (const polygon of polygons) {
      if (Math.abs(ringArea(polygon[0]!)) > Math.abs(ringArea(largest))) largest = polygon[0]!;
    }

    places.set(name, {
      center: ringCentroid(largest),
      bounds: extent(polygons.flatMap((polygon) => polygon[0] ?? [])),
    });
  }

  return places;
}

/** One point per barangay, counting the households in it. */
export function groupByBarangay(
  households: readonly HouseholdFeature[],
  places: ReadonlyMap<string, BarangayPlace>,
): { type: "FeatureCollection"; features: BarangayGroupFeature[] } {
  const members = new Map<string, Position[]>();

  for (const household of households) {
    const point = positionOf(household.geometry?.coordinates);
    if (!point) continue;

    const recorded = household.properties?.barangayName;
    const name = typeof recorded === "string" && recorded.trim() !== "" ? recorded : NO_BARANGAY;

    const list = members.get(name);
    if (list) list.push(point);
    else members.set(name, [point]);
  }

  const features: BarangayGroupFeature[] = [];

  for (const [name, points] of members) {
    const place = places.get(name) ?? {
      center: mean(points),
      bounds: extent(points),
    };
    const [west, south, east, north] = place.bounds;

    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: place.center },
      properties: {
        name,
        label: name.replace(/^Barangay\s+/i, ""),
        households: points.length,
        west,
        south,
        east,
        north,
      },
    });
  }

  return { type: "FeatureCollection", features };
}

function polygonsOf(geometry: { type: string; coordinates: unknown }): Position[][][] {
  const rings = (value: unknown): Position[][] =>
    Array.isArray(value)
      ? value
          .map((ring) =>
            Array.isArray(ring) ? ring.map(positionOf).filter((p): p is Position => !!p) : [],
          )
          .filter((ring) => ring.length >= 3)
      : [];

  if (geometry.type === "Polygon") {
    const polygon = rings(geometry.coordinates);
    return polygon.length > 0 ? [polygon] : [];
  }
  if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) {
    return geometry.coordinates.map(rings).filter((polygon) => polygon.length > 0);
  }
  return [];
}

function positionOf(value: unknown): Position | null {
  return Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number"
    ? [value[0], value[1]]
    : null;
}

/** Signed area by the shoelace formula, in squared degrees. Only compared. */
function ringArea(ring: readonly Position[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[(i + 1) % ring.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

function ringCentroid(ring: readonly Position[]): Position {
  const area = ringArea(ring);
  // A degenerate ring has no area to weight by; its vertices will do.
  if (Math.abs(area) < 1e-12) return mean(ring);

  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[(i + 1) % ring.length]!;
    const cross = x1 * y2 - x2 * y1;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  return [cx / (6 * area), cy / (6 * area)];
}

function mean(points: readonly Position[]): Position {
  let x = 0;
  let y = 0;
  for (const [px, py] of points) {
    x += px;
    y += py;
  }
  return [x / points.length, y / points.length];
}

function extent(points: readonly Position[]): [number, number, number, number] {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [x, y] of points) {
    west = Math.min(west, x);
    south = Math.min(south, y);
    east = Math.max(east, x);
    north = Math.max(north, y);
  }
  return [west, south, east, north];
}
