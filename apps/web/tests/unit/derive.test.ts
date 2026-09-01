import { describe, expect, it } from "vitest";
import { ageInMonths, formatAge, vaccinationStanding } from "@identipet/domain";
import type { VaccinationRecord } from "@identipet/domain";

const NOW = new Date("2026-08-31T00:00:00Z");

describe("ageInMonths", () => {
  it("counts whole months", () => {
    expect(ageInMonths("2024-08-31", NOW)).toBe(24);
    expect(ageInMonths("2026-02-28", NOW)).toBe(6);
    expect(ageInMonths("2026-08-01", NOW)).toBe(0);
  });

  it("does not round a partial month up", () => {
    // One day short of three months must still read as two.
    expect(ageInMonths("2026-06-01", NOW)).toBe(2);
  });

  it("returns null for an unknown birth date, rather than zero", () => {
    // Rescued and surrendered animals frequently have no known birth date.
    // Reporting them as newborns would be a clinical error.
    expect(ageInMonths(null, NOW)).toBeNull();
  });

  it("returns null for an unparseable date", () => {
    expect(ageInMonths("not-a-date", NOW)).toBeNull();
  });

  it("returns null for a future date rather than a negative age", () => {
    expect(ageInMonths("2027-01-01", NOW)).toBeNull();
  });
});

describe("formatAge", () => {
  it.each([
    ["2024-08-31", "2 years"],
    ["2025-05-31", "1 year 3 months"],
    ["2026-07-31", "1 month"],
    ["2026-08-31", "0 months"],
    [null, "Unknown"],
  ])("%s → %s", (birth, expected) => {
    expect(formatAge(birth, NOW)).toBe(expected);
  });
});

function record(overrides: Partial<VaccinationRecord>): VaccinationRecord {
  return {
    id: "v1",
    petId: "p1",
    vaccineName: "Anti-Rabies",
    dateAdministered: "2026-01-01",
    nextDueDate: null,
    dose: null,
    manufacturer: null,
    batchLot: null,
    administeredBy: null,
    facility: null,
    notes: null,
    correctedFromId: null,
    correctionReason: null,
    archivedAt: null,
    archiveReason: null,
    ...overrides,
  };
}

describe("vaccinationStanding", () => {
  it("reports 'none' with no records", () => {
    expect(vaccinationStanding([], NOW)).toBe("none");
  });

  it("reports 'none' when no record has a due date", () => {
    expect(vaccinationStanding([record({ nextDueDate: null })], NOW)).toBe("none");
  });

  it("reports 'current' when the soonest due date is comfortably ahead", () => {
    expect(vaccinationStanding([record({ nextDueDate: "2027-01-01" })], NOW)).toBe("current");
  });

  it("reports 'due_soon' inside the 30-day window", () => {
    expect(vaccinationStanding([record({ nextDueDate: "2026-09-15" })], NOW)).toBe("due_soon");
  });

  it("reports 'overdue' past the due date", () => {
    expect(vaccinationStanding([record({ nextDueDate: "2026-08-01" })], NOW)).toBe("overdue");
  });

  it("takes the WORST standing, not an average", () => {
    // A pet current on one vaccine and overdue on another is overdue. Staff
    // need the risk, not a flattering summary.
    const records = [
      record({ id: "a", nextDueDate: "2027-06-01" }),
      record({ id: "b", nextDueDate: "2026-01-01" }),
    ];
    expect(vaccinationStanding(records, NOW)).toBe("overdue");
  });

  it("ignores archived records", () => {
    const records = [
      record({ id: "a", nextDueDate: "2026-01-01", archivedAt: "2026-02-01T00:00:00Z" }),
      record({ id: "b", nextDueDate: "2027-06-01" }),
    ];
    expect(vaccinationStanding(records, NOW)).toBe("current");
  });
});
