import { describe, expect, it } from "vitest";
import { compareBarangayNames, sortByBarangayName } from "@identipet/domain";
import { BARANGAYS } from "@/lib/data/fixtures";

/**
 * The order eighty barangays appear in.
 *
 * Cagayan de Oro has forty named barangays and forty numbered ones — "Barangay
 * 1" through "Barangay 40". Sorted as text they come out 1, 10, 11, … 19, 2,
 * 20, which is how a computer reads them and not how anybody looks for one. In
 * an eighty-item select element that is the difference between finding your
 * barangay and scrolling past it twice.
 */

describe("numbered barangays", () => {
  it("sort by their number, not by their digits", () => {
    const shuffled = ["Barangay 10", "Barangay 2", "Barangay 1", "Barangay 40", "Barangay 9"];
    expect([...shuffled].sort(compareBarangayNames)).toEqual([
      "Barangay 1",
      "Barangay 2",
      "Barangay 9",
      "Barangay 10",
      "Barangay 40",
    ]);
  });

  it("is not what a plain text sort does, which is the point", () => {
    const shuffled = ["Barangay 10", "Barangay 2"];
    expect([...shuffled].sort((a, b) => a.localeCompare(b))).toEqual(["Barangay 10", "Barangay 2"]);
    expect([...shuffled].sort(compareBarangayNames)).toEqual(["Barangay 2", "Barangay 10"]);
  });
});

describe("named barangays", () => {
  it("sort alphabetically", () => {
    const shuffled = ["Barangay Puerto", "Barangay Agusan", "Barangay Carmen"];
    expect([...shuffled].sort(compareBarangayNames)).toEqual([
      "Barangay Agusan",
      "Barangay Carmen",
      "Barangay Puerto",
    ]);
  });

  it("puts a hyphenated name where a reader expects it", () => {
    // Camaman-an and Pigsag-an are real barangays. A code-point sort places the
    // hyphen oddly against letters; `localeCompare` does not.
    const shuffled = ["Barangay Canito-an", "Barangay Camaman-an", "Barangay Carmen"];
    expect([...shuffled].sort(compareBarangayNames)).toEqual([
      "Barangay Camaman-an",
      "Barangay Canito-an",
      "Barangay Carmen",
    ]);
  });

  it("comes after the numbered ones", () => {
    // Not a preference — it falls out of comparing the names, and it is the
    // order the city's own lists use. Asserted so a change to the comparator
    // that reshuffles the whole select element is noticed.
    expect(compareBarangayNames("Barangay 40", "Barangay Agusan")).toBeLessThan(0);
  });
});

describe("the whole city", () => {
  it("orders all eighty without losing or duplicating one", () => {
    const sorted = sortByBarangayName(BARANGAYS);

    expect(sorted).toHaveLength(80);
    expect(new Set(sorted.map((b) => b.id)).size).toBe(80);
    // Sorting returns a new array rather than reordering the fixture list,
    // which is module state every other test reads.
    expect(sorted).not.toBe(BARANGAYS);
  });

  it("starts at Barangay 1 and ends with the last named one", () => {
    const sorted = sortByBarangayName(BARANGAYS);

    expect(sorted[0]!.name).toBe("Barangay 1");
    expect(sorted[39]!.name).toBe("Barangay 40");
    // The fortieth named barangay alphabetically. Asserted by position so a
    // barangay added to the middle of the list is caught here rather than by
    // somebody noticing the dropdown is a row longer.
    expect(sorted[40]!.name).toBe("Barangay Agusan");
    expect(sorted[79]!.name).toBe("Barangay Tumpagon");
  });
});
