import { describe, expect, it } from "vitest";
import {
  OTHER_VACCINE,
  proposeNextDueDate,
  VACCINE_CATALOG,
  vaccineByCode,
  vaccineByName,
  vaccinesFor,
} from "@identipet/domain";

describe("the catalog itself", () => {
  it("has unique codes", () => {
    const codes = VACCINE_CATALOG.map((v) => v.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("has unique names, since the name is what gets stored", () => {
    const names = VACCINE_CATALOG.map((v) => v.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  it("never uses the other sentinel as a real code", () => {
    expect(VACCINE_CATALOG.some((v) => v.code === OTHER_VACCINE)).toBe(false);
  });

  it("gives every vaccine at least one species", () => {
    for (const vaccine of VACCINE_CATALOG) {
      expect(vaccine.species.length).toBeGreaterThan(0);
    }
  });

  it("uses a positive interval or none at all", () => {
    for (const vaccine of VACCINE_CATALOG) {
      if (vaccine.defaultIntervalDays !== null) {
        expect(vaccine.defaultIntervalDays).toBeGreaterThan(0);
      }
    }
  });
});

describe("filtering by species", () => {
  it("offers rabies for both dogs and cats", () => {
    expect(vaccinesFor("dog").map((v) => v.code)).toContain("rabies");
    expect(vaccinesFor("cat").map((v) => v.code)).toContain("rabies");
  });

  it("does not offer a canine-only vaccine for a cat", () => {
    // A mis-click here is undetectable later: the record looks valid.
    expect(vaccinesFor("cat").map((v) => v.code)).not.toContain("dhppil");
    expect(vaccinesFor("cat").map((v) => v.code)).not.toContain("bordetella");
  });

  it("does not offer a feline-only vaccine for a dog", () => {
    expect(vaccinesFor("dog").map((v) => v.code)).not.toContain("fvrcp");
    expect(vaccinesFor("dog").map((v) => v.code)).not.toContain("felv");
  });

  it("still offers something for other species rather than an empty list", () => {
    // An empty list would read as "this animal cannot be vaccinated".
    expect(vaccinesFor("other").length).toBeGreaterThan(0);
  });

  it("excludes inactive entries", () => {
    for (const species of ["dog", "cat", "other"] as const) {
      expect(vaccinesFor(species).every((v) => v.active)).toBe(true);
    }
  });
});

describe("lookup", () => {
  it("finds by name regardless of case or surrounding space", () => {
    expect(vaccineByName("  anti-rabies ")?.code).toBe("rabies");
  });

  it("returns undefined for something not in the catalog", () => {
    expect(vaccineByName("Something the clinic wrote by hand")).toBeUndefined();
  });

  it("finds by code", () => {
    expect(vaccineByCode("fvrcp")?.species).toContain("cat");
  });
});

describe("proposing the next due date", () => {
  it("adds the nominal interval", () => {
    expect(proposeNextDueDate("2026-03-01", vaccineByCode("rabies"))).toBe("2027-03-01");
  });

  it("handles a leap year without drifting", () => {
    expect(proposeNextDueDate("2027-03-01", vaccineByCode("rabies"))).toBe("2028-02-29");
  });

  it("crosses a month boundary correctly on a shorter interval", () => {
    expect(proposeNextDueDate("2026-01-15", vaccineByCode("bordetella"))).toBe("2026-07-16");
  });

  it("proposes nothing for a vaccine with no routine booster", () => {
    expect(
      proposeNextDueDate("2026-03-01", {
        code: "x",
        name: "X",
        species: ["dog"],
        defaultIntervalDays: null,
        active: true,
      }),
    ).toBeNull();
  });

  it("proposes nothing when the vaccine is unknown", () => {
    expect(proposeNextDueDate("2026-03-01", undefined)).toBeNull();
  });

  it("proposes nothing from an unusable date rather than guessing", () => {
    for (const bad of ["", "not a date", "2026-3-1", "01/03/2026", "2026-03"]) {
      expect(proposeNextDueDate(bad, vaccineByCode("rabies"))).toBeNull();
    }
  });

  it("rejects a date that does not exist instead of rolling it forward", () => {
    // Date.UTC turns 2026-02-30 into 2026-03-02 without complaint, which would
    // produce a confident booster date from a date nobody entered.
    expect(proposeNextDueDate("2026-02-30", vaccineByCode("rabies"))).toBeNull();
    expect(proposeNextDueDate("2026-13-01", vaccineByCode("rabies"))).toBeNull();
  });

  it("does not shift by a day across a DST boundary", () => {
    // Philippine time has no DST, but the machine running this might. Doing the
    // arithmetic in local time would move this result by a day in such a zone.
    expect(proposeNextDueDate("2026-03-07", vaccineByCode("deworm"))).toBe("2026-06-05");
    expect(proposeNextDueDate("2026-10-31", vaccineByCode("deworm"))).toBe("2027-01-29");
  });
});
