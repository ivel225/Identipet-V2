import "server-only";

import { createClient } from "@/lib/supabase/server";
import type {
  Capability,
  NfcTag,
  Owner,
  Pet,
  Profile,
  RegistrationStatus,
  ScanResult,
  UserRole,
  VaccinationRecord,
} from "@identipet/domain";
import type {
  OwnerWriteInput,
  PetWriteInput,
  TagIssueInput,
  VaccinationWriteInput,
  WriteOutcome,
} from "./writes.types";

/**
 * Write-side data access, in PostgreSQL.
 *
 * Every statement goes through the request's authenticated client, so the
 * policies decide what may be written — `owners_insert` refusing a
 * `verified` record to somebody without `edit_verified_records`, and so on.
 * The application checks the same rules first so the person gets a sentence
 * rather than a stack trace, but the database is what actually enforces them.
 * The policy matrix proves it does.
 */

/**
 * Optimistic concurrency, as a WHERE clause.
 *
 * `.eq("version", baseVersion)` is the whole mechanism: the update matches no
 * row if somebody else has saved since this caller read it, and the trigger
 * bumps `version` on every successful write. Read-then-write would have a gap
 * between the two statements; this has none.
 *
 * The distinction that matters when nothing was updated: the row may be gone,
 * or it may have moved on. Those need different messages, so the caller looks
 * again to find out which.
 */
async function resolveMissedUpdate(
  table: "owners" | "pets",
  id: string,
): Promise<WriteOutcome<never>> {
  const supabase = await createClient();
  const { data } = await supabase.from(table).select("version").eq("id", id).maybeSingle();

  if (!data) return { ok: false, reason: "not_found" };
  return { ok: false, reason: "conflict", currentVersion: data.version };
}

/**
 * Columns a write may read back.
 *
 * `household_location` is absent, as everywhere else — an insert or update
 * that asked for it back would be refused, and the point never belongs in a
 * response the application handles.
 */
const OWNER_RETURNING =
  "id, first_name, middle_name, last_name, full_name, contact_number, email, " +
  "address_line, barangay_id, has_household_location, location_source, " +
  "location_verified_at, registration_status, created_at, updated_at, version, " +
  "archived_at, archive_reason, barangays ( name )";

interface OwnerReturned {
  id: string;
  first_name: string;
  middle_name: string | null;
  last_name: string;
  full_name: string;
  contact_number: string | null;
  email: string | null;
  address_line: string | null;
  barangay_id: string | null;
  has_household_location: boolean;
  location_source: Owner["locationSource"];
  location_verified_at: string | null;
  registration_status: RegistrationStatus;
  created_at: string;
  updated_at: string;
  version: number;
  archived_at: string | null;
  archive_reason: string | null;
  barangays?: { name: string } | null;
}

function toOwner(row: OwnerReturned): Owner {
  return {
    id: row.id,
    firstName: row.first_name,
    middleName: row.middle_name,
    lastName: row.last_name,
    fullName: row.full_name,
    contactNumber: row.contact_number,
    email: row.email,
    addressLine: row.address_line,
    barangayId: row.barangay_id,
    barangayName: row.barangays?.name ?? null,
    hasHouseholdLocation: row.has_household_location,
    locationSource: row.location_source,
    locationVerifiedAt: row.location_verified_at,
    registrationStatus: row.registration_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
    archivedAt: row.archived_at,
    archiveReason: row.archive_reason,
  };
}

/*
  `full_name` is a generated column in the database and must not be written.
  The fixture backend composes it in TypeScript; here the database owns it, so
  the two cannot disagree about how a middle initial is joined.
*/
function ownerColumns(input: OwnerWriteInput) {
  return {
    first_name: input.firstName,
    middle_name: input.middleName,
    last_name: input.lastName,
    contact_number: input.contactNumber,
    email: input.email,
    address_line: input.addressLine,
    barangay_id: input.barangayId,
  };
}

export async function createOwner(
  input: OwnerWriteInput,
  status: RegistrationStatus,
): Promise<WriteOutcome<Owner>> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("owners")
    .insert({ ...ownerColumns(input), registration_status: status })
    .select(OWNER_RETURNING)
    .single();

  if (error) return { ok: false, reason: "refused", message: error.message };
  return { ok: true, value: toOwner(data as unknown as OwnerReturned) };
}

export async function updateOwner(
  id: string,
  baseVersion: number,
  input: OwnerWriteInput,
): Promise<WriteOutcome<Owner>> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("owners")
    .update(ownerColumns(input))
    .eq("id", id)
    .eq("version", baseVersion)
    .select(OWNER_RETURNING)
    .maybeSingle();

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (!data) return resolveMissedUpdate("owners", id);

  return { ok: true, value: toOwner(data as unknown as OwnerReturned) };
}

const PET_RETURNING =
  "id, owner_id, name, species, breed, sex, color, birth_date, " +
  "distinguishing_marks, photo_path, registration_status, created_at, " +
  "updated_at, version, archived_at, archive_reason";

interface PetReturned {
  id: string;
  owner_id: string;
  name: string;
  species: Pet["species"];
  breed: string | null;
  sex: Pet["sex"];
  color: string | null;
  birth_date: string | null;
  distinguishing_marks: string | null;
  photo_path: string | null;
  registration_status: RegistrationStatus;
  created_at: string;
  updated_at: string;
  version: number;
  archived_at: string | null;
  archive_reason: string | null;
}

function toPet(row: PetReturned): Pet {
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    species: row.species,
    breed: row.breed,
    sex: row.sex,
    color: row.color,
    birthDate: row.birth_date,
    distinguishingMarks: row.distinguishing_marks,
    photoPath: row.photo_path,
    registrationStatus: row.registration_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
    archivedAt: row.archived_at,
    archiveReason: row.archive_reason,
  };
}

function petColumns(input: PetWriteInput) {
  return {
    owner_id: input.ownerId,
    name: input.name,
    species: input.species,
    breed: input.breed,
    sex: input.sex,
    color: input.color,
    birth_date: input.birthDate,
    distinguishing_marks: input.distinguishingMarks,
  };
}

export async function createPet(
  input: PetWriteInput,
  status: RegistrationStatus,
): Promise<WriteOutcome<Pet>> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("pets")
    .insert({ ...petColumns(input), registration_status: status })
    .select(PET_RETURNING)
    .single();

  if (error) return { ok: false, reason: "refused", message: error.message };
  return { ok: true, value: toPet(data as unknown as PetReturned) };
}

export async function updatePet(
  id: string,
  baseVersion: number,
  input: PetWriteInput,
): Promise<WriteOutcome<Pet>> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("pets")
    .update(petColumns(input))
    .eq("id", id)
    .eq("version", baseVersion)
    .select(PET_RETURNING)
    .maybeSingle();

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (!data) return resolveMissedUpdate("pets", id);

  return { ok: true, value: toPet(data as unknown as PetReturned) };
}

const VACCINATION_RETURNING =
  "id, pet_id, vaccine_name, date_administered, next_due_date, dose, manufacturer, " +
  "batch_lot, administered_by, facility, notes, corrected_from_id, correction_reason, " +
  "archived_at, archive_reason";

interface VaccinationReturned {
  id: string;
  pet_id: string;
  vaccine_name: string;
  date_administered: string;
  next_due_date: string | null;
  dose: string | null;
  manufacturer: string | null;
  batch_lot: string | null;
  administered_by: string | null;
  facility: string | null;
  notes: string | null;
  corrected_from_id: string | null;
  correction_reason: string | null;
  archived_at: string | null;
  archive_reason: string | null;
}

function toVaccination(row: VaccinationReturned): VaccinationRecord {
  return {
    id: row.id,
    petId: row.pet_id,
    vaccineName: row.vaccine_name,
    dateAdministered: row.date_administered,
    nextDueDate: row.next_due_date,
    dose: row.dose,
    manufacturer: row.manufacturer,
    batchLot: row.batch_lot,
    administeredBy: row.administered_by,
    facility: row.facility,
    notes: row.notes,
    correctedFromId: row.corrected_from_id,
    correctionReason: row.correction_reason,
    archivedAt: row.archived_at,
    archiveReason: row.archive_reason,
  };
}

export async function createVaccination(
  input: VaccinationWriteInput,
): Promise<WriteOutcome<VaccinationRecord>> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("vaccination_records")
    .insert({
      pet_id: input.petId,
      vaccine_name: input.vaccineName,
      date_administered: input.dateAdministered,
      next_due_date: input.nextDueDate,
      dose: input.dose,
      manufacturer: input.manufacturer,
      batch_lot: input.batchLot,
      administered_by: input.administeredBy,
      facility: input.facility,
      notes: input.notes,
    })
    .select(VACCINATION_RETURNING)
    .single();

  if (error) return { ok: false, reason: "refused", message: error.message };
  return { ok: true, value: toVaccination(data as unknown as VaccinationReturned) };
}

/**
 * Archive the original and insert its replacement, in one transaction.
 *
 * Through an RPC rather than two statements, because PostgREST runs each call
 * in its own transaction. A failure between them would leave a clinical record
 * archived with no replacement — which reads as a vaccination that never
 * happened, on a register a clinic makes decisions from.
 */
export async function correctVaccination(
  originalId: string,
  reason: string,
  input: VaccinationWriteInput,
): Promise<WriteOutcome<VaccinationRecord>> {
  const supabase = await createClient();

  const { data: newId, error } = await supabase.rpc("correct_vaccination", {
    p_original_id: originalId,
    p_reason: reason,
    p_vaccine_name: input.vaccineName,
    p_date_administered: input.dateAdministered,
    p_next_due_date: input.nextDueDate,
    p_dose: input.dose,
    p_manufacturer: input.manufacturer,
    p_batch_lot: input.batchLot,
    p_administered_by: input.administeredBy,
    p_facility: input.facility,
    p_notes: input.notes,
  });

  if (error) {
    /*
      The function raises `no_data_found` for a record that is missing OR
      already corrected, and the caller needs to tell those apart to say
      "correct the current record instead". A second look answers it without
      the function having to distinguish them itself.
    */
    const { data: existing } = await supabase
      .from("vaccination_records")
      .select("archived_at")
      .eq("id", originalId)
      .maybeSingle();

    if (!existing) return { ok: false, reason: "not_found" };
    return { ok: false, reason: "refused", message: "already corrected" };
  }

  const { data, error: readError } = await supabase
    .from("vaccination_records")
    .select(VACCINATION_RETURNING)
    .eq("id", newId as string)
    .single();

  if (readError) return { ok: false, reason: "refused", message: readError.message };
  return { ok: true, value: toVaccination(data as unknown as VaccinationReturned) };
}

const TAG_RETURNING =
  "id, pet_id, token_hash, status, issued_at, verified_at, revoked_at, " +
  "revoked_reason, replaced_tag_id";

interface TagReturned {
  id: string;
  pet_id: string;
  token_hash: string;
  status: NfcTag["status"];
  issued_at: string;
  verified_at: string | null;
  revoked_at: string | null;
  revoked_reason: string | null;
  replaced_tag_id: string | null;
}

function toTag(row: TagReturned): NfcTag {
  return {
    id: row.id,
    petId: row.pet_id,
    tokenHash: row.token_hash,
    status: row.status,
    issuedAt: row.issued_at,
    verifiedAt: row.verified_at,
    revokedAt: row.revoked_at,
    revokedReason: row.revoked_reason,
    replacedTagId: row.replaced_tag_id,
  };
}

export async function issueTag(input: TagIssueInput): Promise<WriteOutcome<NfcTag>> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("nfc_tags")
    .insert({ pet_id: input.petId, token_hash: input.tokenHash, status: "issued" })
    .select(TAG_RETURNING)
    .single();

  /*
    A refusal here is most likely `nfc_tags_one_active_per_pet` — the partial
    unique index that allows one issued-or-active tag per animal. The action
    checks for a live tag first so the person gets a sentence; this is what
    makes it true against a second request that arrived in between.
  */
  if (error) return { ok: false, reason: "refused", message: error.message };
  return { ok: true, value: toTag(data as unknown as TagReturned) };
}

export async function markTagVerified(tagId: string): Promise<WriteOutcome<NfcTag>> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("nfc_tags")
    .update({ status: "active", verified_at: new Date().toISOString() })
    .eq("id", tagId)
    // Only a newly issued tag can be verified, enforced in the WHERE rather
    // than by reading first — two statements would leave a gap in which the
    // tag could be replaced by somebody else.
    .eq("status", "issued")
    .select(TAG_RETURNING)
    .maybeSingle();

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (!data) return { ok: false, reason: "not_found" };
  return { ok: true, value: toTag(data as unknown as TagReturned) };
}

export async function replaceTag(
  oldTagId: string,
  newTokenHash: string,
  reason: string,
): Promise<WriteOutcome<NfcTag>> {
  const supabase = await createClient();

  const { data: newId, error } = await supabase.rpc("replace_nfc_tag", {
    p_old_tag_id: oldTagId,
    p_new_token_hash: newTokenHash,
    p_reason: reason,
  });

  if (error) {
    const { data: existing } = await supabase
      .from("nfc_tags")
      .select("status")
      .eq("id", oldTagId)
      .maybeSingle();

    if (!existing) return { ok: false, reason: "not_found" };
    return { ok: false, reason: "refused", message: "already inactive" };
  }

  const { data, error: readError } = await supabase
    .from("nfc_tags")
    .select(TAG_RETURNING)
    .eq("id", newId as string)
    .single();

  if (readError) return { ok: false, reason: "refused", message: readError.message };
  return { ok: true, value: toTag(data as unknown as TagReturned) };
}

export async function deactivateTag(tagId: string, reason: string): Promise<WriteOutcome<NfcTag>> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("nfc_tags")
    .update({
      status: "revoked",
      revoked_at: new Date().toISOString(),
      revoked_reason: reason,
    })
    .eq("id", tagId)
    .in("status", ["issued", "active"])
    .select(TAG_RETURNING)
    .maybeSingle();

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (!data) {
    const { data: existing } = await supabase
      .from("nfc_tags")
      .select("status")
      .eq("id", tagId)
      .maybeSingle();
    if (!existing) return { ok: false, reason: "not_found" };
    return { ok: false, reason: "refused", message: "already inactive" };
  }

  return { ok: true, value: toTag(data as unknown as TagReturned) };
}

/**
 * Soft archive and restore.
 *
 * The precondition is in the WHERE clause, not in a preceding read: `.is()` on
 * `archived_at` means the update matches nothing if the record is already in
 * the state being asked for. A read-then-write would decide that from a
 * snapshot and then act on it, with a gap in between.
 *
 * `archive_reason` is set with `archived_at` and cleared with it, because the
 * `*_archive_coherent` CHECK constraints refuse a half-archived row — a
 * timestamp with no reason is how an archive becomes unauditable.
 */
export async function setArchiveState(
  table: "owners" | "pets",
  id: string,
  archived: boolean,
  reason: string | null,
): Promise<WriteOutcome<Owner | Pet>> {
  const supabase = await createClient();
  const returning = table === "owners" ? OWNER_RETURNING : PET_RETURNING;

  const query = supabase
    .from(table)
    .update({
      archived_at: archived ? new Date().toISOString() : null,
      archive_reason: archived ? reason : null,
    })
    .eq("id", id);

  const { data, error } = await (
    archived ? query.is("archived_at", null) : query.not("archived_at", "is", null)
  )
    .select(returning)
    .maybeSingle();

  if (error) return { ok: false, reason: "refused", message: error.message };

  if (!data) {
    const { data: existing } = await supabase.from(table).select("id").eq("id", id).maybeSingle();
    if (!existing) return { ok: false, reason: "not_found" };
    return {
      ok: false,
      reason: "refused",
      message: archived ? "already archived" : "not archived",
    };
  }

  return table === "owners"
    ? { ok: true, value: toOwner(data as unknown as OwnerReturned) }
    : { ok: true, value: toPet(data as unknown as PetReturned) };
}

export async function setProfileRole(
  profileId: string,
  role: UserRole,
): Promise<WriteOutcome<Profile>> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("profiles")
    .update({ role })
    .eq("id", profileId)
    .select("id, display_name, role, active, created_at")
    .maybeSingle();

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (!data) return { ok: false, reason: "not_found" };

  return {
    ok: true,
    value: {
      id: data.id,
      displayName: data.display_name,
      role: data.role,
      active: data.active,
      createdAt: data.created_at,
    },
  };
}

export async function setProfileActive(
  profileId: string,
  active: boolean,
): Promise<WriteOutcome<Profile>> {
  const supabase = await createClient();

  /*
    `deactivated_at` moves with `active`, because `profiles_deactivation_coherent`
    refuses any other combination — an inactive account with no record of when,
    or an active one still carrying a deactivation date. The schema-invariant
    suite proves both are rejected.
  */
  const { data, error } = await supabase
    .from("profiles")
    .update({ active, deactivated_at: active ? null : new Date().toISOString() })
    .eq("id", profileId)
    .select("id, display_name, role, active, created_at")
    .maybeSingle();

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (!data) return { ok: false, reason: "not_found" };

  return {
    ok: true,
    value: {
      id: data.id,
      displayName: data.display_name,
      role: data.role,
      active: data.active,
      createdAt: data.created_at,
    },
  };
}

/**
 * One exception per person per capability, enforced by the database.
 *
 * `onConflict` targets the UNIQUE constraint from migration 001 so a second
 * grant REPLACES the first rather than failing or stacking. Two rows for the
 * same pair would make "why can this person not do X" unanswerable, which is
 * the question the grant record exists to answer.
 */
export async function upsertCapabilityGrant(grant: {
  profileId: string;
  capability: Capability;
  granted: boolean;
  reason: string;
  expiresAt: string | null;
}): Promise<WriteOutcome<null>> {
  const supabase = await createClient();

  const { error } = await supabase.from("profile_capability_grants").upsert(
    {
      profile_id: grant.profileId,
      capability: grant.capability,
      granted: grant.granted,
      reason: grant.reason,
      expires_at: grant.expiresAt,
    },
    { onConflict: "profile_id,capability" },
  );

  if (error) return { ok: false, reason: "refused", message: error.message };
  return { ok: true, value: null };
}

export async function removeCapabilityGrant(
  profileId: string,
  capability: Capability,
): Promise<WriteOutcome<{ granted: boolean }>> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("profile_capability_grants")
    .delete()
    .eq("profile_id", profileId)
    .eq("capability", capability)
    .select("granted")
    .maybeSingle();

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (!data) return { ok: false, reason: "not_found" };
  return { ok: true, value: { granted: data.granted } };
}

/**
 * Resolve a tag digest and record the scan.
 *
 * One RPC, and it has to be. `scan_events` has no INSERT policy: the
 * application talks to PostgREST as the signed-in user, so a policy permissive
 * enough for this route would be permissive enough for a phone to post itself
 * a `known` scan naming any pet in the register — and `can_view_exact_location`
 * reads exactly those rows to decide whether field personnel may see a
 * household's address. One forged row would be any door in the city.
 *
 * `resolve_scan` therefore decides the outcome from the digest it is given and
 * records the row itself. A caller presents a token; it cannot assert what
 * that token resolved to.
 *
 * `actorId` is not passed: the function uses `auth.uid()`, which is the only
 * value it will attribute a row to.
 */
export async function resolveTagDigest(
  tokenHash: string,
  _actorId: string | null,
): Promise<{ result: ScanResult; petId: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("resolve_scan", { p_token_hash: tokenHash });

  /*
    A failed resolution is `unknown`, not an exception.

    The caller is holding a phone against a collar. "Not recognised" is an
    answer they can act on; a stack trace is not, and treating a transient
    fault as a match would be worse than either.
  */
  if (error) return { result: "unknown", petId: null };

  const row = (Array.isArray(data) ? data[0] : data) as
    { result: ScanResult; pet_id: string | null } | undefined;

  if (!row) return { result: "unknown", petId: null };
  return { result: row.result, petId: row.pet_id };
}

/**
 * Records a scan refused before any lookup.
 *
 * A separate, deliberately narrow function: it accepts only `malformed` and
 * `rate_limited` — the database re-checks that — and writes `pet_id` null
 * unconditionally. So the one path a client CAN drive cannot manufacture the
 * pet-bearing row that grants exact-location access.
 */
export async function recordScanRefusal(
  _actorId: string | null,
  result: ScanResult,
): Promise<void> {
  const supabase = await createClient();
  await supabase.rpc("record_scan_refusal", { p_result: result });
}

/**
 * Point a pet at its photograph, or at none.
 *
 * No `baseVersion`, and unlike every other update in this file that is
 * deliberate. Optimistic concurrency exists to stop one person's edit
 * overwriting another's without either noticing — but the bytes have already
 * been written to storage by the time this runs, so a refusal here would leave
 * an orphaned object and an animal still showing the old picture. Last write
 * wins, and the audit trail records both attempts with who made them.
 *
 * The row is still matched on `archived_at is null`: attaching a photograph to
 * an archived animal is a different mistake, and one worth refusing.
 */
export async function setPetPhotoPath(
  petId: string,
  photoPath: string | null,
): Promise<WriteOutcome<{ updatedAt: string }>> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("pets")
    .update({ photo_path: photoPath })
    .eq("id", petId)
    .is("archived_at", null)
    .select("updated_at")
    .maybeSingle();

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (!data) return { ok: false, reason: "not_found" };

  return { ok: true, value: { updatedAt: data.updated_at } };
}
