import { DATA_SOURCE } from "./source";
import * as fixtures from "./repository.fixtures";
import * as supabase from "./repository.supabase";
import type {
  Barangay,
  BarangayBoundary,
  CapabilityGrant,
  NfcTag,
  Owner,
  Pet,
  Profile,
  ScanEvent,
  TrustedDevice,
  PerformanceAttemptRecord,
  RegistrationCountRow,
  VaccinationRecord,
} from "@identipet/domain";
import type {
  DashboardCounts,
  DuplicateOwnerMatch,
  OwnerFilters,
  Page,
  PageRequest,
  PetFilters,
} from "./repository.types";

/**
 * Read-side data access. The seam between the application and its backend.
 *
 * Every screen imports from here and nothing else, which is what made
 * attaching a real database a change in this directory rather than in
 * fourteen pages. Two implementations satisfy the same contract:
 *
 *   * `repository.fixtures.ts` — in-memory, deterministic, the DEFAULT.
 *   * `repository.supabase.ts` — PostgreSQL, through the request's
 *     authenticated client, so every policy in migration 004 applies.
 *
 * ## Why fixtures remain the default
 *
 * The 495-test E2E suite depends on knowing exactly what is in the register.
 * Pointed at a shared database it would be testing whatever the last run left
 * behind, and the specs that deliberately create near-duplicate households
 * would start flagging each other. Determinism is what makes those tests mean
 * something.
 *
 * So `IDENTIPET_DATA_SOURCE=supabase` is opt-in, per environment, and it also
 * turns off the fake development session — a real database needs a real
 * `auth.uid()` before any policy can mean anything. See `source.ts`.
 *
 * ## Why this dispatches per call rather than picking a module once
 *
 * It reads `DATA_SOURCE` at each call instead of exporting one chosen module,
 * so a test can exercise both backends in one process. The cost is a boolean
 * check per read, against a query that is already crossing a socket.
 */

export { DATA_SOURCE } from "./source";
export type {
  DashboardCounts,
  DuplicateOwnerMatch,
  OwnerFilters,
  PetFilters,
} from "./repository.types";

/** The backend for this call. Named so stack traces say which one ran. */
function backend() {
  return DATA_SOURCE === "supabase" ? supabase : fixtures;
}

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

export async function listBarangays(): Promise<Barangay[]> {
  return backend().listBarangays();
}

/** Active barangay outlines, for the map. Empty until geometry is imported. */
export async function listBarangayBoundaries(): Promise<BarangayBoundary[]> {
  return backend().listBarangayBoundaries();
}

export async function listProfiles(): Promise<Profile[]> {
  return backend().listProfiles();
}

export async function listProfilesPage(request: PageRequest = {}): Promise<Page<Profile>> {
  return backend().listProfilesPage(request);
}

// ---------------------------------------------------------------------------
// Owners
// ---------------------------------------------------------------------------

/**
 * One page of households. What a list SCREEN calls.
 *
 * `listOwners` reads the whole register — it walks PostgREST's response cap to
 * do it — and exists for the CSV exports and the map's join. A screen that
 * called it would render every household in the city to show the first fifty.
 */
export async function listOwnersPage(
  filters: OwnerFilters = {},
  request: PageRequest = {},
): Promise<Page<Owner>> {
  return backend().listOwnersPage(filters, request);
}

export async function listOwners(
  filters: OwnerFilters = {},
  requireStableCount = false,
): Promise<Owner[]> {
  return backend().listOwners(filters, requireStableCount);
}

/**
 * One owner, INCLUDING archived.
 *
 * Lists exclude archived records; a direct fetch must not, or an archived
 * record becomes a 404 that can never be restored. The detail page is
 * responsible for saying clearly that what you are looking at is archived.
 */
export async function getOwner(id: string): Promise<Owner | null> {
  return backend().getOwner(id);
}

/**
 * Archived households, most recently archived first. For the Archive page,
 * where they can be restored; every other list leaves them out.
 */
export async function listArchivedOwners(): Promise<Owner[]> {
  return backend().listArchivedOwners();
}

export async function listArchivedOwnersPage(request: PageRequest = {}): Promise<Page<Owner>> {
  return backend().listArchivedOwnersPage(request);
}

/** Owners whose canonical name closely matches a candidate, most similar first. */
export async function findPossibleDuplicateOwners(
  firstName: string,
  lastName: string,
  excludeId?: string,
): Promise<DuplicateOwnerMatch[]> {
  return backend().findPossibleDuplicateOwners(firstName, lastName, excludeId);
}

// ---------------------------------------------------------------------------
// Pets
// ---------------------------------------------------------------------------

/** One page of animals. See `listOwnersPage`. */
export async function listPetsPage(
  filters: PetFilters = {},
  request: PageRequest = {},
): Promise<Page<Pet>> {
  return backend().listPetsPage(filters, request);
}

export async function listPets(
  filters: PetFilters = {},
  requireStableCount = false,
): Promise<Pet[]> {
  return backend().listPets(filters, requireStableCount);
}

/** One pet, INCLUDING archived. See getOwner for why. */
export async function getPet(id: string): Promise<Pet | null> {
  return backend().getPet(id);
}

/** Archived animals, most recently archived first. See listArchivedOwners. */
export async function listArchivedPets(): Promise<Pet[]> {
  return backend().listArchivedPets();
}

export async function listArchivedPetsPage(request: PageRequest = {}): Promise<Page<Pet>> {
  return backend().listArchivedPetsPage(request);
}

export async function listPetsForOwner(ownerId: string): Promise<Pet[]> {
  return backend().listPetsForOwner(ownerId);
}

// ---------------------------------------------------------------------------
// Tags, vaccinations, scans
// ---------------------------------------------------------------------------

export async function listTagsForPet(petId: string): Promise<NfcTag[]> {
  return backend().listTagsForPet(petId);
}

export async function getActiveTagForPet(petId: string): Promise<NfcTag | null> {
  return backend().getActiveTagForPet(petId);
}

export async function listVaccinationsForPet(petId: string): Promise<VaccinationRecord[]> {
  return backend().listVaccinationsForPet(petId);
}

/**
 * Every vaccination row for a pet, INCLUDING archived ones.
 *
 * `listVaccinationsForPet` returns only the live records, which is what the
 * clinical summary and vaccination-standing calculation should use. This one
 * is for the history view, where a corrected record must remain visible
 * alongside its replacement — hiding it would defeat the point of keeping it.
 */
export async function listVaccinationHistoryForPet(petId: string): Promise<VaccinationRecord[]> {
  return backend().listVaccinationHistoryForPet(petId);
}

export async function listRecentScans(limit = 25): Promise<ScanEvent[]> {
  return backend().listRecentScans(limit);
}

export async function listRecentScansPage(request: PageRequest = {}): Promise<Page<ScanEvent>> {
  return backend().listRecentScansPage(request);
}

// ---------------------------------------------------------------------------
// Dashboard aggregates
// ---------------------------------------------------------------------------

export async function getDashboardCounts(): Promise<DashboardCounts> {
  return backend().getDashboardCounts();
}

/**
 * Households and animals registered per month, split by archived-or-not.
 * Counts only, in the pilot's months. `summariseRegistrations` shapes them.
 */
export async function listRegistrationCounts(): Promise<RegistrationCountRow[]> {
  return backend().listRegistrationCounts();
}

/** One vaccination row, INCLUDING archived. A correction diffs against it. */
export async function getVaccination(id: string): Promise<VaccinationRecord | null> {
  return backend().getVaccination(id);
}

/** One tag by id, whatever its status. */
export async function getTag(id: string): Promise<NfcTag | null> {
  return backend().getTag(id);
}

/** One staff record by id. */
export async function getProfile(id: string): Promise<Profile | null> {
  return backend().getProfile(id);
}

/** The tag whose stored digest matches. Lookup is by digest, never by token. */
export async function findTagByTokenHash(tokenHash: string): Promise<NfcTag | null> {
  return backend().findTagByTokenHash(tokenHash);
}

/** The tag carrying a printed ID (e.g. CDO-000001), if any. */
export async function findTagByLabel(label: string): Promise<NfcTag | null> {
  return backend().findTagByLabel(label);
}

/** Every per-person permission exception, in both directions. */
export async function listCapabilityGrants(): Promise<CapabilityGrant[]> {
  return backend().listCapabilityGrants();
}

/** Devices a staff member has signed in on. Scope is decided by policy. */
export async function listTrustedDevices(): Promise<TrustedDevice[]> {
  return backend().listTrustedDevices();
}

/** Stock: tags with an ID and no animal yet, issued or confirmed. */
export async function listUnassignedTags(): Promise<NfcTag[]> {
  return backend().listUnassignedTags();
}

export async function listUnassignedTagsPage(
  request: PageRequest = {},
): Promise<Page<NfcTag> & { readyCount: number }> {
  return backend().listUnassignedTagsPage(request);
}

/** Every active tag, for reports that need one lookup per pet. */
export async function listActiveTags(): Promise<NfcTag[]> {
  return backend().listActiveTags();
}

/** Live and stock tags whose printed ID contains `search`: the first `limit`, and how many in all. */
export async function searchTagsByLabel(
  search: string,
  limit: number,
  offset = 0,
): Promise<{ rows: NfcTag[]; total: number }> {
  return backend().searchTagsByLabel(search, limit, offset);
}

/**
 * Tags removed from storage: never on a pet, deactivated. Most recent first.
 * Kept listable so a removal made by mistake can be undone.
 */
export async function listRemovedStockTags(): Promise<NfcTag[]> {
  return backend().listRemovedStockTags();
}

export async function listRemovedStockTagsPage(request: PageRequest = {}): Promise<Page<NfcTag>> {
  return backend().listRemovedStockTagsPage(request);
}

/** The live pet whose photograph this is, if any. */
export async function getPetByPhotoPath(photoPath: string): Promise<Pet | null> {
  return backend().getPetByPhotoPath(photoPath);
}

/** What `listPerformanceAttempts` narrows to. Absent means all. */
export interface PerformanceQuery {
  /** Only attempts at or after this instant. */
  since?: string;
  platform?: PerformanceAttemptRecord["platform"] | null;
  operation?: PerformanceAttemptRecord["operation"] | null;
  /** A test label; null for every attempt. */
  label?: string | null;
}

/** Scan performance attempts (kept 30 days), oldest first. */
export async function listPerformanceAttempts(
  query: PerformanceQuery = {},
): Promise<PerformanceAttemptRecord[]> {
  return backend().listPerformanceAttempts(query);
}
