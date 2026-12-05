import { petSexLabel, sortByBarangayName, type PetSex, type PetSpecies } from "@identipet/domain";
import { instantInPeriod, type ReportFilters } from "./filters";

/**
 * The two count reports: pet owners and pets in each barangay, and pets by
 * species and sex. Both are counts only — no names, no addresses — so they
 * are the reports that can be printed and handed round.
 *
 * Counted the same way in both, so their totals agree:
 *
 *   * Live records only. An archived household or animal has left the
 *     register; a table of "how many dogs in Carmen" that still counted it
 *     would be wrong in the way nobody notices.
 *   * Every registration status. A pending or draft record is still a
 *     household the office knows about, as on the dashboard.
 *   * A pet belongs to its owner's barangay, and a chosen period is the month
 *     each record was registered, as in the owner and pet registers.
 */

export const SUMMARY_REPORTS = [
  {
    kind: "barangay-summary",
    name: "Pet owners and pets by barangay",
    description:
      "For every barangay: the number of registered pet owners, dogs and cats, with a total. Archived records are not counted.",
  },
  {
    kind: "species-summary",
    name: "Summary by species and sex",
    description:
      "Dogs and cats by female and male, with sub-totals and a grand total. Archived records are not counted.",
  },
] as const;

export type SummaryReportKind = (typeof SUMMARY_REPORTS)[number]["kind"];

export function isSummaryReportKind(value: string): value is SummaryReportKind {
  return SUMMARY_REPORTS.some((report) => report.kind === value);
}

export interface SummaryOwner {
  id: string;
  barangayId: string | null;
  barangayName: string | null;
  createdAt: string;
  archivedAt: string | null;
}

export interface SummaryPet {
  ownerId: string;
  species: PetSpecies;
  sex: PetSex;
  createdAt: string;
  archivedAt: string | null;
}

/** A finished table: what the CSV and the PDF both print. */
export interface SummaryTable {
  headers: string[];
  rows: (string | number)[][];
  /** The closing row, printed bold in the PDF. */
  total: (string | number)[];
}

/** The row for households with no barangay on record. */
export const NO_BARANGAY = "No barangay recorded";

/**
 * Owners must include archived households too: a live pet whose household
 * was archived still has a barangay, and it is the household that says which.
 */
function petsInScope(
  owners: readonly SummaryOwner[],
  pets: readonly SummaryPet[],
  filters: ReportFilters,
) {
  const ownersById = new Map(owners.map((owner) => [owner.id, owner]));
  return pets
    .filter((pet) => pet.archivedAt === null && instantInPeriod(pet.createdAt, filters))
    .map((pet) => ({ pet, owner: ownersById.get(pet.ownerId) }))
    .filter(({ owner }) => filters.barangayId === null || owner?.barangayId === filters.barangayId);
}

export function barangaySummary(
  barangays: readonly { id: string; name: string }[],
  owners: readonly SummaryOwner[],
  pets: readonly SummaryPet[],
  filters: ReportFilters,
): SummaryTable {
  type Tally = { owners: number; dog: number; cat: number; other: number };
  const empty = (): Tally => ({ owners: 0, dog: 0, cat: 0, other: 0 });
  const byBarangay = new Map<string, Tally>();
  const unplaced = empty();
  const tallyFor = (barangayId: string | null) => {
    if (barangayId === null) return unplaced;
    const tally = byBarangay.get(barangayId) ?? empty();
    byBarangay.set(barangayId, tally);
    return tally;
  };

  for (const owner of owners) {
    if (owner.archivedAt !== null || !instantInPeriod(owner.createdAt, filters)) continue;
    if (filters.barangayId !== null && owner.barangayId !== filters.barangayId) continue;
    tallyFor(owner.barangayId).owners += 1;
  }
  for (const { pet, owner } of petsInScope(owners, pets, filters)) {
    tallyFor(owner?.barangayId ?? null)[pet.species] += 1;
  }

  /*
    Every barangay is listed, with its zeros: a barangay missing from the
    table reads as one nobody checked, not as one with no registered pets.
    With one barangay chosen, that one alone.
  */
  const listed = sortByBarangayName(
    barangays.filter((b) => filters.barangayId === null || b.id === filters.barangayId),
  ).map((b) => ({ name: b.name, tally: byBarangay.get(b.id) ?? empty() }));

  /*
    A barangay the office has since deactivated is not in `barangays` (the
    active list), but households registered there keep it — the migration
    that deactivates one preserves those references on purpose. Their counts
    get a row of their own, named from the household, so the table's total
    always equals the species summary's.
  */
  const active = new Set(barangays.map((b) => b.id));
  const names = new Map(owners.map((o) => [o.barangayId, o.barangayName]));
  const retired = sortByBarangayName(
    [...byBarangay.keys()]
      .filter((id) => !active.has(id))
      .map((id) => ({ id, name: `${names.get(id) ?? "Unknown barangay"} (inactive)` })),
  );
  for (const b of retired) listed.push({ name: b.name, tally: byBarangay.get(b.id)! });

  if (unplaced.owners + unplaced.dog + unplaced.cat + unplaced.other > 0) {
    listed.push({ name: NO_BARANGAY, tally: unplaced });
  }

  const sum = listed.reduce(
    (acc, { tally }) => ({
      owners: acc.owners + tally.owners,
      dog: acc.dog + tally.dog,
      cat: acc.cat + tally.cat,
      other: acc.other + tally.other,
    }),
    empty(),
  );
  // "Other" animals get a column only when there are any, so the usual table
  // is exactly the office's three columns — and the totals still add up.
  const withOther = sum.other > 0;

  return {
    headers: [
      "Barangay",
      "No. of Pet Owner Registered",
      "No. of Dog",
      "No. of Cat",
      ...(withOther ? ["No. of Other Animals"] : []),
    ],
    rows: listed.map(({ name, tally }) => [
      name,
      tally.owners,
      tally.dog,
      tally.cat,
      ...(withOther ? [tally.other] : []),
    ]),
    total: ["TOTAL", sum.owners, sum.dog, sum.cat, ...(withOther ? [sum.other] : [])],
  };
}

export function speciesSummary(
  owners: readonly SummaryOwner[],
  pets: readonly SummaryPet[],
  filters: ReportFilters,
): SummaryTable {
  const counts: Record<PetSpecies, Record<PetSex, number>> = {
    dog: { female: 0, male: 0, unknown: 0 },
    cat: { female: 0, male: 0, unknown: 0 },
    other: { female: 0, male: 0, unknown: 0 },
  };
  for (const { pet } of petsInScope(owners, pets, filters)) counts[pet.species][pet.sex] += 1;

  const species: { key: PetSpecies; label: string }[] = [
    { key: "dog", label: "Dog" },
    { key: "cat", label: "Cat" },
  ];
  const otherTotal = counts.other.female + counts.other.male + counts.other.unknown;
  if (otherTotal > 0) species.push({ key: "other", label: "Other" });

  // Pets saved as "unknown" before sex was required get a NOT RECORDED column
  // only when some animal has one; it keeps the sub-totals equal to the sum of
  // the columns. New records are always female or male.
  const withUnknown = species.some(({ key }) => counts[key].unknown > 0);
  const sexes: PetSex[] = withUnknown ? ["female", "male", "unknown"] : ["female", "male"];

  const rows = species.map(({ key, label }) => {
    const cells = sexes.map((sex) => counts[key][sex]);
    return [label, ...cells, cells.reduce((a, b) => a + b, 0)];
  });
  const columnTotals = sexes.map((_, i) => rows.reduce((acc, row) => acc + Number(row[i + 1]), 0));

  return {
    headers: ["Species", ...sexes.map((sex) => petSexLabel(sex).toUpperCase()), "SUB TOTAL"],
    rows,
    total: ["GRAND TOTAL", ...columnTotals, columnTotals.reduce((a, b) => a + b, 0)],
  };
}
