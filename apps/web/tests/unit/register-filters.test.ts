import { describe, expect, it } from "vitest";
import {
  hasRegisterFilters,
  parseRegisterFilters,
  registerFilterParams,
} from "@/lib/data/register-filters";

const barangays = [{ id: "barangay-one" }];

describe("register filter state", () => {
  it("accepts the two shared filters and keeps them in pagination links", () => {
    const filters = parseRegisterFilters(
      { q: " Reyes ", barangay: "barangay-one", status: "verified" },
      barangays,
    );
    expect(filters).toEqual({
      query: "Reyes",
      barangayId: "barangay-one",
      status: "verified",
      species: undefined,
    });
    expect(hasRegisterFilters(filters)).toBe(true);
    expect(registerFilterParams(filters, 10)).toEqual({
      q: "Reyes",
      barangay: "barangay-one",
      status: "verified",
      species: undefined,
      pageSize: "10",
    });
  });

  it("accepts species on Pets only", () => {
    expect(parseRegisterFilters({ species: "dog" }, barangays, true).species).toBe("dog");
    expect(hasRegisterFilters(parseRegisterFilters({ species: "dog" }, barangays))).toBe(false);
  });

  it("ignores disabled, ambiguous and unknown filter values", () => {
    const filters = parseRegisterFilters(
      { q: ["A", "B"], barangay: "different", status: "", species: "banana" },
      barangays,
      true,
    );
    expect(hasRegisterFilters(filters)).toBe(false);
  });
});
