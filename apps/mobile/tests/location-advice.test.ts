import { describe, expect, it } from "vitest";
import { pinAdvice } from "@identipet/domain";
import { CITY_OUTLINE } from "@identipet/domain/city-outline";

/**
 * The field app warns about a fix outside the city, with the web form's words.
 *
 * Checked here rather than trusted from the web suite because the outline
 * reaches this app through its own entry point, `@identipet/domain/city-outline`,
 * and a subpath that resolves for Next and not for this package would leave
 * the screen importing nothing — a build error at best, and at worst a check
 * that silently has no city to compare against.
 */

function advise(longitude: number, latitude: number, accuracyM: number | null = 12) {
  return pinAdvice({ longitude, latitude, accuracyM, city: CITY_OUTLINE, barangay: null });
}

describe("the location advice on the capture screen", () => {
  it("has a real outline to compare against", () => {
    expect(CITY_OUTLINE.coordinates[0]!.length).toBeGreaterThan(500);
  });

  it("says nothing about a fix taken in the city", () => {
    // Barangay Carmen, near the river.
    expect(advise(124.63, 8.47)).toBeNull();
  });

  it("warns about a fix out in Macajalar Bay, and says it can still be saved", () => {
    const advice = advise(124.65, 8.56);
    expect(advice).toMatch(/outside Cagayan de Oro/);
    expect(advice).toMatch(/can still be saved/);
  });

  it("names no barangay, because a household registered in the field has none yet", () => {
    expect(advise(124.65, 8.56)).not.toMatch(/Barangay/);
  });
});
