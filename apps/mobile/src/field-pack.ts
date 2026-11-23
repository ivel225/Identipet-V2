import type { DeviceBrowsePage, DeviceOwnerSummary, DevicePetSummary } from "@identipet/domain";
import type { BrowseResult } from "./api";
import {
  MAX_PACK_OWNERS,
  MAX_PACK_PETS,
  projectOwner,
  projectPet,
  retainPack,
  saveCopies,
  type CachedRecord,
} from "./record-cache";
import { isCurrentGeneration, type StaffScope } from "./scope";

/**
 * Preparing a barangay for a field visit.
 *
 * ## The scope
 *
 * One barangay at a time, chosen by the officer — the app has no assignment
 * or route model to derive it from, and the barangay filter is the existing,
 * authorized way the register is narrowed. Only what the officer may already
 * list is fetched: the same `/api/owners/search` and `/api/pets/list` reads,
 * with the same credential, page size and server-side checks, filtered by
 * `barangay`. Archived records are not in those lists.
 *
 * ## The bounds
 *
 * At most `MAX_PACK_OWNERS` households and `MAX_PACK_PETS` animals in total on
 * the phone. Reading stops at that many rows, whatever the server's page size
 * (25 today), with a hard ceiling of `MAX_PAGES` requests per list. A barangay
 * bigger than that is saved in part and the phone says so; it never quietly
 * becomes a copy of the register.
 *
 * ## Refresh
 *
 * Running it again refreshes the same barangay. Copies not returned by a
 * COMPLETE run (every page read) are removed — archived, moved or no longer
 * this person's. A run that stopped early removes nothing: a partial page is
 * not proof of deletion. Copies expire seven days after the run that saved them.
 *
 * ## The server must honour the filter
 *
 * A server that ignores `barangay` would answer with the whole register. Every
 * row must carry `barangayId` (households) or `ownerId` (animals) and match, or
 * the run stops and saves nothing.
 */

/** A ceiling on requests per list, in case a server pages very small. */
export const MAX_PAGES = 40;

export interface PackFetchers {
  owners: (page: number) => Promise<BrowseResult<DeviceBrowsePage<DeviceOwnerSummary>>>;
  pets: (page: number) => Promise<BrowseResult<DeviceBrowsePage<DevicePetSummary>>>;
}

export type PackResult =
  | {
      kind: "prepared";
      owners: number;
      pets: number;
      /** Every page was read: the barangay is complete on the phone. */
      complete: boolean;
      totalOwners: number;
      totalPets: number;
    }
  | { kind: "offline" | "refused"; message: string }
  | { kind: "unsupported"; message: string }
  | { kind: "superseded" };

type Row<T> = T & {
  barangayId?: string | null;
  barangayName?: string | null;
  ownerId?: string | null;
};

async function readAll<T>(
  fetch: (page: number) => Promise<BrowseResult<DeviceBrowsePage<T>>>,
  rowLimit: number,
): Promise<
  | { kind: "ok"; rows: T[]; complete: boolean; total: number }
  | { kind: "offline" | "refused"; message: string }
> {
  const rows: T[] = [];
  let total = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await fetch(page);
    if (result.kind !== "ok") return { kind: result.kind, message: result.message };
    rows.push(...result.data.rows);
    total = result.data.total;
    const last = page >= result.data.pageCount || result.data.rows.length === 0;
    if (rows.length >= rowLimit) {
      return {
        kind: "ok",
        rows: rows.slice(0, rowLimit),
        complete: last && rows.length <= rowLimit,
        total,
      };
    }
    if (last) return { kind: "ok", rows, complete: true, total };
  }
  return { kind: "ok", rows, complete: false, total };
}

export async function prepareBarangay(
  scope: StaffScope,
  barangay: { id: string; name: string },
  fetchers: PackFetchers,
  generation: number,
): Promise<PackResult> {
  const owners = await readAll(fetchers.owners, MAX_PACK_OWNERS);
  if (owners.kind !== "ok") return owners;
  const pets = await readAll(fetchers.pets, MAX_PACK_PETS);
  if (pets.kind !== "ok") return pets;
  if (!isCurrentGeneration(generation)) return { kind: "superseded" };

  const ownerRows = owners.rows as Row<DeviceOwnerSummary>[];
  const petRows = pets.rows as Row<DevicePetSummary>[];
  const ownerIds = new Set(ownerRows.map((o) => o.id));

  if (ownerRows.some((o) => o.barangayId !== barangay.id)) {
    return {
      kind: "unsupported",
      message:
        "This server cannot prepare records by barangay yet, so nothing was saved. Open the records you need instead.",
    };
  }
  if (petRows.some((p) => !p.ownerId)) {
    return {
      kind: "unsupported",
      message:
        "This server does not say which household each animal belongs to, so nothing was saved.",
    };
  }

  const at = Date.now();
  const copies: CachedRecord[] = [];
  const petsByOwner = new Map<string, string[]>();
  for (const pet of petRows) {
    // An animal whose household is outside the barangay list is not this pack's.
    if (!ownerIds.has(pet.ownerId!)) continue;
    copies.push(projectPet(pet, at, "pack", { ownerId: pet.ownerId, packBarangayId: barangay.id }));
    petsByOwner.set(pet.ownerId!, [...(petsByOwner.get(pet.ownerId!) ?? []), pet.id]);
  }
  for (const owner of ownerRows) {
    const copy = projectOwner(
      { ...owner, barangayName: owner.barangayName ?? barangay.name },
      at,
      "pack",
      barangay.id,
    );
    copy.petIds = petsByOwner.get(owner.id) ?? [];
    copies.push(copy);
  }

  const guard = { generation };
  await saveCopies(scope, copies, guard);
  const complete = owners.complete && pets.complete;
  if (complete) {
    await retainPack(
      scope,
      barangay.id,
      {
        owners: ownerIds,
        pets: new Set(copies.filter((c) => c.kind === "pet").map((c) => c.id)),
      },
      guard,
    );
  }
  return {
    kind: "prepared",
    owners: ownerRows.length,
    pets: copies.length - ownerRows.length,
    complete,
    totalOwners: owners.total,
    totalPets: pets.total,
  };
}
