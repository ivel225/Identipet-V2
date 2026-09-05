import { describe, expect, it } from "vitest";
import { petInputSchema, vaccinationInputSchema } from "@identipet/domain";

/**
 * The date rules the register shares with PostgreSQL.
 *
 * `schemas.ts` says the CHECK constraints in `supabase/migrations/` are the
 * final authority and that "where they disagree, the database wins and this
 * file is the bug". These are the assertions that hold one of those rules to
 * that promise — and the mutation harness is what showed it needed them: the
 * whole validation layer had no unit test and no mutation entry, and this
 * guard survived being deleted.
 *
 * ## The specific rule, and why it is not pedantry
 *
 * `new Date("2026-02-31T00:00:00Z")` is 3 March 2026. No error, no NaN — the
 * Date constructor rolls impossible days forward silently. The schema catches
 * it by formatting the parsed date back and comparing, which is the only cheap
 * way to tell "31 February" from a date that exists.
 *
 * Without it the two backends disagree about what is valid, which is the seam
 * every defect in this project has hidden in. The refine does not transform,
 * so the impossible string is what gets stored:
 *
 *   * fixtures — accepts it and keeps "2026-02-31" as a pet's birth date.
 *   * PostgreSQL — `select '2026-02-31'::date` is
 *     `ERROR: date/time field value out of range`.
 *
 * So a registration that succeeds against the development default fails
 * against the real database, and the person who typed it gets a stack trace
 * instead of "that is not a real date".
 */

const PET = {
  ownerId: "c0000000-0000-4000-8000-000000000001",
  name: "Bantay",
  species: "dog" as const,
  breed: "",
  sex: "unknown" as const,
  color: "",
  distinguishingMarks: "",
};

function petWithBirthDate(birthDate: string) {
  return petInputSchema.safeParse({ ...PET, birthDate });
}

function vaccinationOn(dateAdministered: string) {
  return vaccinationInputSchema.safeParse({
    petId: "d0000000-0000-4000-8000-000000000001",
    vaccineName: "Rabies",
    dateAdministered,
    nextDueDate: "",
    dose: "",
    manufacturer: "",
    batchLot: "",
    administeredBy: "Dr. Lito Santos",
    facility: "",
    notes: "",
  });
}

describe("a birth date that is not a real day", () => {
  /*
    Every one of these is a day the calendar does not have, and every one is
    a date the Date constructor accepts and moves. 31 February is the obvious
    one; 31 April and 30 February in a leap-adjacent year are the ones a
    clerk actually mistypes.
  */
  it.each(["2026-02-31", "2026-02-30", "2026-04-31", "2026-06-31", "2025-02-29"])(
    "is refused: %s",
    (date) => {
      const result = petWithBirthDate(date);
      expect(result.success).toBe(false);
    },
  );

  it("is refused for the reason a clerk can act on", () => {
    const result = petWithBirthDate("2026-02-31");
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(JSON.stringify(result.error.issues)).toContain("real date");
    }
  });

  it("is not merely rolled forward and accepted", () => {
    /*
      The failure this rules out is subtler than a refusal: `new Date` turns
      2026-02-31 into 2026-03-03, so a validator that parsed and re-serialised
      would "helpfully" register the animal three days later than anybody
      typed, with nothing on screen to say so.
    */
    const result = petWithBirthDate("2026-02-31");
    expect(result.success).toBe(false);
    expect(new Date("2026-02-31T00:00:00Z").toISOString().slice(0, 10)).toBe("2026-03-03");
  });
});

describe("a birth date that is a real day", () => {
  it.each(["2024-02-29", "2026-01-31", "2026-04-30", "2020-12-31"])("is accepted: %s", (date) => {
    // 29 February 2024 is real — a rule that rejected leap days would pass
    // every test above and still be wrong.
    expect(petWithBirthDate(date).success).toBe(true);
  });

  it("may be blank, because an owner often does not know it", () => {
    expect(petWithBirthDate("").success).toBe(true);
  });
});

describe("a birth date that is not a date at all", () => {
  it.each(["31/02/2026", "2026-2-31", "yesterday", "2026-02", "0000-00-00"])(
    "is refused: %s",
    (date) => {
      expect(petWithBirthDate(date).success).toBe(false);
    },
  );
});

describe("the same rule on a vaccination date", () => {
  it("refuses a day that never existed", () => {
    // One rule in two places, so it is asserted in both. A dose recorded on
    // 31 February cannot be reconciled against a clinic's own day book.
    expect(vaccinationOn("2026-02-31").success).toBe(false);
  });

  it("accepts a real one", () => {
    expect(vaccinationOn("2026-02-28").success).toBe(true);
  });
});
