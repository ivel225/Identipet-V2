import { describe, expect, it } from "vitest";
import { accuracyCircle } from "@/components/map/accuracy-circle";

/**
 * The circle drawn around a GPS reading has to be the size the reading says,
 * or it is a decoration that happens to be round.
 */

/** Great-circle metres, independent of the flat approximation under test. */
function metres(a: readonly [number, number], b: readonly [number, number]): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b[1] - a[1]) * rad) / 2) ** 2 +
    Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(((b[0] - a[0]) * rad) / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(h));
}

describe("accuracyCircle", () => {
  const centre = [124.6459, 8.4772] as const;

  it("puts every vertex at the reported radius, to within one percent", () => {
    for (const radius of [8, 64, 450]) {
      const circle = accuracyCircle(centre[0], centre[1], radius)!;
      for (const vertex of circle.coordinates[0]!) {
        expect(Math.abs(metres(centre, vertex) - radius) / radius).toBeLessThan(0.01);
      }
    }
  });

  it("is a closed ring", () => {
    const ring = accuracyCircle(centre[0], centre[1], 30)!.coordinates[0]!;
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect(ring).toHaveLength(65);
  });

  it("draws nothing for a point with no measured accuracy", () => {
    // A hand-placed pin has none, and a circle around it would be invented.
    expect(accuracyCircle(centre[0], centre[1], null)).toBeNull();
    expect(accuracyCircle(centre[0], centre[1], undefined)).toBeNull();
    expect(accuracyCircle(centre[0], centre[1], 0)).toBeNull();
    expect(accuracyCircle(centre[0], centre[1], Number.NaN)).toBeNull();
  });
});
