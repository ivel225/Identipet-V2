import { describe, expect, it } from "vitest";
import {
  containsPoint,
  distanceToEdgeM,
  PIN_BOUNDARY_SLACK_M,
  pinAdvice,
  placePoint,
  type PolygonGeometry,
} from "@identipet/domain";
import cityOutline from "@/components/map/city-outline.json";
import boundaries from "@/lib/data/barangay-boundaries.json";

/**
 * The household pin check: a point compared with the barangay on its record
 * and with the city.
 *
 * Tested twice over. Against squares, where the right answer can be worked out
 * by hand, so a wrong answer names the rule that broke. And against the real
 * outlines, because a crossing test that is right about squares and wrong about
 * a coastline with ten thousand vertices is exactly the kind of right that does
 * not help anybody.
 */

/** A square about 1.1 km a side, with a 220 m hole in the middle. */
const SQUARE: PolygonGeometry = {
  type: "Polygon",
  coordinates: [
    [
      [124.6, 8.4],
      [124.61, 8.4],
      [124.61, 8.41],
      [124.6, 8.41],
      [124.6, 8.4],
    ],
    [
      [124.604, 8.404],
      [124.604, 8.406],
      [124.606, 8.406],
      [124.606, 8.404],
      [124.604, 8.404],
    ],
  ],
};

const city = cityOutline as unknown as PolygonGeometry;
type Feature = { properties: { code: string; name: string }; geometry: PolygonGeometry };
const barangays = (boundaries as unknown as { features: Feature[] }).features;
const named = (code: string) => barangays.find((f) => f.properties.code === code)!;

describe("containsPoint", () => {
  it("is true inside the exterior ring", () => {
    expect(containsPoint(SQUARE, 124.601, 8.401)).toBe(true);
  });

  it("is false outside it", () => {
    expect(containsPoint(SQUARE, 124.62, 8.401)).toBe(false);
  });

  it("is false inside a hole, which is outside the area", () => {
    expect(containsPoint(SQUARE, 124.605, 8.405)).toBe(false);
  });
});

describe("distanceToEdgeM", () => {
  it("measures to the nearest edge in metres", () => {
    // 0.001 degrees of longitude east of the square, at 8.405 N: about 110 m.
    expect(distanceToEdgeM(SQUARE, 124.611, 8.405)).toBeGreaterThan(105);
    expect(distanceToEdgeM(SQUARE, 124.611, 8.405)).toBeLessThan(115);
  });
});

describe("placePoint", () => {
  it("does not report a point just over the line", () => {
    // About 11 m east: well inside the slack, so no warning is due.
    const placement = placePoint(SQUARE, 124.6101, 8.405, null);
    expect(placement.kind).toBe("within_margin");
  });

  it("reports a point past the slack", () => {
    const placement = placePoint(SQUARE, 124.611, 8.405, null);
    expect(placement.kind).toBe("outside");
  });

  it("widens the margin for a coarse reading rather than raising a false alarm", () => {
    // The same 110 m point, taken with a 150 m fix, could be inside.
    expect(placePoint(SQUARE, 124.611, 8.405, 150).kind).toBe("within_margin");
    expect(PIN_BOUNDARY_SLACK_M).toBeLessThan(110);
  });
});

describe("pinAdvice", () => {
  const carmen = named("CDO-CARMEN");

  it("says nothing about a point inside its own barangay", () => {
    expect(
      pinAdvice({
        longitude: 124.63,
        latitude: 8.47,
        accuracyM: 10,
        city,
        barangay: { name: carmen.properties.name, geometry: carmen.geometry },
      }),
    ).toBeNull();
  });

  it("names the barangay on the record when the point is elsewhere", () => {
    const advice = pinAdvice({
      longitude: 124.66,
      latitude: 8.48,
      accuracyM: 10,
      city,
      barangay: { name: carmen.properties.name, geometry: carmen.geometry },
    });
    expect(advice).toMatch(/outside Barangay Carmen/);
    expect(advice).toMatch(/can still be saved/);
  });

  it("reports the city first, because it explains the barangay", () => {
    const advice = pinAdvice({
      longitude: 124.65,
      latitude: 8.56,
      accuracyM: null,
      city,
      barangay: { name: carmen.properties.name, geometry: carmen.geometry },
    });
    expect(advice).toMatch(/outside Cagayan de Oro/);
    expect(advice).not.toMatch(/Barangay Carmen/);
  });

  it("leaves a pair that is not coordinates at all to the form's own error", () => {
    expect(
      pinAdvice({ longitude: 124.63, latitude: 124.63, accuracyM: null, city, barangay: null }),
    ).toBeNull();
  });
});

describe("against the real outlines", () => {
  it("puts every barangay's own vertices inside the city, within the margin", () => {
    /*
      The city outline is simplified for the browser and the barangay outlines
      are not, so their shared edge disagrees by up to the simplification
      tolerance. A real boundary point must never read as outside the city.
    */
    for (const feature of barangays) {
      for (const [longitude, latitude] of feature.geometry.coordinates[0]!) {
        expect(placePoint(city, longitude, latitude, null).kind, feature.properties.code).not.toBe(
          "outside",
        );
      }
    }
  });

  it("puts the seeded household inside Barangay Carmen", () => {
    expect(containsPoint(named("CDO-CARMEN").geometry, 124.63, 8.47)).toBe(true);
  });
});
