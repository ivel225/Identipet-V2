import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import cityOutline from "@/components/map/city-outline.json";
import boundaries from "@/lib/data/barangay-boundaries.json";

/**
 * One description of how big Cagayan de Oro is.
 *
 * `CITY_BOUNDS` exists twice: in the map config, where it stops a map being
 * panned into the bay, and in the boundary importer, where it refuses a file
 * with transposed coordinates. The importer's comment already records one
 * time the two disagreed and the authoritative file was refused for it. This
 * holds them equal, and holds both to the outlines they have to contain.
 *
 * Both are read as source rather than imported: `config.ts` starts MapLibre's
 * worker on import and the importer shells out to Docker.
 */

const WEB = join(import.meta.dirname, "../..");

function configBounds(): number[] {
  const source = readFileSync(join(WEB, "src/components/map/config.ts"), "utf8");
  const match =
    /CITY_BOUNDS[^=]*=\s*\[\s*\[([\d.]+),\s*([\d.]+)\],\s*\[([\d.]+),\s*([\d.]+)\],?\s*\]/.exec(
      source,
    );
  if (!match) throw new Error("CITY_BOUNDS not found in config.ts");
  const [west, south, east, north] = match.slice(1).map(Number);
  return [west!, south!, east!, north!];
}

function importerBounds(): number[] {
  const source = readFileSync(join(WEB, "../../supabase/import-barangay-boundaries.mjs"), "utf8");
  const match =
    /const CITY_BOUNDS = \{ west: ([\d.]+), east: ([\d.]+), south: ([\d.]+), north: ([\d.]+) \}/.exec(
      source,
    );
  if (!match) throw new Error("CITY_BOUNDS not found in import-barangay-boundaries.mjs");
  const [west, east, south, north] = match.slice(1).map(Number);
  return [west!, south!, east!, north!];
}

type Ring = [number, number][];
const cityRing = (cityOutline as unknown as { coordinates: Ring[] }).coordinates[0]!;
const barangayRings = (
  boundaries as unknown as { features: { geometry: { coordinates: Ring[] } }[] }
).features.flatMap((f) => f.geometry.coordinates);

describe("CITY_BOUNDS", () => {
  it("is the same envelope in the map config and in the importer", () => {
    expect(importerBounds()).toEqual(configBounds());
  });

  it("contains the city outline and every barangay outline", () => {
    const [west, south, east, north] = configBounds();
    for (const [longitude, latitude] of [...cityRing, ...barangayRings.flat()]) {
      expect(longitude).toBeGreaterThanOrEqual(west!);
      expect(longitude).toBeLessThanOrEqual(east!);
      expect(latitude).toBeGreaterThanOrEqual(south!);
      expect(latitude).toBeLessThanOrEqual(north!);
    }
  });

  it("is not a guess many times the size of the city", () => {
    // The envelope this replaced reached 25 km past the city on three sides.
    // Slack of a few kilometres keeps a pan from snapping at the coast; more
    // than about ten is a map that can still be dragged out to sea.
    const [west, south, east, north] = configBounds();
    const longitudes = cityRing.map(([longitude]) => longitude);
    const latitudes = cityRing.map(([, latitude]) => latitude);
    expect(Math.min(...longitudes) - west!).toBeLessThan(0.1);
    expect(east! - Math.max(...longitudes)).toBeLessThan(0.1);
    expect(Math.min(...latitudes) - south!).toBeLessThan(0.1);
    expect(north! - Math.max(...latitudes)).toBeLessThan(0.1);
  });
});
