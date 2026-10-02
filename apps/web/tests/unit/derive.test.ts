import { describe, expect, it } from "vitest";
import { ageInMonths, dueVaccines, formatAge, vaccinationStanding } from "@identipet/domain";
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

describe("age across the eight hours UTC and Cagayan de Oro disagree", () => {
  /**
   * The fifth appearance of one defect, in the one shape the earlier four
   * fixes could not reach.
   *
   * `pets.birth_date` validation, vaccination standing, the map's date filters
   * and three date displays were all corrected to measure the pilot's day.
   * `ageInMonths` was a DERIVATION rather than a validation or a display, so
   * nothing pointed at it, and it went on computing entirely in UTC: `born` at
   * UTC midnight against `now.getUTCFullYear/Month/Date()`.
   *
   * The city is UTC+8, so for the first eight hours of every local day the UTC
   * date is still yesterday's. Both consequences below were measured before
   * being fixed, not reasoned about.
   */

  /** 23:00 UTC on the 6th — 07:00 on the 7th in Cagayan de Oro. */
  const EARLY_MORNING = new Date("2026-09-06T23:00:00Z");
  /** 04:00 UTC on the 7th — midday on the 7th locally. The two agree here. */
  const MIDDAY = new Date("2026-09-07T04:00:00Z");

  it("an animal born today is nought months old, not unknown", () => {
    /*
      It read "Unknown", because the birth date was strictly after a `now` that
      had not yet reached midnight UTC. Registering such an animal was fixed
      once already -- `pets.birth_date` carried this hole in its own rule -- so
      the record saved and then its age refused to resolve.
    */
    expect(ageInMonths("2026-09-07", EARLY_MORNING)).toBe(0);
    expect(formatAge("2026-09-07", EARLY_MORNING)).toBe("0 months");
  });

  it("an animal turning three months today reads three, not two", () => {
    /*
      The consequential one. Three months is the usual threshold for a first
      rabies dose, so the screen that answers "is this animal old enough"
      answered no on the morning it became yes -- and answered yes after eight,
      which makes it look like somebody mistyped rather than like a defect.
    */
    expect(ageInMonths("2026-06-07", EARLY_MORNING)).toBe(3);
  });

  it("gives the same answer at seven in the morning and at midday", () => {
    // The property underneath both: age changes when the local date changes,
    // and at no other time.
    for (const born of ["2026-09-07", "2026-06-07", "2024-09-07", "2026-08-08"]) {
      expect(ageInMonths(born, EARLY_MORNING), born).toBe(ageInMonths(born, MIDDAY));
    }
  });

  it("still refuses a date that is genuinely in the future here", () => {
    // The other end. A rule that simply stopped refusing future dates would
    // satisfy the first test and report ages for animals not yet born.
    expect(ageInMonths("2026-09-08", EARLY_MORNING)).toBeNull();
    expect(formatAge("2026-12-25", MIDDAY)).toBe("Unknown");
  });

  it("still refuses a malformed date rather than reading part of it", () => {
    // `pilotToday` returns a string and the comparison is string-wise, so a
    // shape check has to come first or "2026-9-7" would compare as though it
    // were a date and produce a confident wrong number.
    for (const bad of ["not-a-date", "2026-9-7", "2026-09", "", "20260907"]) {
      expect(ageInMonths(bad, MIDDAY), bad).toBeNull();
    }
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
      record({ id: "a", vaccineName: "Anti-Rabies", nextDueDate: "2027-06-01" }),
      record({ id: "b", vaccineName: "DHPP", nextDueDate: "2026-01-01" }),
    ];
    expect(vaccinationStanding(records, NOW)).toBe("overdue");
  });

  /*
    The defect that would have made the Overdue list wrong. Recording a booster
    leaves the earlier dose on file with its old due date, and the soonest due
    date across every dose kept that one in play — a dog boosted on time read
    "Overdue" for good.
  */
  it("lets a booster settle the dose before it", () => {
    const records = [
      record({ id: "first", dateAdministered: "2025-07-01", nextDueDate: "2026-07-01" }),
      record({ id: "booster", dateAdministered: "2026-06-25", nextDueDate: "2027-06-25" }),
    ];
    expect(vaccinationStanding(records, NOW)).toBe("current");
  });

  it("treats a latest dose with no booster as a completed course", () => {
    const records = [
      record({ id: "first", dateAdministered: "2025-07-01", nextDueDate: "2026-07-01" }),
      record({ id: "final", dateAdministered: "2026-06-25", nextDueDate: null }),
    ];
    expect(vaccinationStanding(records, NOW)).toBe("none");
  });

  it("matches a vaccine typed two ways as the same vaccine", () => {
    const records = [
      record({
        id: "a",
        vaccineName: "Anti-Rabies",
        dateAdministered: "2025-07-01",
        nextDueDate: "2026-07-01",
      }),
      record({
        id: "b",
        vaccineName: " anti-rabies ",
        dateAdministered: "2026-06-25",
        nextDueDate: "2027-06-25",
      }),
    ];
    expect(vaccinationStanding(records, NOW)).toBe("current");
  });

  it("still reports an overdue vaccine beside a boosted one", () => {
    const records = [
      record({ id: "r1", dateAdministered: "2025-07-01", nextDueDate: "2026-07-01" }),
      record({ id: "r2", dateAdministered: "2026-06-25", nextDueDate: "2027-06-25" }),
      record({
        id: "d1",
        vaccineName: "DHPP",
        dateAdministered: "2025-05-01",
        nextDueDate: "2026-05-01",
      }),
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

describe("dueVaccines", () => {
  it("lists what needs action, soonest first, and nothing that does not", () => {
    const records = [
      record({ id: "r", vaccineName: "Anti-Rabies", nextDueDate: "2026-09-15" }),
      record({ id: "d", vaccineName: "DHPP", nextDueDate: "2026-08-01" }),
      record({ id: "l", vaccineName: "Leptospirosis", nextDueDate: "2027-03-01" }),
    ];
    expect(dueVaccines(records, NOW)).toEqual([
      { vaccineName: "DHPP", nextDueDate: "2026-08-01", standing: "overdue" },
      { vaccineName: "Anti-Rabies", nextDueDate: "2026-09-15", standing: "due_soon" },
    ]);
  });

  // The list and the badge must agree, or an animal sits on the overdue list
  // wearing a green badge.
  it("drops a dose a booster has already followed", () => {
    const records = [
      record({ id: "first", dateAdministered: "2025-07-01", nextDueDate: "2026-07-01" }),
      record({ id: "booster", dateAdministered: "2026-06-25", nextDueDate: "2027-06-25" }),
    ];
    expect(dueVaccines(records, NOW)).toEqual([]);
    expect(vaccinationStanding(records, NOW)).toBe("current");
  });
});
