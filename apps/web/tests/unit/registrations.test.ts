import { describe, expect, it } from "vitest";
import {
  parseRegistrationYear,
  summariseRegistrations,
  type RegistrationCountRow,
} from "@identipet/domain";

/**
 * The dashboards' registration counts. The console and the phone both read
 * this, so what it counts — and what it keeps apart — is the contract.
 */

const ROWS: RegistrationCountRow[] = [
  { kind: "pet", month: "2026-03", archived: false, registered: 10 },
  { kind: "pet", month: "2026-03", archived: true, registered: 2 },
  { kind: "owner", month: "2026-03", archived: false, registered: 6 },
  { kind: "owner", month: "2026-07", archived: true, registered: 1 },
  { kind: "pet", month: "2025-12", archived: false, registered: 4 },
  { kind: "pet", month: "2025-12", archived: true, registered: 3 },
];

describe("summariseRegistrations", () => {
  const summary = summariseRegistrations(ROWS, 2026);

  it("gives all twelve months of the year, empty ones as zero", () => {
    expect(summary.months).toHaveLength(12);
    expect(summary.months[0]).toEqual({
      month: 1,
      pets: 0,
      petsArchived: 0,
      owners: 0,
      ownersArchived: 0,
    });
  });

  it("keeps archived records counted, in their own columns", () => {
    expect(summary.months[2]).toEqual({
      month: 3,
      pets: 10,
      petsArchived: 2,
      owners: 6,
      ownersArchived: 0,
    });
    expect(summary.months[6]!.ownersArchived).toBe(1);
  });

  it("counts only the chosen year in the months", () => {
    expect(summary.months[11]!.pets).toBe(0);
    expect(summariseRegistrations(ROWS, 2025).months[11]).toMatchObject({
      pets: 4,
      petsArchived: 3,
    });
  });

  it("totals each year, newest first", () => {
    expect(summary.byYear).toEqual([
      { year: 2026, pets: 10, petsArchived: 2, owners: 6, ownersArchived: 1 },
      { year: 2025, pets: 4, petsArchived: 3, owners: 0, ownersArchived: 0 },
    ]);
  });

  it("totals everything archived, across years", () => {
    expect(summary.archivedTotals).toEqual({ pets: 5, owners: 1 });
  });

  it("offers the chosen year even when nothing was registered in it", () => {
    expect(summariseRegistrations(ROWS, 2027).years).toEqual([2027, 2026, 2025]);
  });

  it("ignores a malformed month rather than miscounting it", () => {
    const odd = summariseRegistrations(
      [{ kind: "pet", month: "2026-13", archived: false, registered: 9 }],
      2026,
    );
    expect(odd.byYear).toEqual([]);
  });
});

describe("parseRegistrationYear", () => {
  it.each([
    ["2026", 2026],
    [2025, 2025],
    ["", null],
    ["abc", null],
    ["1999", null],
    ["2026.5", null],
    [undefined, null],
  ])("%s → %s", (input, expected) => {
    expect(parseRegistrationYear(input)).toBe(expected);
  });
});
