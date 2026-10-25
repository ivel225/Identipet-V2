import "server-only";
import {
  accountCreationRefusal,
  PASSWORD_RESET_REFUSAL,
  passwordChangeRefusal,
} from "@/lib/auth/refusals";
import { logServerError } from "@/lib/log/server";

import { bearerToken, createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkCurrentPassword, setOwnPassword } from "@/lib/auth/current-password";
import type { AuditChange, PerformanceAttemptRecord } from "@identipet/domain";
import type { AuditSpec, PasswordReset, RemovalAuditSpec } from "./writes";
import { generateTemporaryPassword, grantExpiryInstant } from "@identipet/domain";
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
  OfflineTagInput,
  OfflineTagRegistered,
  OwnerWriteInput,
  PetWriteInput,
  StaffAccountCreated,
  StaffAccountInput,
  TagAssignResult,
  TagIssueInput,
  TagRenameResult,
  TagReplaceFromStockResult,
  TagRestoreResult,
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
 * Owners and pets both pass the base version to their audited SQL function,
 * whose UPDATE matches it inside the transaction that writes the audit entry.
 * Either path matches no
 * row if somebody else has saved since this caller read it, and the trigger
 * bumps `version` on every successful write. Read-then-write would have a gap
 * between the two statements; neither path does.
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
export async function createOwner(
  input: OwnerWriteInput,
  status: RegistrationStatus,
  audit: AuditSpec,
): Promise<WriteOutcome<Owner>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data: ownerId, error } = await supabase.rpc("create_owner_audited", {
    p_first_name: input.firstName,
    p_middle_name: input.middleName,
    p_last_name: input.lastName,
    p_contact_number: input.contactNumber,
    p_email: input.email,
    p_address_line: input.addressLine,
    p_barangay_id: input.barangayId,
    p_registration_status: status,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };
  const { data, error: readError } = await supabase
    .from("owners")
    .select(OWNER_RETURNING)
    .eq("id", ownerId as string)
    .single();

  if (readError) return { ok: false, reason: "refused", message: readError.message };
  return { ok: true, value: toOwner(data as unknown as OwnerReturned) };
}

export async function updateOwner(
  id: string,
  baseVersion: number,
  input: OwnerWriteInput,
  audit: AuditSpec,
): Promise<WriteOutcome<Owner>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data: outcome, error } = await supabase.rpc("update_owner_audited", {
    p_id: id,
    p_base_version: baseVersion,
    p_first_name: input.firstName,
    p_middle_name: input.middleName,
    p_last_name: input.lastName,
    p_contact_number: input.contactNumber,
    p_email: input.email,
    p_address_line: input.addressLine,
    p_barangay_id: input.barangayId,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (outcome !== "updated") return resolveMissedUpdate("owners", id);

  const { data, error: readError } = await supabase
    .from("owners")
    .select(OWNER_RETURNING)
    .eq("id", id)
    .maybeSingle();

  if (readError) return { ok: false, reason: "refused", message: readError.message };
  if (!data) return { ok: false, reason: "not_found" };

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

export async function createPet(
  input: PetWriteInput,
  status: RegistrationStatus,
  audit: AuditSpec,
): Promise<WriteOutcome<Pet>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data: petId, error } = await supabase.rpc("create_pet_audited", {
    p_owner_id: input.ownerId,
    p_name: input.name,
    p_species: input.species,
    p_breed: input.breed,
    p_sex: input.sex,
    p_color: input.color,
    p_birth_date: input.birthDate,
    p_distinguishing_marks: input.distinguishingMarks,
    p_registration_status: status,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };
  const { data, error: readError } = await supabase
    .from("pets")
    .select(PET_RETURNING)
    .eq("id", petId as string)
    .single();

  if (readError) return { ok: false, reason: "refused", message: readError.message };
  return { ok: true, value: toPet(data as unknown as PetReturned) };
}

export async function updatePet(
  id: string,
  baseVersion: number,
  input: PetWriteInput,
  audit: AuditSpec,
): Promise<WriteOutcome<Pet>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data: outcome, error } = await supabase.rpc("update_pet_audited", {
    p_id: id,
    p_base_version: baseVersion,
    p_owner_id: input.ownerId,
    p_name: input.name,
    p_species: input.species,
    p_breed: input.breed,
    p_sex: input.sex,
    p_color: input.color,
    p_birth_date: input.birthDate,
    p_distinguishing_marks: input.distinguishingMarks,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (outcome !== "updated") return resolveMissedUpdate("pets", id);

  const { data, error: readError } = await supabase
    .from("pets")
    .select(PET_RETURNING)
    .eq("id", id)
    .maybeSingle();

  if (readError) return { ok: false, reason: "refused", message: readError.message };
  if (!data) return { ok: false, reason: "not_found" };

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
  audit: AuditSpec,
): Promise<WriteOutcome<VaccinationRecord>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data: vaccinationId, error } = await supabase.rpc("create_vaccination_audited", {
    p_pet_id: input.petId,
    p_vaccine_name: input.vaccineName,
    p_date_administered: input.dateAdministered,
    p_next_due_date: input.nextDueDate,
    p_dose: input.dose,
    p_manufacturer: input.manufacturer,
    p_batch_lot: input.batchLot,
    p_administered_by: input.administeredBy,
    p_facility: input.facility,
    p_notes: input.notes,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };
  const { data, error: readError } = await supabase
    .from("vaccination_records")
    .select(VACCINATION_RETURNING)
    .eq("id", vaccinationId as string)
    .single();

  if (readError) return { ok: false, reason: "refused", message: readError.message };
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
  audit: AuditSpec,
): Promise<WriteOutcome<VaccinationRecord>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data: newId, error } = await supabase.rpc("correct_vaccination_audited", {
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
    p_action: audit.action,
    p_audit_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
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
  "revoked_reason, replaced_tag_id, label";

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
  label: string | null;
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
    label: row.label,
  };
}

export async function issueTag(
  input: TagIssueInput,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data: tagId, error } = await supabase.rpc("issue_nfc_tag_audited", {
    p_pet_id: input.petId,
    p_token_hash: input.tokenHash,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  /*
    A refusal here is most likely `nfc_tags_one_active_per_pet` — the partial
    unique index that allows one issued-or-active tag per animal. The action
    checks for a live tag first so the person gets a sentence; this is what
    makes it true against a second request that arrived in between.
  */
  if (error) return { ok: false, reason: "refused", message: error.message };
  const { data, error: readError } = await supabase
    .from("nfc_tags")
    .select(TAG_RETURNING)
    .eq("id", tagId as string)
    .single();
  if (readError) return { ok: false, reason: "refused", message: readError.message };
  return { ok: true, value: toTag(data as unknown as TagReturned) };
}

/**
 * A stock tag numbered offline, on sync. The number decision — keep the
 * proposed ID, or the next free one if another phone synced it first — is made
 * inside `register_offline_nfc_tag_audited`, under the numbering lock, so two
 * phones syncing together cannot both keep the same ID. See migration 048.
 */
export async function registerOfflineTag(
  input: OfflineTagInput,
  audit: AuditSpec,
): Promise<WriteOutcome<OfflineTagRegistered>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data, error } = await supabase.rpc("register_offline_nfc_tag_audited", {
    p_client_operation_id: input.clientOperationId,
    p_token_hash: input.tokenHash,
    p_proposed_label: input.proposedLabel,
    p_confirmed: input.confirmed,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });
  /*
    Only the function's own refusals are answers: the same operation with a
    different chip, or a chip registered twice (both raised as 23505). Anything
    else — a dropped connection, a timeout — says nothing about the tag, and is
    thrown so the route answers "try again" rather than a final refusal.
  */
  if (error?.code === "23505") return { ok: false, reason: "refused", message: error.message };
  if (error) throw new Error(`registerOfflineTag: ${error.message}`);

  const row = (Array.isArray(data) ? data[0] : data) as
    | { tag_id: string; label: string; renumbered: boolean; replayed: boolean; status: string }
    | undefined;
  if (!row) return { ok: false, reason: "refused", message: "No tag was registered." };
  return {
    ok: true,
    value: {
      tagId: row.tag_id,
      label: row.label,
      renumbered: row.renumbered,
      replayed: row.replayed,
      status: row.status === "active" ? "active" : "issued",
    },
  };
}

export async function assignTagToPet(
  label: string,
  petId: string,
  audit: AuditSpec,
): Promise<TagAssignResult> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data, error } = await supabase.rpc("assign_nfc_tag_audited", {
    p_label: label,
    p_pet_id: petId,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  /*
    `nfc_tags_one_active_per_pet` refusing a link that raced another one is
    the only error expected here, and it means exactly what `pet_has_tag`
    says. Anything else is reported the same way rather than as success.
  */
  if (error) return error.code === "23505" ? "pet_has_tag" : "not_found";
  return (data as TagAssignResult | null) ?? "not_found";
}

export async function replaceTagWithStock(
  oldTagId: string,
  label: string,
  reason: string,
  audit: AuditSpec,
): Promise<TagReplaceFromStockResult> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data, error } = await supabase.rpc("replace_nfc_tag_with_stock_audited", {
    p_old_tag_id: oldTagId,
    p_label: label,
    p_replacement_reason: reason,
    p_action: audit.action,
    p_audit_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  // The function answers every expected refusal in words; anything that
  // raises rolled the whole replacement back, and is reported as a failure.
  if (error) return "not_found";
  return (data as TagReplaceFromStockResult | null) ?? "not_found";
}

export async function renameTagLabel(
  tagId: string,
  label: string,
  audit: AuditSpec,
): Promise<TagRenameResult> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data, error } = await supabase.rpc("rename_nfc_tag_label_audited", {
    p_tag_id: tagId,
    p_label: label,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  // A taken ID comes back as `taken`, not as an error; anything that does
  // raise is reported as a failure rather than as success.
  if (error) return "not_found";
  return (data as TagRenameResult | null) ?? "not_found";
}

export async function restoreRemovedTag(
  tagId: string,
  audit: AuditSpec,
): Promise<TagRestoreResult> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data, error } = await supabase.rpc("restore_stock_tag_audited", {
    p_tag_id: tagId,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return "not_found";
  return (data as TagRestoreResult | null) ?? "not_found";
}

export async function markTagVerified(
  tagId: string,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data: verified, error } = await supabase.rpc("verify_nfc_tag_audited", {
    p_tag_id: tagId,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (!verified) return { ok: false, reason: "not_found" };
  const { data, error: readError } = await supabase
    .from("nfc_tags")
    .select(TAG_RETURNING)
    .eq("id", tagId)
    .single();
  if (readError) return { ok: false, reason: "refused", message: readError.message };
  return { ok: true, value: toTag(data as unknown as TagReturned) };
}

export async function replaceTag(
  oldTagId: string,
  newTokenHash: string,
  reason: string,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data: newId, error } = await supabase.rpc("replace_nfc_tag_audited", {
    p_old_tag_id: oldTagId,
    p_new_token_hash: newTokenHash,
    p_replacement_reason: reason,
    p_action: audit.action,
    p_audit_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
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

export async function deactivateTag(
  tagId: string,
  reason: string | null,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data: deactivated, error } = await supabase.rpc("deactivate_nfc_tag_audited", {
    p_tag_id: tagId,
    p_revocation_reason: reason,
    p_action: audit.action,
    p_audit_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (!deactivated) {
    const { data: existing } = await supabase
      .from("nfc_tags")
      .select("status")
      .eq("id", tagId)
      .maybeSingle();
    if (!existing) return { ok: false, reason: "not_found" };
    return { ok: false, reason: "refused", message: "already inactive" };
  }

  const { data, error: readError } = await supabase
    .from("nfc_tags")
    .select(TAG_RETURNING)
    .eq("id", tagId)
    .single();
  if (readError) return { ok: false, reason: "refused", message: readError.message };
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
  audit: AuditSpec,
): Promise<WriteOutcome<Owner | Pet>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  /*
    The archive and its audit entry in one transaction. Checklist item 22:
    archiving is this project's substitute for deletion, so a record vanishing
    from every search with nothing saying who removed it is exactly the event
    somebody would come looking for.

    `archive_keeps_households_whole` fires inside this transaction too, so a
    refused archive takes its audit entry with it rather than recording
    something the database then rejected.
  */
  const { data, error } = await supabase.rpc(
    table === "owners" ? "set_owner_archive_audited" : "set_pet_archive_audited",
    {
      p_id: id,
      p_archived: archived,
      p_archive_reason: archived ? reason : null,
      p_action: audit.action,
      p_reason: audit.reason ?? null,
      p_before: before,
      p_after: after,
    },
  );

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (data === "not_found") return { ok: false, reason: "not_found" };
  if (data === "unchanged") {
    return {
      ok: false,
      reason: "refused",
      message: archived ? "already archived" : "not archived",
    };
  }

  /*
    Read back through the column list the caller's mapper expects, rather than
    having the function build it. That list carries a join -- `barangays (
      name )` -- and reproducing its nested shape in SQL would duplicate
    something the query owns. This is a READ after a committed write; what had
    to be atomic already was.
  */
  const returning = table === "owners" ? OWNER_RETURNING : PET_RETURNING;
  const { data: row, error: readError } = await supabase
    .from(table)
    .select(returning)
    .eq("id", id)
    .maybeSingle();

  if (readError) return { ok: false, reason: "refused", message: readError.message };
  if (!row) return { ok: false, reason: "not_found" };

  return table === "owners"
    ? { ok: true, value: toOwner(row as unknown as OwnerReturned) }
    : { ok: true, value: toPet(row as unknown as PetReturned) };
}

/**
 * Create a staff account.
 *
 * ## Which client does what, and why it is split
 *
 * The credential goes through the ADMIN client, because `auth.users` belongs
 * to Supabase Auth and no application role may write it — the policy matrix
 * proves an administrator is refused there, so there is no version of this
 * that RLS could carry.
 *
 * The profile row goes through the CALLER'S OWN client, and that is the part
 * worth being careful about. `profiles_admin_insert` is gated on
 * `has_capability('manage_users')`, so inserting as the caller means the
 * database decides whether this person may create staff — not this function,
 * and not the check in the action above it. Using the admin client for both
 * would have been one line shorter and would have made that policy decorative:
 * anybody who reached this code would create accounts, capability or not.
 *
 * ## What happens when the second write fails
 *
 * There is no transaction spanning the two systems, so the failure that
 * matters is an `auth.users` row created and a profile that never lands. That
 * leaves an account that can authenticate and is nobody — `getSupabaseViewer`
 * returns null for a token with no profile — which is a confusing state to be
 * in and an unpleasant one to clean up by hand.
 *
 * So the auth user is deleted again. It is a compensating action rather than a
 * rollback, and it is best-effort by nature: if the delete also fails there is
 * nothing further this code can do, and it says so plainly rather than
 * reporting a success it did not achieve.
 */
export async function createStaffAccount(
  input: StaffAccountInput,
): Promise<WriteOutcome<StaffAccountCreated>> {
  const admin = createAdminClient();
  const temporaryPassword = generateTemporaryPassword();

  const { data: created, error: authError } = await admin.auth.admin.createUser({
    email: input.email,
    password: temporaryPassword,
    /*
      Confirmed on creation. The office issues these accounts in person and
      there is no mail server in this deployment; leaving them unconfirmed
      would produce an account that cannot sign in and no way to fix it from
      inside the application.
    */
    email_confirm: true,
    user_metadata: { display_name: input.displayName },
  });

  if (authError || !created.user) {
    /*
      One refusal is named, because it is the one an administrator can act on:
      the email already has an account. Everything else is a plain sentence on
      the screen, with the auth service's own words kept in the server log
      rather than shown — see lib/auth/refusals.ts.
    */
    logServerError("createStaffAccount", authError);
    return { ok: false, reason: "refused", message: accountCreationRefusal(authError) };
  }

  const supabase = await createClient();

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .insert({ id: created.user.id, display_name: input.displayName, role: input.role })
    .select("id, display_name, role, active, created_at")
    .maybeSingle();

  if (profileError || !profile) {
    const { error: cleanupError } = await admin.auth.admin.deleteUser(created.user.id);

    return {
      ok: false,
      reason: "refused",
      message: cleanupError
        ? "That account was partly created and could not be cleaned up. " +
          `Ask a developer to remove the auth user ${created.user.id}.`
        : (profileError?.message ?? "That account could not be created."),
    };
  }

  return {
    ok: true,
    value: {
      profile: {
        id: profile.id,
        displayName: profile.display_name,
        role: profile.role,
        active: profile.active,
        createdAt: profile.created_at,
      },
      temporaryPassword,
    },
  };
}

/**
 * Replace somebody's password with a fresh one-time password.
 *
 * The profile is read through the CALLER'S client first, so
 * `profiles_staff_read` decides whether this person is visible at all before
 * the admin client is touched — a reset for a profile id the caller could not
 * otherwise see is refused as `not_found`, which is the same answer RLS gives
 * for a row that does not exist. The capability itself is enforced by the
 * action above and, for anything the caller could then change, by
 * `profiles_admin_update`.
 *
 * Supabase Auth revokes the account's existing sessions when its password
 * changes, so a reset also signs the person out everywhere — which is the
 * behaviour wanted when the reason for the reset is that somebody else may
 * have had the old one.
 */
export async function resetStaffPassword(profileId: string): Promise<WriteOutcome<PasswordReset>> {
  const supabase = await createClient();

  /*
    The database decides whether the caller may do this, before the service
    role is used. The app's own adminGuard already asked; this makes the
    database's answer the one that counts, as it is for every other write.
  */
  const { data: mayManage, error: capabilityError } = await supabase.rpc("has_capability", {
    target: "manage_users",
  });
  if (capabilityError || mayManage !== true) {
    if (capabilityError) logServerError("resetStaffPassword", capabilityError);
    return { ok: false, reason: "refused", message: PASSWORD_RESET_REFUSAL };
  }

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("id")
    .eq("id", profileId)
    .maybeSingle();

  if (error) {
    logServerError("resetStaffPassword", error);
    return { ok: false, reason: "refused", message: PASSWORD_RESET_REFUSAL };
  }
  if (!profile) return { ok: false, reason: "not_found" };

  const temporaryPassword = generateTemporaryPassword();
  const admin = createAdminClient();

  const { error: updateError } = await admin.auth.admin.updateUserById(profileId, {
    password: temporaryPassword,
  });

  if (updateError) {
    logServerError("resetStaffPassword", updateError);
    return { ok: false, reason: "refused", message: PASSWORD_RESET_REFUSAL };
  }

  /*
    A reset is for when somebody else may have had the old password, so
    whoever is signed in with it has to be cut off too. The new password is
    returned even if this fails — the administrator still needs it — but the
    screen is told, so it does not claim a sign-out that did not happen.
  */
  const { data: ended, error: endError } = await supabase.rpc("end_user_sessions", {
    p_profile: profileId,
  });
  if (endError) logServerError("resetStaffPassword", endError);

  return {
    ok: true,
    value: {
      password: temporaryPassword,
      signedOutEverywhere: !endError && typeof ended === "number" && ended >= 0,
    },
  };
}

/** The columns both profile writes read back, named once. */
interface ProfileRow {
  id: string;
  display_name: string;
  role: UserRole;
  active: boolean;
  created_at: string;
}

function toProfile(row: ProfileRow): Profile {
  return {
    id: row.id,
    displayName: row.display_name,
    role: row.role,
    active: row.active,
    createdAt: row.created_at,
  };
}

/**
 * The two snapshots an audit entry carries, from the caller's `changes`.
 *
 * The same conversion `record.supabase.ts` makes, and it lives in both places
 * rather than being imported because that module is the AUDIT dispatcher and
 * importing it here would make every write depend on it. What must not differ
 * is the SHAPE, and `audit-snapshot-parity.test.ts` compares the two.
 */
function snapshots(changes: AuditChange[] | undefined): {
  before: Record<string, string | null> | null;
  after: Record<string, string | null> | null;
} {
  if (!changes || changes.length === 0) return { before: null, after: null };

  const before: Record<string, string | null> = {};
  const after: Record<string, string | null> = {};
  for (const change of changes) {
    before[change.field] = change.before;
    after[change.field] = change.after;
  }
  return { before, after };
}

export async function setProfileRole(
  profileId: string,
  role: UserRole,
  audit: AuditSpec,
): Promise<WriteOutcome<Profile>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  /*
    One transaction, so a change and the record of it cannot come apart.
    Checklist item 22 -- see the migration for why a trigger cannot do this and
    why the snapshots are passed in rather than rebuilt in SQL.
  */
  const { data, error } = await supabase.rpc("set_profile_role_audited", {
    p_profile: profileId,
    p_role: role,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };

  const row = (data as ProfileRow[] | null)?.[0];
  if (!row) return { ok: false, reason: "not_found" };

  return { ok: true, value: toProfile(row) };
}

export async function setProfileActive(
  profileId: string,
  active: boolean,
  audit: AuditSpec,
): Promise<WriteOutcome<Profile>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  /*
    `deactivated_at` moves with `active` inside the function, because
    `profiles_deactivation_coherent` refuses any other combination -- an
    inactive account with no record of when, or an active one still carrying a
    deactivation date.
  */
  const { data, error } = await supabase.rpc("set_profile_active_audited", {
    p_profile: profileId,
    p_active: active,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };

  const row = (data as ProfileRow[] | null)?.[0];
  if (!row) return { ok: false, reason: "not_found" };

  return { ok: true, value: toProfile(row) };
}

/**
 * One exception per person per capability, enforced by the database.
 *
 * `onConflict` targets the UNIQUE constraint from migration 001 so a second
 * grant REPLACES the first rather than failing or stacking. Two rows for the
 * same pair would make "why can this person not do X" unanswerable, which is
 * the question the grant record exists to answer.
 */
export async function upsertCapabilityGrant(
  grant: {
    profileId: string;
    capability: Capability;
    granted: boolean;
    reason: string;
    expiresAt: string | null;
  },
  audit: AuditSpec,
): Promise<WriteOutcome<null>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { error } = await supabase.rpc("upsert_capability_grant_audited", {
    p_profile: grant.profileId,
    p_capability: grant.capability,
    p_granted: grant.granted,
    /*
      The INSTANT the grant lapses, not the date the administrator typed.

      `expires_at` is a `timestamptz`, and PostgreSQL reads a bare
      `'2026-09-10'` as midnight at the START of the 10th — so `has_capability`
      refused all through the day the exception was meant to cover. Converting
      here is what makes the column mean what its type says, and lets every
      reader compare instants instead of reconstructing the missing half of a
      date and disagreeing about it.
    */
    p_expires_at: grantExpiryInstant(grant.expiresAt),
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };
  return { ok: true, value: null };
}

export async function removeCapabilityGrant(
  profileId: string,
  capability: Capability,
  audit: RemovalAuditSpec,
): Promise<WriteOutcome<{ granted: boolean }>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  /*
    BOTH action names go in, and the function picks. The right one depends on
    what was removed — taking away a grant is a revocation, taking away a
    withholding is a restoration — and that is only known while deleting the
    row. Reading it first would leave a gap in which the flag can change, and
    the entry would then name the wrong direction.
  */
  const { data, error } = await supabase.rpc("remove_capability_grant_audited", {
    p_profile: profileId,
    p_capability: capability,
    p_action_if_granted: audit.actionIfGranted,
    p_action_if_withheld: audit.actionIfWithheld,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };
  // NULL means there was nothing to remove, which is not the same answer as
  // success and must not be reported as one.
  if (data === null) return { ok: false, reason: "not_found" };

  return { ok: true, value: { granted: data as boolean } };
}

/**
 * Cut a device off.
 *
 * One RPC, because the revocation and its audit entry belong in one
 * transaction — `revoke_device` writes both, for the same reason `record_audit`
 * exists at all: a revocation that succeeds with nothing in the trail saying it
 * happened is exactly the event an auditor came to look for.
 *
 * `false` means there was nothing to revoke: no such device, one belonging to
 * somebody this caller cannot see, or one already revoked. The three are
 * deliberately one answer — whether a device id exists is not something a
 * caller who cannot see it is entitled to learn.
 */
export async function revokeDevice(
  deviceId: string,
  reason: string | null,
): Promise<WriteOutcome<null>> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("revoke_device", {
    p_device: deviceId,
    p_reason: reason,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (data !== true) return { ok: false, reason: "not_found" };
  return { ok: true, value: null };
}

/**
 * Resolve a scanned tag token and record the scan.
 *
 * One RPC, and it has to be. `scan_events` has no INSERT policy: the
 * application talks to PostgREST as the signed-in user, so a policy permissive
 * enough for this route would be permissive enough for a phone to post itself
 * a `known` scan naming any pet in the register — and `can_view_exact_location`
 * reads exactly those rows to decide whether field personnel may see a
 * household's address. One forged row would be any door in the city.
 *
 * `resolve_scan_token` therefore decides the outcome from the token it is
 * given and records the row itself. A caller presents a token; it cannot
 * assert what that token resolved to.
 *
 * The TOKEN goes over the wire, not its digest. Every staff member can read
 * the stored digests, so a function that accepted one would accept a value
 * copied out of the table in place of a scan (migration 049).
 *
 * `actorId` is not passed: the function uses `auth.uid()`, which is the only
 * value it will attribute a row to.
 */
export async function resolveTagToken(
  token: string,
  _actorId: string | null,
): Promise<{ result: ScanResult; petId: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("resolve_scan_token", { p_token: token });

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
  audit: AuditSpec,
): Promise<WriteOutcome<{ updatedAt: string }>> {
  const supabase = await createClient();
  const { before, after } = snapshots(audit.changes);

  const { data: updated, error } = await supabase.rpc("set_pet_photo_path_audited", {
    p_pet_id: petId,
    p_photo_path: photoPath,
    p_action: audit.action,
    p_reason: audit.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) return { ok: false, reason: "refused", message: error.message };
  if (!updated) return { ok: false, reason: "not_found" };

  const { data, error: readError } = await supabase
    .from("pets")
    .select("updated_at")
    .eq("id", petId)
    .maybeSingle();
  if (readError) return { ok: false, reason: "refused", message: readError.message };
  if (!data) return { ok: false, reason: "not_found" };

  return { ok: true, value: { updatedAt: data.updated_at } };
}

/**
 * Change the signed-in person's own password.
 *
 * No admin client anywhere near this. `auth.updateUser` acts as whoever the
 * request's token says they are, so this can only ever change the caller's own
 * credential — there is no profile id to get wrong and no capability to check,
 * because the operation is incapable of touching anybody else.
 *
 * Supabase Auth keeps the CURRENT session alive when a user changes their own
 * password, and revokes the others. That is the behaviour wanted: the person
 * doing it stays signed in where they are, and a second device holding the old
 * password's session is cut off.
 */
export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string,
): Promise<WriteOutcome<null>> {
  const supabase = await createClient();

  /*
    The session alone does not prove who is holding it, so the current
    password is checked first (lib/auth/current-password.ts). The address
    comes from the auth service for this session, never from the request.
  */
  const { data: who } = await supabase.auth.getUser();
  const email = who.user?.email;
  if (!email) {
    return { ok: false, reason: "refused", message: "Your session is not active. Sign in again." };
  }

  const check = await checkCurrentPassword(email, currentPassword);
  if (check !== "correct") {
    return {
      ok: false,
      reason: "refused",
      message:
        check === "wrong"
          ? "Your current password is not correct."
          : check === "limited"
            ? "Too many attempts. Wait a few minutes and try again."
            : "That password could not be set.",
    };
  }

  /*
    The phone's bearer token if this request carries one, else the website
    session's own token. Either way the auth service, not this code, decides
    whose password it is.
  */
  const accessToken =
    (await bearerToken()) ?? (await supabase.auth.getSession()).data.session?.access_token;
  if (!accessToken) {
    return { ok: false, reason: "refused", message: "Your session is not active. Sign in again." };
  }

  const set = await setOwnPassword(accessToken, newPassword);

  if (!set.ok) {
    const error = { code: set.code, message: set.message };
    /*
      Supabase refuses a password identical to the current one. Worth naming,
      because "nothing happened" after typing a password twice reads as the
      form being broken rather than as the change being a no-op.

      Keyed on the ERROR CODE, not the sentence. Both were checked against the
      running auth service rather than guessed, because this file previously
      matched on prose alone:

        PUT /auth/v1/user  {"password": <the current one>}
          -> 422 {"error_code":"same_password",
                  "msg":"New password should be different from the old password."}

      The message is a string the auth service is free to reword in any
      release; `same_password` is the part it commits to. The message test is
      kept behind it only as a fallback for a client that does not surface a
      code, and would otherwise be the kind of guard that quietly stops
      matching one upgrade later with nothing to notice.
    */
    logServerError("changeOwnPassword", error);
    return { ok: false, reason: "refused", message: passwordChangeRefusal(error) };
  }

  return { ok: true, value: null };
}

/**
 * Through `record_performance_attempts` (migrations 046, 047), not an insert:
 * an INSERT returning its rows is checked against the SELECT policy, which
 * only exporters pass. The function stamps the caller's ROLE (from their
 * profile — the argument here is the fixtures' stand-in), skips an attempt
 * already stored, keeps thirty days, and returns how many were new.
 */
export async function recordPerformanceAttempts(
  attempts: readonly PerformanceAttemptRecord[],
  _recorderRole: string,
): Promise<number> {
  const supabase = await createClient();
  const rows = attempts.map((a) => ({
    attempt_id: a.attemptId,
    test_id: a.testId,
    platform: a.platform,
    operation: a.operation,
    status: a.status,
    error_code: a.errorCode,
    occurred_at: a.occurredAt,
    response_start: a.response.start,
    response_end: a.response.end,
    response_ms: a.response.ms,
    lookup_start: a.lookup.start,
    lookup_end: a.lookup.end,
    lookup_ms: a.lookup.ms,
    record_start: a.record.start,
    record_end: a.record.end,
    record_ms: a.record.ms,
    app_version: a.appVersion,
    interrupted: a.interrupted,
    nfc_wait_ms: a.nfcWaitMs ?? null,
    batch_size: a.batchSize ?? null,
    lookup_server_ms: a.lookup.serverMs ?? null,
    lookup_db_ms: a.lookup.dbMs ?? null,
    record_server_ms: a.record.serverMs ?? null,
    record_db_ms: a.record.dbMs ?? null,
    write_start: a.write?.start ?? null,
    write_end: a.write?.end ?? null,
    write_ms: a.write?.ms ?? null,
    write_server_ms: a.write?.serverMs ?? null,
    write_db_ms: a.write?.dbMs ?? null,
  }));
  const { data, error } = await supabase.rpc("record_performance_attempts", {
    p_attempts: rows,
  });
  if (error) throw new Error(`recordPerformanceAttempts: ${error.message}`);
  return Number(data ?? 0);
}
