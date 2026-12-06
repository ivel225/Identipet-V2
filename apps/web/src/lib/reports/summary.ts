import { sortByBarangayName, type PetSex, type PetSpecies } from "@identipet/domain";
import { reportBarangayName } from "./barangay-name";
import { instantInPeriod, type ReportFilters } from "./filters";

/**
 * The two count reports: pet owners and pets in each barangay, and pets by
 * species and sex. Both are counts only — no names, no addresses — so they
 * are the reports that can be printed and handed round.
 *
 * The reports share the same record and date scope:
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
      "Animals by species and recorded sex, with sub-totals and a grand total. Animals without a recorded sex are excluded. Archived records are not counted.",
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
  type Tally = { owners: number; dog: number; cat: number };
  const empty = (): Tally => ({ owners: 0, dog: 0, cat: 0 });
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
    if (pet.species === "other") continue;
    tallyFor(owner?.barangayId ?? null)[pet.species] += 1;
  }

  /*
    Every barangay is listed, with its zeros: a barangay missing from the
    table reads as one nobody checked, not as one with no registered pets.
    With one barangay chosen, that one alone.
  */
  const listed = sortByBarangayName(
    barangays.filter((b) => filters.barangayId === null || b.id === filters.barangayId),
  ).map((b) => ({ name: reportBarangayName(b.name), tally: byBarangay.get(b.id) ?? empty() }));

  /*
    A barangay the office has since deactivated is not in `barangays` (the
    active list), but households registered there keep it — the migration
    that deactivates one preserves those references on purpose. Their dog and
    cat counts get a row of their own, named from the household.
  */
  const active = new Set(barangays.map((b) => b.id));
  const names = new Map(owners.map((o) => [o.barangayId, o.barangayName]));
  const retired = sortByBarangayName(
    [...byBarangay.keys()]
      .filter((id) => !active.has(id))
      .map((id) => {
        const stored = names.get(id);
        return {
          id,
          name: `${stored ? reportBarangayName(stored) : "Unknown barangay"} (inactive)`,
        };
      }),
  );
  for (const b of retired) listed.push({ name: b.name, tally: byBarangay.get(b.id)! });

  if (unplaced.owners + unplaced.dog + unplaced.cat > 0) {
    listed.push({ name: NO_BARANGAY, tally: unplaced });
  }

  const sum = listed.reduce(
    (acc, { tally }) => ({
      owners: acc.owners + tally.owners,
      dog: acc.dog + tally.dog,
      cat: acc.cat + tally.cat,
    }),
    empty(),
  );
  return {
    headers: ["Barangay", "No. of Pet Owner Registered", "No. of Dog", "No. of Cat"],
    rows: listed.map(({ name, tally }) => [name, tally.owners, tally.dog, tally.cat]),
    total: ["TOTAL", sum.owners, sum.dog, sum.cat],
  };
}

/**
 * `dogsAndCatsOnly` leaves out the "Other" row and its animals, as the PDF
 * and Excel copies do; the CSV keeps every species with a recorded sex.
 */
export function speciesSummary(
  owners: readonly SummaryOwner[],
  pets: readonly SummaryPet[],
  filters: ReportFilters,
  { dogsAndCatsOnly = false }: { dogsAndCatsOnly?: boolean } = {},
): SummaryTable {
  const counts: Record<PetSpecies, Record<"female" | "male", number>> = {
    dog: { female: 0, male: 0 },
    cat: { female: 0, male: 0 },
    other: { female: 0, male: 0 },
  };
  for (const { pet } of petsInScope(owners, pets, filters)) {
    if (pet.sex === "unknown") continue;
    counts[pet.species][pet.sex] += 1;
  }

  const species: { key: PetSpecies; label: string }[] = [
    { key: "dog", label: "Dog" },
    { key: "cat", label: "Cat" },
  ];
  const otherTotal = counts.other.female + counts.other.male;
  if (otherTotal > 0 && !dogsAndCatsOnly) species.push({ key: "other", label: "Other" });

  const sexes = ["female", "male"] as const;

  const rows = species.map(({ key, label }) => {
    const cells = sexes.map((sex) => counts[key][sex]);
    return [label, ...cells, cells.reduce((a, b) => a + b, 0)];
  });
  const columnTotals = sexes.map((_, i) => rows.reduce((acc, row) => acc + Number(row[i + 1]), 0));

  return {
    headers: ["Species", ...sexes.map((sex) => sex.toUpperCase()), "SUB TOTAL"],
    rows,
    total: ["GRAND TOTAL", ...columnTotals, columnTotals.reduce((a, b) => a + b, 0)],
  };
}
