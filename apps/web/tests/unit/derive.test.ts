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

/**
 * The overdue boundary, across a single day in Cagayan de Oro.
 *
 * The boundary had no test, and the mutation harness said so: moving it by a
 * day changed nothing any assertion noticed. Every existing case sits weeks
 * from the edge, which is where the interesting behaviour is.
 *
 * What the test then found is the project's third UTC-versus-Manila mistake.
 * Standing compared UTC midnight of the due date against `Date.now()`, so how
 * many days remained depended on the time of day — and the pilot is UTC+8. A
 * dose due TODAY read "Due soon" until eight in the morning and "Overdue" for
 * the rest of it: the same animal, the same day, changing category mid-morning
 * with nothing having happened.
 *
 * It was also wrong in the same direction all day. A dose due today is not
 * past its due date. Overdue starts the day after — and which of those two
 * words appears decides whether an animal joins the chase-now list or the
 * follow-up-later one.
 */
describe("the overdue boundary", () => {
  /** An instant, given a wall-clock time in Cagayan de Oro. */
  const manila = (date: string, time: string) => new Date(`${date}T${time}:00+08:00`);

  it("does not depend on the time of day", () => {
    // The whole defect in one assertion. Any of these differing means the
    // badge changes while nobody is looking.
    for (const at of ["00:30", "07:30", "08:30", "12:00", "16:30", "23:30"]) {
      expect(
        vaccinationStanding([record({ nextDueDate: "2026-09-06" })], manila("2026-09-06", at)),
      ).toBe("due_soon");
    }
  });

  it("calls a dose due today 'due soon', not overdue", () => {
    // Due today has not been missed. It is the last day to give it.
    expect(
      vaccinationStanding([record({ nextDueDate: "2026-09-06" })], manila("2026-09-06", "09:00")),
    ).toBe("due_soon");
  });

  it("calls a dose due yesterday overdue, from first thing", () => {
    // And the day after, it IS missed — including at half past midnight, when
    // UTC still thinks it is the previous afternoon.
    for (const at of ["00:30", "09:00", "23:30"]) {
      expect(
        vaccinationStanding([record({ nextDueDate: "2026-09-05" })], manila("2026-09-06", at)),
      ).toBe("overdue");
    }
  });

  it("holds the far edge of the due-soon window too", () => {
    // Thirty days out is due soon; thirty-one is current. Asserted so the
    // window cannot quietly widen or narrow by a day.
    const at = manila("2026-09-06", "09:00");
    expect(vaccinationStanding([record({ nextDueDate: "2026-10-06" })], at)).toBe("due_soon");
    expect(vaccinationStanding([record({ nextDueDate: "2026-10-07" })], at)).toBe("current");
  });
});
