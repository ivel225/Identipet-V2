import {
  canonicalName,
  pilotDateOf,
  pilotToday,
  rankByNameSimilarity,
  sortByBarangayName,
} from "@identipet/domain";
import { BARANGAYS } from "./fixtures";
import boundaries from "./barangay-boundaries.json";
import { store } from "./store";
import { resolvePage, toPage } from "./page-request";
import type {
  Barangay,
  BarangayBoundary,
  CapabilityGrant,
  NfcTag,
  Owner,
  Pet,
  Profile,
  ScanEvent,
  PerformanceAttemptRecord,
  RegistrationCountRow,
  TrustedDevice,
  VaccinationRecord,
} from "@identipet/domain";
import type {
  DashboardCounts,
  DuplicateOwnerMatch,
  OfflineRegisterDetails,
  OfflineRegisterTag,
  OwnerFilters,
  Page,
  PageRequest,
  PetFilters,
} from "./repository.types";
import type { PerformanceQuery } from "./repository";

/** One feature of `barangay-boundaries.json`, which is plain GeoJSON. */
interface BoundaryFeature {
  properties: { code: string; name: string; psgc: string };
  geometry: unknown;
}

/**
 * Read-side data access, backed by in-memory fixtures.
 *
 * This is one of two implementations of the same contract; the other is
 * `repository.supabase.ts`, and `repository.ts` picks between them at runtime.
 * It remains the DEFAULT: the E2E suite and everyday development run on it,
 * because deterministic data is what makes 495 tests meaningful and a shared
 * database is what makes them flaky.
 *
 * Note what is deliberately ABSENT: there is no function returning precise
 * household coordinates. Those come from the entitlement-checked
 * `get_household_location` RPC, never from a general-purpose read.
 */

function sortByName<T extends { fullName?: string; name?: string }>(items: T[]): T[] {
  return [...items].sort((a, b) =>
    (a.fullName ?? a.name ?? "").localeCompare(b.fullName ?? b.name ?? ""),
  );
}

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

export async function listBarangays(): Promise<Barangay[]> {
  // Naturally, not lexically: "Barangay 1, Barangay 10, … Barangay 2" is not
  // how anybody looks for one in a list of eighty. The rule is shared with the
  // PostgreSQL backend so the two cannot order the same list differently.
  return sortByBarangayName(BARANGAYS);
}

/**
 * Active barangay outlines. Always empty here.
 *
 * The fixture store holds no geometry and will not be given any: a made-up
 * polygon for a real city would be drawn on a map somebody plans vaccination
 * rounds from, and "the fixtures are only for testing" is not a property that
 * survives a screenshot. The map's boundary layer renders nothing, which is
 * what it also does against a database with no boundaries loaded — so the two
 * backends agree, and the layer is exercised in its real state.
 */
export async function listBarangayBoundaries(): Promise<BarangayBoundary[]> {
  /*
    The same eighty outlines the database serves, so the two backends agree.

    This returned an empty array for as long as the column was empty, and by
    the time real geometry was loaded into PostgreSQL that had quietly become a
    parity gap rather than a shared truth: the map drew districts against
    Supabase and a blank basemap against fixtures, which is the default and the
    one the 600-odd end-to-end tests run against. A layer that only exists in
    the backend nobody develops against is a layer nothing can catch a bug in.

    Read from the same checked-in source the migration was generated from --
    copied here rather than imported across the workspace root so the Next
    build can resolve it, with `tests/unit/barangay-boundary-parity.test.ts`
    holding the two copies together.
  */
  return (boundaries.features as BoundaryFeature[]).map((feature) => ({
    code: feature.properties.code,
    name: feature.properties.name,
    geometry: feature.geometry,
  }));
}

export async function listProfiles(): Promise<Profile[]> {
  return [...store().profiles];
}

export async function listProfilesPage(request: PageRequest = {}): Promise<Page<Profile>> {
  const profiles = [...store().profiles].sort((a, b) => a.displayName.localeCompare(b.displayName));
  const resolved = resolvePage(request, profiles.length);
  return toPage(
    profiles.slice(resolved.from, resolved.from + resolved.pageSize),
    profiles.length,
    resolved,
  );
}

// ---------------------------------------------------------------------------
// Owners
// ---------------------------------------------------------------------------

export async function listArchivedOwners(): Promise<Owner[]> {
  return store()
    .owners.filter((o) => o.archivedAt)
    .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
}

export async function listArchivedOwnersPage(request: PageRequest = {}): Promise<Page<Owner>> {
  const matched = await listArchivedOwners();
  const resolved = resolvePage(request, matched.length);
  return toPage(
    matched.slice(resolved.from, resolved.from + resolved.pageSize),
    matched.length,
    resolved,
  );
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
 * One page of households, and how many there are in total.
 *
 * Cut from the same filtered list `listOwners` builds, so the two cannot
 * disagree about which households match — which is the whole point of both
 * backends answering the same questions the same way. The Supabase backend
 * asks the database for the window instead, because there the list is a table
 * and slicing it in this process would mean fetching every row to show fifty.
 */
export async function listOwnersPage(
  filters: OwnerFilters = {},
  request: PageRequest = {},
): Promise<Page<Owner>> {
  const matched = await listOwners(filters);
  const ordered =
    request.order === "recent"
      ? [...matched].sort(
          (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
        )
      : matched;
  const resolved = resolvePage(request, ordered.length);
  return toPage(
    ordered.slice(resolved.from, resolved.from + resolved.pageSize),
    ordered.length,
    resolved,
  );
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

// ---------------------------------------------------------------------------
// Pets
// ---------------------------------------------------------------------------

export async function listArchivedPets(): Promise<Pet[]> {
  return store()
    .pets.filter((p) => p.archivedAt)
    .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
}

export async function listArchivedPetsPage(request: PageRequest = {}): Promise<Page<Pet>> {
  const matched = await listArchivedPets();
  const resolved = resolvePage(request, matched.length);
  return toPage(
    matched.slice(resolved.from, resolved.from + resolved.pageSize),
    matched.length,
    resolved,
  );
}

export async function listPets(filters: PetFilters = {}): Promise<Pet[]> {
  const search = filters.search?.trim().toLowerCase();
  const barangayOwners = filters.barangayId
    ? new Set(
        store()
          .owners.filter((owner) => !owner.archivedAt && owner.barangayId === filters.barangayId)
          .map((owner) => owner.id),
      )
    : null;

  const matched = store().pets.filter((p) => {
    if (p.archivedAt) return false;
    if (filters.ownerId && p.ownerId !== filters.ownerId) return false;
    if (barangayOwners && !barangayOwners.has(p.ownerId)) return false;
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

/** One page of animals, and how many there are in total. See `listOwnersPage`. */
export async function listPetsPage(
  filters: PetFilters = {},
  request: PageRequest = {},
): Promise<Page<Pet>> {
  const matched = await listPets(filters);
  const ordered =
    request.order === "recent"
      ? [...matched].sort(
          (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
        )
      : matched;
  const resolved = resolvePage(request, ordered.length);
  return toPage(
    ordered.slice(resolved.from, resolved.from + resolved.pageSize),
    ordered.length,
    resolved,
  );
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

export async function listRecentScansPage(request: PageRequest = {}): Promise<Page<ScanEvent>> {
  const matched = [...store().scanEvents].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  const resolved = resolvePage(request, matched.length);
  return toPage(
    matched.slice(resolved.from, resolved.from + resolved.pageSize),
    matched.length,
    resolved,
  );
}

// ---------------------------------------------------------------------------
// Dashboard aggregates
// ---------------------------------------------------------------------------

/** The fixture register, grouped as `registration_counts()` groups the real one. */
export async function listRegistrationCounts(): Promise<RegistrationCountRow[]> {
  const groups = new Map<string, RegistrationCountRow>();
  const tally = (kind: RegistrationCountRow["kind"], createdAt: string, archived: boolean) => {
    const month = pilotDateOf(createdAt)?.slice(0, 7);
    if (!month) return;
    const key = `${kind}|${month}|${archived}`;
    const row = groups.get(key) ?? { kind, month, archived, registered: 0 };
    row.registered += 1;
    groups.set(key, row);
  };
  for (const pet of store().pets) tally("pet", pet.createdAt, Boolean(pet.archivedAt));
  for (const owner of store().owners) tally("owner", owner.createdAt, Boolean(owner.archivedAt));
  return [...groups.values()];
}

export async function getDashboardCounts(): Promise<DashboardCounts> {
  const live = store().pets.filter((p) => !p.archivedAt);
  const liveOwners = store().owners.filter((o) => !o.archivedAt);

  /*
    The pilot city's day, not UTC's — the same rule the Supabase backend uses,
    so the two cannot report a different number for the same scans. Matching on
    the string's leading characters compared UTC dates, which is eight hours out
    in Cagayan de Oro.
  */
  const todayIso = pilotToday();
  const today = store().scanEvents.filter((s) => pilotDateOf(s.occurredAt) === todayIso).length;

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

/** One vaccination row, INCLUDING archived — a correction needs the original. */
export async function getVaccination(id: string): Promise<VaccinationRecord | null> {
  return store().vaccinations.find((v) => v.id === id) ?? null;
}

/** One tag by id, whatever its status. Verification compares against it. */
export async function getTag(id: string): Promise<NfcTag | null> {
  return store().tags.find((t) => t.id === id) ?? null;
}

/** One staff record by id. */
export async function getProfile(id: string): Promise<Profile | null> {
  return store().profiles.find((p) => p.id === id) ?? null;
}

/**
 * The tag whose stored digest matches, if any.
 *
 * Lookup is BY DIGEST, never by token. The plaintext is hashed by the caller
 * and only the hash reaches storage, so a database that leaks cannot be used
 * to forge a tag — that would mean inverting SHA-256.
 */
export async function findTagByTokenHash(tokenHash: string): Promise<NfcTag | null> {
  return store().tags.find((t) => t.tokenHash === tokenHash) ?? null;
}

export async function findTagByLabel(label: string): Promise<NfcTag | null> {
  return store().tags.find((t) => t.label === label) ?? null;
}

/** Every per-person permission exception, in both directions. */
export async function listCapabilityGrants(): Promise<CapabilityGrant[]> {
  return store().capabilityGrants;
}

/**
 * Devices a staff member has signed in on.
 *
 * Always empty here. Fixtures mode has no sign-in — the role switcher sets an
 * unsigned cookie and nothing registers a device — so the honest answer is
 * that this browser has never been recorded as one, which is also what makes
 * the administration screen show its empty state rather than invent rows.
 */
export async function listTrustedDevices(): Promise<TrustedDevice[]> {
  return store().trustedDevices;
}

/** Every active tag, for reports that need one lookup per pet. */
export async function listActiveTags(): Promise<NfcTag[]> {
  return store().tags.filter((t) => t.status === "active");
}

export async function listOfflineRegisterDetails(): Promise<OfflineRegisterDetails> {
  const { tags, vaccinations } = store();
  return {
    tags: tags.filter((tag): tag is NfcTag & OfflineRegisterTag => tag.status !== "issued"),
    vaccinations: vaccinations.filter((row) => row.archivedAt === null),
  };
}

/** Live tags and tags in storage whose printed ID contains `search`. See the Supabase twin. */
export async function searchTagsByLabel(
  search: string,
  limit: number,
  offset = 0,
): Promise<{ rows: NfcTag[]; total: number }> {
  const term = search.trim().toLowerCase();
  const matches = store()
    .tags.filter(
      (t) =>
        (t.status === "active" || (t.status === "issued" && t.petId === null)) &&
        (t.label ?? "").toLowerCase().includes(term),
    )
    .sort((a, b) => (a.label ?? "").localeCompare(b.label ?? ""));
  return { rows: matches.slice(offset, offset + limit), total: matches.length };
}

/** Stock: tags with an ID and no animal yet, issued or confirmed, by ID. */
export async function listUnassignedTags(): Promise<NfcTag[]> {
  return store()
    .tags.filter((t) => t.petId === null && (t.status === "issued" || t.status === "active"))
    .sort((a, b) => (a.label ?? "").localeCompare(b.label ?? ""));
}

export async function listUnassignedTagsPage(
  request: PageRequest = {},
): Promise<Page<NfcTag> & { readyCount: number }> {
  const matched = await listUnassignedTags();
  const resolved = resolvePage(request, matched.length);
  const readyCount = matched.filter((t) => t.status === "active").length;
  return {
    ...toPage(
      matched.slice(resolved.from, resolved.from + resolved.pageSize),
      matched.length,
      resolved,
    ),
    readyCount,
  };
}

export async function listRemovedStockTags(): Promise<NfcTag[]> {
  return store()
    .tags.filter((t) => t.petId === null && t.status === "revoked" && !t.numberReleasedAt)
    .sort((a, b) => (b.revokedAt ?? "").localeCompare(a.revokedAt ?? ""));
}

export async function listRemovedStockTagsPage(request: PageRequest = {}): Promise<Page<NfcTag>> {
  const matched = await listRemovedStockTags();
  const resolved = resolvePage(request, matched.length);
  return toPage(
    matched.slice(resolved.from, resolved.from + resolved.pageSize),
    matched.length,
    resolved,
  );
}

/** The live pet whose photograph this is, if any. */
export async function getPetByPhotoPath(photoPath: string): Promise<Pet | null> {
  return store().pets.find((p) => p.photoPath === photoPath && !p.archivedAt) ?? null;
}

export async function listPerformanceAttempts(
  query: PerformanceQuery = {},
): Promise<PerformanceAttemptRecord[]> {
  return store()
    .performanceAttempts.filter(
      (a) =>
        (!query.since || a.occurredAt >= query.since) &&
        (!query.platform || a.platform === query.platform) &&
        (!query.operation || a.operation === query.operation) &&
        (!query.label || a.testId === query.label),
    )
    .map((attempt) => ({ ...attempt }))
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
}
