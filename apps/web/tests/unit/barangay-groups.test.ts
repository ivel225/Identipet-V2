import { describe, expect, it } from "vitest";
import { barangayPlaces, groupByBarangay, NO_BARANGAY } from "@/components/map/barangay-groups";

const square = (west: number, south: number, size: number) => [
  [west, south],
  [west + size, south],
  [west + size, south + size],
  [west, south + size],
  [west, south],
];

const outlines = [
  {
    geometry: { type: "Polygon", coordinates: [square(124.6, 8.4, 0.02)] },
    properties: { name: "Barangay Carmen" },
  },
  {
    // A big piece and a sliver: the centre belongs to the big piece.
    geometry: {
      type: "MultiPolygon",
      coordinates: [[square(124.7, 8.45, 0.001)], [square(124.65, 8.45, 0.04)]],
    },
    properties: { name: "Barangay Lapasan" },
  },
];

const household = (lng: number, lat: number, barangayName: string | null) => ({
  geometry: { coordinates: [lng, lat] },
  properties: { barangayName },
});

describe("households gathered into their barangay", () => {
  const places = barangayPlaces(outlines);

  it("places a barangay at the centre of its outline", () => {
    const carmen = places.get("Barangay Carmen")!;
    expect(carmen.center[0]).toBeCloseTo(124.61, 6);
    expect(carmen.center[1]).toBeCloseTo(8.41, 6);
    // Compared loosely: the corners are sums of degrees, so 124.6 + 0.02 is
    // 124.61999999999999 and an exact match would be asserting on binary
    // floating point rather than on the extent.
    const [west, south, east, north] = carmen.bounds;
    expect(west).toBeCloseTo(124.6, 6);
    expect(south).toBeCloseTo(8.4, 6);
    expect(east).toBeCloseTo(124.62, 6);
    expect(north).toBeCloseTo(8.42, 6);
  });

  it("uses the largest part of a barangay split in two", () => {
    const lapasan = places.get("Barangay Lapasan")!;
    expect(lapasan.center[0]).toBeCloseTo(124.67, 6);
    expect(lapasan.center[1]).toBeCloseTo(8.47, 6);
  });

  it("counts households per barangay and keeps the bubble on the outline, not on them", () => {
    const { features } = groupByBarangay(
      [
        household(124.601, 8.401, "Barangay Carmen"),
        household(124.602, 8.402, "Barangay Carmen"),
        household(124.66, 8.46, "Barangay Lapasan"),
      ],
      places,
    );

    const carmen = features.find((f) => f.properties.name === "Barangay Carmen")!;
    expect(carmen.properties.households).toBe(2);
    expect(carmen.properties.label).toBe("Carmen");
    expect(carmen.geometry.coordinates[0]).toBeCloseTo(124.61, 6);

    expect(
      features.find((f) => f.properties.name === "Barangay Lapasan")!.properties.households,
    ).toBe(1);
  });

  it("falls back to the households' own average without an outline or a barangay", () => {
    const { features } = groupByBarangay(
      [
        household(124.5, 8.3, null),
        household(124.7, 8.5, ""),
        household(124.6, 8.4, "Barangay Nowhere"),
      ],
      places,
    );

    const none = features.find((f) => f.properties.name === NO_BARANGAY)!;
    expect(none.properties.households).toBe(2);
    expect(none.geometry.coordinates[0]).toBeCloseTo(124.6, 6);
    expect(none.geometry.coordinates[1]).toBeCloseTo(8.4, 6);

    const unknown = features.find((f) => f.properties.name === "Barangay Nowhere")!;
    expect(unknown.geometry.coordinates).toEqual([124.6, 8.4]);
  });

  it("skips a household with no usable point", () => {
    const { features } = groupByBarangay(
      [{ geometry: null, properties: { barangayName: "Barangay Carmen" } }],
      places,
    );
    expect(features).toHaveLength(0);
  });
});
