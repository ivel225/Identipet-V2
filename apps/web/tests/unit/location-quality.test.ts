import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { POOR_FIX_ACCURACY_M, accuracyAdvice, classifyAccuracy } from "@identipet/domain";

/**
 * The two apps must agree about what counts as a poor GPS fix.
 *
 * The threshold used to be written three times: once in the web capture
 * component, once in the mobile screen's boolean, and a third time in the
 * prose the mobile screen showed the user. Three copies of a number is three
 * numbers. Someone tightening 100 m to 50 m would have changed one or two of
 * them, and the same household would then be recorded as an acceptable fix by
 * the phone at the door and a poor one by the desk in the office — with the
 * user told a figure that matched neither.
 *
 * The behavioural assertions below are the contract. The source scan after
 * them is what stops the duplication coming back: sharing the constant is
 * worth nothing if a later edit quietly reintroduces a literal beside it.
 */

describe("classifying a GPS reading", () => {
  it("treats a typical outdoor fix as usable", () => {
    expect(classifyAccuracy(8)).toBe("usable");
  });

  it("treats a wifi-triangulated indoor fix as poor", () => {
    expect(classifyAccuracy(450)).toBe("poor");
  });

  it("puts the boundary itself on the usable side", () => {
    // The rule is "worse than 100 m", not "100 m or worse". Stated explicitly
    // because an off-by-one here silently changes which readings get a warning.
    expect(classifyAccuracy(POOR_FIX_ACCURACY_M)).toBe("usable");
    expect(classifyAccuracy(POOR_FIX_ACCURACY_M + 1)).toBe("poor");
  });

  it("says nothing when there is no reading to judge", () => {
    // A device that reports no accuracy is not the same as a bad fix, and
    // warning about one that was never taken would be noise.
    expect(classifyAccuracy(null)).toBeNull();
    expect(classifyAccuracy(undefined)).toBeNull();
    expect(classifyAccuracy(Number.NaN)).toBeNull();
  });
});

describe("the advice shown to whoever took the reading", () => {
  it("is withheld for a good fix", () => {
    expect(accuracyAdvice(12)).toBeNull();
  });

  it("names the threshold and gives the action that usually fixes it", () => {
    const advice = accuracyAdvice(600);
    expect(advice).toContain(String(POOR_FIX_ACCURACY_M));
    // "Poor accuracy" tells someone their reading is bad. The reason a fix is
    // this coarse is almost always that it came from wifi rather than
    // satellites, so the useful instruction is to step outside.
    expect(advice).toMatch(/outside/i);
  });
});

describe("neither app carries its own copy of the threshold", () => {
  const SOURCES = [
    "apps/web/src/components/location/location-capture.tsx",
    "apps/mobile/src/screens/LocationCaptureScreen.tsx",
  ];

  for (const relative of SOURCES) {
    it(`${relative} defers to the shared rule`, () => {
      const source = readFileSync(join(import.meta.dirname, "../../../../", relative), "utf8");

      /*
        Any comparison of an accuracy value against a literal is the defect
        this test exists to prevent, whatever the number happens to be.
      */
      const inlineComparison = /accuracyM\s*[<>]=?\s*\d/;
      expect(
        inlineComparison.test(source),
        `${relative} compares accuracy against a hard-coded number instead of using classifyAccuracy/accuracyAdvice`,
      ).toBe(false);

      expect(
        source.includes("accuracyAdvice") || source.includes("classifyAccuracy"),
        `${relative} should reach the shared rule through @identipet/domain`,
      ).toBe(true);
    });
  }
});
