import { describe, expect, it } from "vitest";
import { NO_FILTERS } from "@/lib/reports/filters";
import {
  barangaySummary,
  speciesSummary,
  type SummaryOwner,
  type SummaryPet,
} from "@/lib/reports/summary";

const B1 = "b1000000-0000-4000-8000-000000000001";
const B2 = "b1000000-0000-4000-8000-000000000002";
const B10 = "b1000000-0000-4000-8000-000000000010";
const barangays = [
  { id: B10, name: "Barangay 10" },
  { id: B2, name: "Barangay 2" },
  { id: B1, name: "Barangay 1" },
];

const owner = (id: string, barangayId: string | null, extra: Partial<SummaryOwner> = {}) => ({
  id,
  barangayId,
  barangayName: barangays.find((b) => b.id === barangayId)?.name ?? null,
  createdAt: "2026-03-10T02:00:00Z",
  archivedAt: null,
  ...extra,
});
const pet = (
  ownerId: string,
  species: SummaryPet["species"],
  sex: SummaryPet["sex"],
  extra: Partial<SummaryPet> = {},
) => ({
  ownerId,
  species,
  sex,
  createdAt: "2026-03-10T02:00:00Z",
  archivedAt: null,
  ...extra,
});

const owners: SummaryOwner[] = [
  owner("o1", B1),
  owner("o2", B1),
  owner("o3", B2, { createdAt: "2025-12-01T02:00:00Z" }),
  owner("gone", B2, { archivedAt: "2026-04-01T00:00:00Z" }),
];
const pets: SummaryPet[] = [
  pet("o1", "dog", "female"),
  pet("o1", "dog", "male"),
  pet("o2", "cat", "female"),
  pet("o3", "dog", "male", { createdAt: "2025-12-01T02:00:00Z" }),
  pet("o3", "cat", "male", { archivedAt: "2026-05-01T00:00:00Z" }),
  // A live pet of an archived household still counts, in that household's barangay.
  pet("gone", "dog", "female"),
];

describe("pet owners and pets by barangay", () => {
  it("lists every barangay in order, zeros included, with a total", () => {
    const table = barangaySummary(barangays, owners, pets, NO_FILTERS);
    expect(table.headers).toEqual([
      "Barangay",
      "No. of Pet Owner Registered",
      "No. of Dog",
      "No. of Cat",
    ]);
    expect(table.rows).toEqual([
      ["Barangay 1", 2, 2, 1],
      ["Barangay 2", 1, 2, 0],
      ["Barangay 10", 0, 0, 0],
    ]);
    expect(table.total).toEqual(["TOTAL", 3, 4, 1]);
  });

  it("narrows to one barangay and one month of registration", () => {
    const table = barangaySummary(barangays, owners, pets, {
      barangayId: B2,
      year: 2025,
      month: 12,
    });
    expect(table.rows).toEqual([["Barangay 2", 1, 1, 0]]);
    expect(table.total).toEqual(["TOTAL", 1, 1, 0]);
  });

  it("omits other animals and keeps a no-barangay row for registered owners", () => {
    const table = barangaySummary(
      barangays,
      [...owners, owner("nowhere", null)],
      [...pets, pet("nowhere", "other", "female")],
      NO_FILTERS,
    );
    expect(table.headers).toEqual([
      "Barangay",
      "No. of Pet Owner Registered",
      "No. of Dog",
      "No. of Cat",
    ]);
    expect(table.rows.at(-1)).toEqual(["No barangay recorded", 1, 0, 0]);
    expect(table.total).toEqual(["TOTAL", 4, 4, 1]);
  });
});

describe("a barangay deactivated since", () => {
  it("keeps its households' counts in a row of their own, so the totals agree", () => {
    const RETIRED = "b1000000-0000-4000-8000-0000000000ff";
    const withRetired = [
      ...owners,
      { ...owner("old", null), barangayId: RETIRED, barangayName: "Barangay Old" },
    ];
    const allPets = [...pets, pet("old", "dog", "female")];
    const table = barangaySummary(barangays, withRetired, allPets, NO_FILTERS);
    expect(table.rows.at(-1)).toEqual(["Barangay Old (inactive)", 1, 1, 0]);
    expect(table.total).toEqual(["TOTAL", 4, 5, 1]);
    const species = speciesSummary(withRetired, allPets, NO_FILTERS);
    expect(species.total.at(-1)).toBe(6);
  });
});

describe("summary by species and sex", () => {
  it("counts dogs and cats by female and male, with sub-totals and a grand total", () => {
    const table = speciesSummary(owners, pets, NO_FILTERS);
    expect(table.headers).toEqual(["Species", "FEMALE", "MALE", "SUB TOTAL"]);
    expect(table.rows).toEqual([
      ["Dog", 2, 2, 4],
      ["Cat", 1, 0, 1],
    ]);
    expect(table.total).toEqual(["GRAND TOTAL", 3, 2, 5]);
  });

  it("follows the barangay and period filters", () => {
    const table = speciesSummary(owners, pets, { barangayId: B1, year: 2026, month: 3 });
    expect(table.rows).toEqual([
      ["Dog", 1, 1, 2],
      ["Cat", 1, 0, 1],
    ]);
    expect(table.total).toEqual(["GRAND TOTAL", 2, 1, 3]);
  });

  it("omits animals without recorded sex but keeps other species with recorded sex", () => {
    const table = speciesSummary(
      owners,
      [
        ...pets,
        pet("o1", "other", "female"),
        pet("o2", "cat", "unknown"),
        pet("o3", "other", "unknown"),
      ],
      NO_FILTERS,
    );
    expect(table.headers).toEqual(["Species", "FEMALE", "MALE", "SUB TOTAL"]);
    expect(table.rows).toEqual([
      ["Dog", 2, 2, 4],
      ["Cat", 1, 0, 1],
      ["Other", 1, 0, 1],
    ]);
    expect(table.total).toEqual(["GRAND TOTAL", 4, 2, 6]);
  });

  it("leaves other species out entirely for the PDF and Excel copies", () => {
    const table = speciesSummary(
      owners,
      [...pets, pet("o1", "other", "female"), pet("o2", "other", "male")],
      NO_FILTERS,
      { dogsAndCatsOnly: true },
    );
    expect(table.rows).toEqual([
      ["Dog", 2, 2, 4],
      ["Cat", 1, 0, 1],
    ]);
    expect(table.total).toEqual(["GRAND TOTAL", 3, 2, 5]);
  });
});
