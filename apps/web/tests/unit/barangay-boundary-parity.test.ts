import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BARANGAYS } from "@/lib/data/fixtures";
import fixtureBoundaries from "@/lib/data/barangay-boundaries.json";

/**
 * The two copies of the barangay outlines, held together.
 *
 * There is one source: `supabase/reference/psgc-cdo-barangay-boundaries.geojson`,
 * from the NAMRIA/PSA COD-AB dataset. Migration 022 is generated from it and
 * loads it into PostgreSQL; `apps/web/src/lib/data/barangay-boundaries.json` is
 * a copy of it that the fixtures backend serves, because a Next build cannot
 * resolve an import reaching out of the app root.
 *
 * Two copies of anything drift, and this pair would drift silently: the map
 * would draw one set of districts against Supabase and a different set against
 * fixtures, and both would look entirely plausible. The same reasoning already
 * governs the barangay LIST, which lives in fixtures.ts and in migration SQL
 * with `reference-data-parity.test.ts` holding them together. This is that
 * arrangement for the geometry.
 *
 * ## What this file does not claim
 *
 * Nothing here says the outlines are accurate. Migration 034 replaced 022's
 * simplified set with the current release, and says precisely how uneven it
 * is: twelve barangays drawn to 20 m or better, thirteen still coarser than
 * 100 m. This test only says the two copies are the same thing.
 */

interface Feature {
  properties: { code: string; name: string; psgc: string };
  geometry: { type: string; coordinates: unknown };
}

const reference = JSON.parse(
  readFileSync(
    join(
      process.cwd(),
      "..",
      "..",
      "supabase",
      "reference",
      "psgc-cdo-barangay-boundaries.geojson",
    ),
    "utf8",
  ),
) as { features: Feature[] };

const fixtures = fixtureBoundaries as unknown as { features: Feature[] };

describe("the fixtures copy of the outlines", () => {
  it("is byte-for-byte the reference file", () => {
    /*
      Compared as serialised JSON rather than field by field. A coordinate
      nudged in one copy and not the other is exactly the drift this exists to
      catch, and a structural comparison that stops at codes and names would
      let it through.
    */
    expect(JSON.stringify(fixtures)).toBe(JSON.stringify(reference));
  });
});

describe("the outlines", () => {
  it("cover every barangay in the register, and only those", () => {
    const registered = new Set(BARANGAYS.map((b) => b.code));
    const drawn = fixtures.features.map((f) => f.properties.code);

    expect(drawn).toHaveLength(80);
    expect(new Set(drawn).size).toBe(80);
    // Directed both ways so a failure names the barangay rather than the
    // difference between two eighty-item lists.
    expect(drawn.filter((c) => !registered.has(c)).sort()).toEqual([]);
    expect([...registered].filter((c) => !drawn.includes(c)).sort()).toEqual([]);
  });

  it("carries the PSGC code each outline came in under", () => {
    // The audit trail back to the source. Without it, checking this geometry
    // against a refreshed NAMRIA release means matching on names again, which
    // is what produced the Canitoan/Canito-an slip in the first place.
    // Ten-digit region prefix, as the v03 release writes it (PH1004305001);
    // the release behind migration 022 wrote PH104305001.
    for (const f of fixtures.features) {
      expect(f.properties.psgc).toMatch(/^PH1004305\d{3}$/);
    }
    expect(new Set(fixtures.features.map((f) => f.properties.psgc)).size).toBe(80);
  });

  it("is polygon geometry, not points somebody rounded to a centre", () => {
    for (const f of fixtures.features) {
      expect(["Polygon", "MultiPolygon"]).toContain(f.geometry.type);
    }
  });
});
