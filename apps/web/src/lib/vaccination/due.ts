import "server-only";
import { listOwners, listPets, listVaccinationsForPet } from "@/lib/data/repository";
import { dueVaccines, type DueVaccine } from "@identipet/domain";

/**
 * Animals with a vaccination overdue or due within 30 days, for the due list.
 *
 * Every vaccination already records when the next dose is due, and until now
 * nothing surfaced it: the register was a record of what had been done, not a
 * list of what to do next. This is the work list for a vaccination round.
 *
 * It reads one vaccination history per animal, as the vaccinations-due report
 * and the map already do. That is fine at pilot scale and is the thing to
 * replace with one SQL query when the register outgrows it — but it is the SAME
 * read those two use, through the same `dueVaccines`, so the list, the report
 * and the badge cannot disagree about which animals are due.
 *
 * Archived animals and households are excluded by the list reads themselves.
 */

export interface DueRow {
  petId: string;
  petName: string;
  species: string;
  ownerId: string;
  ownerName: string;
  barangayId: string | null;
  barangayName: string | null;
  /** The worst of the animal's due vaccines. */
  standing: "overdue" | "due_soon";
  /** The soonest due date among them. */
  nextDueDate: string;
  vaccines: DueVaccine[];
}

import { pageArray } from "@/lib/data/array-page";
import type { Page, PageRequest } from "@/lib/data/repository.types";

export interface DueList {
  rows: DueRow[];
  overdue: number;
  dueSoon: number;
}

export interface DuePageResult {
  page: Page<DueRow>;
  overdue: number;
  dueSoon: number;
}

export async function listDue(
  filters: { barangayId?: string } = {},
  now: Date = new Date(),
): Promise<DueList> {
  const [pets, owners] = await Promise.all([listPets(), listOwners()]);
  const ownersById = new Map(owners.map((owner) => [owner.id, owner]));

  const rows: DueRow[] = [];

  for (const pet of pets) {
    const owner = ownersById.get(pet.ownerId);
    if (filters.barangayId && owner?.barangayId !== filters.barangayId) continue;

    const vaccines = dueVaccines(await listVaccinationsForPet(pet.id), now);
    if (vaccines.length === 0) continue;

    rows.push({
      petId: pet.id,
      petName: pet.name,
      species: pet.species,
      ownerId: pet.ownerId,
      ownerName: owner?.fullName ?? "Unknown owner",
      barangayId: owner?.barangayId ?? null,
      barangayName: owner?.barangayName ?? null,
      standing: vaccines.some((v) => v.standing === "overdue") ? "overdue" : "due_soon",
      nextDueDate: vaccines[0]!.nextDueDate,
      vaccines,
    });
  }

  /*
    Overdue first, longest overdue at the top: the animal three months late is
    the one a round should reach before the one due next week.
  */
  rows.sort((a, b) =>
    a.standing !== b.standing
      ? a.standing === "overdue"
        ? -1
        : 1
      : a.nextDueDate < b.nextDueDate
        ? -1
        : a.nextDueDate > b.nextDueDate
          ? 1
          : a.petName.localeCompare(b.petName),
  );

  return {
    rows,
    overdue: rows.filter((row) => row.standing === "overdue").length,
    dueSoon: rows.filter((row) => row.standing === "due_soon").length,
  };
}

/** One page of the due list, preserving total overdue and due-soon counts across the filter. */
export async function listDuePage(
  filters: { barangayId?: string } = {},
  request: PageRequest = {},
  now: Date = new Date(),
): Promise<DuePageResult> {
  const due = await listDue(filters, now);
  return {
    page: pageArray(due.rows, request),
    overdue: due.overdue,
    dueSoon: due.dueSoon,
  };
}
