import { canonicalName, rankByNameSimilarity } from "@identipet/domain";
import { BARANGAYS } from "./fixtures";
import { store } from "./store";
import type {
  Barangay,
  NfcTag,
  Owner,
  Pet,
  Profile,
  RegistrationStatus,
  ScanEvent,
  VaccinationRecord,
} from "@identipet/domain";

/**
 * Read-side data access.
 *
 * Currently backed by in-memory fixtures because the local Supabase stack is
 * not yet running (Docker/WSL). Every function is async and returns the exact
 * shapes the database will return, so swapping the body for a Supabase query
 * is a change inside this file only — no screen needs to be rewritten.
 *
 * Note what is deliberately ABSENT: there is no function returning precise
 * household coordinates. Those come from the entitlement-checked
 * `get_household_location` RPC, never from a general-purpose read.
 */

export { DATA_SOURCE } from "./source";

function sortByName<T extends { fullName?: string; name?: string }>(items: T[]): T[] {
  return [...items].sort((a, b) =>
    (a.fullName ?? a.name ?? "").localeCompare(b.fullName ?? b.name ?? ""),
  );
}

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

export async function listBarangays(): Promise<Barangay[]> {
  return [...BARANGAYS].sort((a, b) => a.name.localeCompare(b.name));
}

export async function listProfiles(): Promise<Profile[]> {
  return [...store().profiles];
}

// ---------------------------------------------------------------------------
// Owners
// ---------------------------------------------------------------------------

export interface OwnerFilters {
  search?: string;
  barangayId?: string;
  status?: RegistrationStatus;
}

export async function listOwners(filters: OwnerFilters = {}): Promise<Owner[]> {
  const search = filters.search?.trim().toLowerCase();

  const matched = store().owners.filter((o) => {
    if (o.archivedAt) return false;
    if (filters.barangayId && o.barangayId !== filters.barangayId) return false;
    if (filters.status && o.registrationStatus !== filters.status) return false;

    if (search) {
      const haystack = [o.fullName, o.contactNumber, o.addressLine, o.barangayName]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(search)) return false;
    }

    return true;
  });

  return sortByName(matched);
}

/**
 * One owner, INCLUDING archived.
 *
 * Lists exclude archived records; a direct fetch must not, or an archived
 * record becomes a 404 that can never be restored. The detail page is
 * responsible for saying clearly that what you are looking at is archived.
 */
export async function getOwner(id: string): Promise<Owner | null> {
  return store().owners.find((o) => o.id === id) ?? null;
}

/**
 * Owners whose canonical name closely matches a candidate, most similar first.
 *
 * Backs the duplicate warning. This used to compare first and last name for
 * exact equality, which caught only the case nobody makes — retyping a name
 * perfectly — and missed every case people do make: a typo, a transposed pair,
 * a hyphenated surname, an accent typed or not typed.
 *
 * It now runs the same trigram similarity PostgreSQL's `pg_trgm` computes, so
 * that moving this to a `similarity()` query against the GIN index from
 * migration 002 flags the same households rather than a different set.
 *
 * Archived owners are excluded. Restoring one is a deliberate act, and warning
 * about a record that does not appear in any list would be unactionable.
 */
export async function findPossibleDuplicateOwners(
  firstName: string,
  lastName: string,
  excludeId?: string,
): Promise<DuplicateOwnerMatch[]> {
  const candidates = store().owners.filter((o) => o.id !== excludeId && !o.archivedAt);

  return rankByNameSimilarity(canonicalName(firstName, lastName), candidates, (o) =>
    canonicalName(o.firstName, o.lastName),
  ).map(({ item, score, exact }) => ({ owner: item, score, exact }));
}

export interface DuplicateOwnerMatch {
  owner: Owner;
  /** 0 to 1. Exactly 1 for an exact match on the canonical name. */
  score: number;
  exact: boolean;
}

// ---------------------------------------------------------------------------
// Pets
// ---------------------------------------------------------------------------

export interface PetFilters {
  search?: string;
  ownerId?: string;
  species?: Pet["species"];
  status?: RegistrationStatus;
}

export async function listPets(filters: PetFilters = {}): Promise<Pet[]> {
  const search = filters.search?.trim().toLowerCase();

  const matched = store().pets.filter((p) => {
    if (p.archivedAt) return false;
    if (filters.ownerId && p.ownerId !== filters.ownerId) return false;
    if (filters.species && p.species !== filters.species) return false;
    if (filters.status && p.registrationStatus !== filters.status) return false;

    if (search) {
      const haystack = [p.name, p.breed, p.color, p.distinguishingMarks]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(search)) return false;
    }

    return true;
  });

  return sortByName(matched);
}

/** One pet, INCLUDING archived. See getOwner for why. */
export async function getPet(id: string): Promise<Pet | null> {
  return store().pets.find((p) => p.id === id) ?? null;
}

export async function listPetsForOwner(ownerId: string): Promise<Pet[]> {
  return listPets({ ownerId });
}

// ---------------------------------------------------------------------------
// Tags, vaccinations, scans
// ---------------------------------------------------------------------------

export async function listTagsForPet(petId: string): Promise<NfcTag[]> {
  return store()
    .tags.filter((t) => t.petId === petId)
    .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
}

export async function getActiveTagForPet(petId: string): Promise<NfcTag | null> {
  return (
    store().tags.find(
      (t) => t.petId === petId && (t.status === "active" || t.status === "issued"),
    ) ?? null
  );
}

export async function listVaccinationsForPet(petId: string): Promise<VaccinationRecord[]> {
  return store()
    .vaccinations.filter((v) => v.petId === petId && !v.archivedAt)
    .sort((a, b) => b.dateAdministered.localeCompare(a.dateAdministered));
}

/**
 * Every vaccination row for a pet, INCLUDING archived ones.
 *
 * listVaccinationsForPet returns only the live records, which is what the
 * clinical summary and vaccination-standing calculation should use. This one
 * is for the history view, where a corrected record must remain visible
 * alongside its replacement — hiding it would defeat the point of keeping it.
 */
export async function listVaccinationHistoryForPet(petId: string): Promise<VaccinationRecord[]> {
  return store()
    .vaccinations.filter((v) => v.petId === petId)
    .sort((a, b) => b.dateAdministered.localeCompare(a.dateAdministered));
}

export async function listRecentScans(limit = 25): Promise<ScanEvent[]> {
  return [...store().scanEvents]
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// Dashboard aggregates
// ---------------------------------------------------------------------------

export interface DashboardCounts {
  owners: number;
  pets: number;
  activeTags: number;
  pendingVerification: number;
  scansToday: number;
}

export async function getDashboardCounts(): Promise<DashboardCounts> {
  const live = store().pets.filter((p) => !p.archivedAt);
  const liveOwners = store().owners.filter((o) => !o.archivedAt);

  const todayIso = new Date().toISOString().slice(0, 10);
  const today = store().scanEvents.filter((s) => s.occurredAt.startsWith(todayIso)).length;

  return {
    owners: liveOwners.length,
    pets: live.length,
    activeTags: store().tags.filter((t) => t.status === "active").length,
    pendingVerification:
      liveOwners.filter((o) => o.registrationStatus === "pending").length +
      live.filter((p) => p.registrationStatus === "pending").length,
    scansToday: today,
  };
}
