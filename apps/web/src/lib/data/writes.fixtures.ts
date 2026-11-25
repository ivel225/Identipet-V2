import "server-only";

import { appendFixtureScan } from "@/lib/scan/fixture-events";
import { isFixtureSyncIdTaken } from "@/lib/sync/apply.fixtures";
import type { AuditActor } from "@/lib/audit/record";
import { BARANGAYS } from "./fixtures";
import { newId, store, updateWithVersion, type FixtureTag } from "./store";
import { record } from "@/lib/audit/record";
import { hashTagToken } from "@/lib/tags/token";
import type { AuditSpec, PasswordReset, RemovalAuditSpec } from "./writes";
import { PERFORMANCE_RETENTION_DAYS, type PerformanceAttemptRecord } from "@identipet/domain";
import {
  generateTemporaryPassword,
  grantExpiryInstant,
  resolveScanOutcome,
} from "@identipet/domain";
import type {
  Capability,
  CapabilityGrant,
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
  PhotoLinkOutcome,
  RecordedScan,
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
 * Write-side data access, against the in-memory store.
 *
 * The behaviour the E2E suite asserts, moved out of the Server Actions
 * unchanged so the two backends present one interface. Anything that looked
 * like an inline store mutation in an action now happens here.
 *
 * Two things this reproduces on purpose, because the database does them and a
 * backend that did not would let the suite pass on behaviour the pilot will
 * not have:
 *
 *   * `fullName` is composed rather than supplied. In PostgreSQL it is a
 *     generated column, so the join rule has to live in exactly one place per
 *     backend or a middle initial ends up spaced differently in each.
 *   * `version` increments on every accepted update, and a stale base version
 *     is rejected rather than merged.
 */

/**
 * The two derived fields.
 *
 * `barangayName` is denormalised here and joined in the Supabase backend. That
 * asymmetry is the fixture store's, not the schema's: it has no barangays
 * table to join against.
 */
function derive(input: OwnerWriteInput) {
  const fullName = [input.firstName, input.middleName, input.lastName]
    .filter((part): part is string => Boolean(part))
    .join(" ");
  const barangay = BARANGAYS.find((b) => b.id === input.barangayId) ?? null;
  return { fullName, barangayName: barangay?.name ?? null };
}

export async function createOwner(
  input: OwnerWriteInput,
  status: RegistrationStatus,
  audit: AuditSpec,
): Promise<WriteOutcome<Owner>> {
  const { fullName, barangayName } = derive(input);
  const now = new Date().toISOString();

  const owner: Owner = {
    id: newId(),
    firstName: input.firstName,
    middleName: input.middleName,
    lastName: input.lastName,
    fullName,
    contactNumber: input.contactNumber,
    email: input.email,
    addressLine: input.addressLine,
    barangayId: input.barangayId,
    barangayName,
    hasHouseholdLocation: false,
    locationSource: null,
    locationVerifiedAt: null,
    registrationStatus: status,
    createdAt: now,
    updatedAt: now,
    version: 1,
    archivedAt: null,
    archiveReason: null,
  };

  store().owners.push(owner);
  try {
    await audited("owners", owner.id, audit);
  } catch (error) {
    const index = store().owners.findIndex((candidate) => candidate.id === owner.id);
    if (index >= 0) store().owners.splice(index, 1);
    throw error;
  }
  return { ok: true, value: owner };
}

export async function updateOwner(
  id: string,
  baseVersion: number,
  input: OwnerWriteInput,
  audit: AuditSpec,
): Promise<WriteOutcome<Owner>> {
  const { fullName, barangayName } = derive(input);
  const owners = store().owners;
  const original = owners.find((owner) => owner.id === id);

  const result = updateWithVersion(owners, id, baseVersion, (current) => ({
    ...current,
    firstName: input.firstName,
    middleName: input.middleName,
    lastName: input.lastName,
    fullName,
    contactNumber: input.contactNumber,
    email: input.email,
    addressLine: input.addressLine,
    barangayId: input.barangayId,
    barangayName,
    updatedAt: new Date().toISOString(),
  }));

  if (!result.ok) {
    return result.reason === "not_found"
      ? { ok: false, reason: "not_found" }
      : { ok: false, reason: "conflict", currentVersion: result.currentVersion };
  }

  try {
    await audited("owners", id, audit);
  } catch (error) {
    const index = owners.findIndex((owner) => owner.id === id);
    if (index >= 0 && original) owners[index] = original;
    throw error;
  }

  return { ok: true, value: result.value };
}

export async function createPet(
  input: PetWriteInput,
  status: RegistrationStatus,
  audit: AuditSpec,
): Promise<WriteOutcome<Pet>> {
  const now = new Date().toISOString();

  const pet: Pet = {
    id: newId(),
    ownerId: input.ownerId,
    name: input.name,
    species: input.species,
    breed: input.breed,
    sex: input.sex,
    color: input.color,
    birthDate: input.birthDate,
    distinguishingMarks: input.distinguishingMarks,
    photoPath: null,
    registrationStatus: status,
    createdAt: now,
    updatedAt: now,
    version: 1,
    archivedAt: null,
    archiveReason: null,
  };

  store().pets.push(pet);
  try {
    await audited("pets", pet.id, audit);
  } catch (error) {
    const index = store().pets.findIndex((candidate) => candidate.id === pet.id);
    if (index >= 0) store().pets.splice(index, 1);
    throw error;
  }
  return { ok: true, value: pet };
}

export async function updatePet(
  id: string,
  baseVersion: number,
  input: PetWriteInput,
  audit: AuditSpec,
): Promise<WriteOutcome<Pet>> {
  const pets = store().pets;
  const original = pets.find((pet) => pet.id === id);
  const result = updateWithVersion(pets, id, baseVersion, (current) => ({
    ...current,
    // Reassignable. A pet recorded against the wrong household is a correction
    // the office has to be able to make, and omitting this here would have
    // dropped it silently on one backend only.
    ownerId: input.ownerId,
    name: input.name,
    species: input.species,
    breed: input.breed,
    sex: input.sex,
    color: input.color,
    birthDate: input.birthDate,
    distinguishingMarks: input.distinguishingMarks,
    updatedAt: new Date().toISOString(),
  }));

  if (!result.ok) {
    return result.reason === "not_found"
      ? { ok: false, reason: "not_found" }
      : { ok: false, reason: "conflict", currentVersion: result.currentVersion };
  }

  try {
    await audited("pets", id, audit);
  } catch (error) {
    const index = pets.findIndex((pet) => pet.id === id);
    if (index >= 0 && original) pets[index] = original;
    throw error;
  }

  return { ok: true, value: result.value };
}

export async function createVaccination(
  input: VaccinationWriteInput,
  audit: AuditSpec,
): Promise<WriteOutcome<VaccinationRecord>> {
  const record: VaccinationRecord = {
    id: newId(),
    petId: input.petId,
    vaccineName: input.vaccineName,
    dateAdministered: input.dateAdministered,
    nextDueDate: input.nextDueDate,
    dose: input.dose,
    manufacturer: input.manufacturer,
    batchLot: input.batchLot,
    administeredBy: input.administeredBy,
    facility: input.facility,
    notes: input.notes,
    correctedFromId: null,
    correctionReason: null,
    archivedAt: null,
    archiveReason: null,
  };

  store().vaccinations.push(record);
  try {
    await audited("vaccination_records", record.id, audit);
  } catch (error) {
    const index = store().vaccinations.findIndex((candidate) => candidate.id === record.id);
    if (index >= 0) store().vaccinations.splice(index, 1);
    throw error;
  }
  return { ok: true, value: record };
}

/**
 * Archive the original and insert its replacement.
 *
 * Both writes or neither. Here that is trivially true because the store is an
 * array in one process; the Supabase backend needs a function to promise the
 * same thing, and the shape of this API exists so the caller cannot tell the
 * difference.
 */
export async function correctVaccination(
  originalId: string,
  reason: string,
  input: VaccinationWriteInput,
  audit: AuditSpec,
): Promise<WriteOutcome<VaccinationRecord>> {
  const records = store().vaccinations;
  const original = records.find((v) => v.id === originalId);

  if (!original) return { ok: false, reason: "not_found" };
  if (original.archivedAt) {
    // Correcting a superseded record would fork the history into two competing
    // chains. The caller points the user at the current one instead.
    return { ok: false, reason: "refused", message: "already corrected" };
  }

  const originalSnapshot = { ...original };
  const now = new Date().toISOString();
  original.archivedAt = now;
  original.archiveReason = reason;

  const replacement: VaccinationRecord = {
    id: newId(),
    petId: original.petId,
    vaccineName: input.vaccineName,
    dateAdministered: input.dateAdministered,
    nextDueDate: input.nextDueDate,
    dose: input.dose,
    manufacturer: input.manufacturer,
    batchLot: input.batchLot,
    administeredBy: input.administeredBy,
    facility: input.facility,
    notes: input.notes,
    correctedFromId: original.id,
    correctionReason: reason,
    archivedAt: null,
    archiveReason: null,
  };

  records.push(replacement);
  try {
    await audited("vaccination_records", original.id, audit);
  } catch (error) {
    const index = records.findIndex((record) => record.id === replacement.id);
    if (index >= 0) records.splice(index, 1);
    Object.assign(original, originalSnapshot);
    throw error;
  }
  return { ok: true, value: replacement };
}

/**
 * The next tag ID, handed out the way `next_nfc_tag_label()` does it: the
 * lowest `CDO-NNNNNN` number no tag carries, so numbers run without gaps.
 */
function nextTagLabel(): string {
  const taken = new Set(store().tags.map((tag) => tag.label));
  let number = 1;
  while (taken.has(`CDO-${String(number).padStart(6, "0")}`)) number += 1;
  return `CDO-${String(number).padStart(6, "0")}`;
}

export async function issueTag(
  input: TagIssueInput,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  const tag: FixtureTag = {
    id: newId(),
    petId: input.petId,
    tokenHash: input.tokenHash,
    // Not `active` until it has been written AND read back. An unverified tag
    // is a token that may or may not exist on any physical hardware.
    status: "issued",
    issuedAt: new Date().toISOString(),
    issuedBy: audit.actor?.id,
    verifiedAt: null,
    revokedAt: null,
    revokedReason: null,
    replacedTagId: null,
    // Generated, never passed — see `nextTagLabel`.
    label: nextTagLabel(),
  };

  store().tags.push(tag);
  try {
    await audited("nfc_tags", tag.id, audit);
  } catch (error) {
    const index = store().tags.findIndex((candidate) => candidate.id === tag.id);
    if (index >= 0) store().tags.splice(index, 1);
    throw error;
  }
  return { ok: true, value: tag };
}

/**
 * A stock tag numbered offline. Mirrors `register_offline_nfc_tag_audited`:
 * a retry returns the same tag, the same operation with another chip is
 * refused, and a proposed ID that is taken or unusable gets the next free one.
 */
export async function registerOfflineTag(
  input: OfflineTagInput,
  audit: AuditSpec,
): Promise<WriteOutcome<OfflineTagRegistered>> {
  const proposed = input.proposedLabel.trim().toUpperCase();

  const priorId = store().offlineTagOperations.get(input.clientOperationId);
  if (priorId) {
    const prior = store().tags.find((tag) => tag.id === priorId);
    if (!prior || prior.tokenHash !== input.tokenHash) {
      return {
        ok: false,
        reason: "refused",
        message: "That offline numbering was already registered with a different chip.",
      };
    }
    // A read-back sent after an unconfirmed registration upgrades it.
    if (input.confirmed && prior.status === "issued") {
      prior.status = "active";
      prior.verifiedAt = new Date().toISOString();
    }
    const label = prior.label ?? "";
    return {
      ok: true,
      value: {
        tagId: prior.id,
        label,
        renumbered: label !== proposed,
        replayed: true,
        status: prior.status === "active" ? "active" : "issued",
      },
    };
  }

  if (store().tags.some((tag) => tag.tokenHash === input.tokenHash)) {
    return { ok: false, reason: "refused", message: "That chip code is already registered." };
  }

  const usable =
    /^[A-Z0-9][A-Z0-9-]*$/.test(proposed) &&
    proposed.length <= 24 &&
    !store().tags.some((tag) => tag.label === proposed);
  const label = usable ? proposed : nextTagLabel();
  const now = new Date().toISOString();

  const tag: NfcTag = {
    id: newId(),
    petId: null,
    tokenHash: input.tokenHash,
    status: input.confirmed ? "active" : "issued",
    issuedAt: now,
    verifiedAt: input.confirmed ? now : null,
    revokedAt: null,
    revokedReason: null,
    replacedTagId: null,
    label,
  };
  store().tags.push(tag);
  store().offlineTagOperations.set(input.clientOperationId, tag.id);
  await audited("nfc_tags", tag.id, {
    ...audit,
    changes: [
      ...(audit.changes ?? []),
      { field: "label", before: null, after: label },
      { field: "proposed_label", before: null, after: proposed || null },
      { field: "renumbered", before: null, after: label !== proposed ? "yes" : "no" },
    ],
  });

  return {
    ok: true,
    value: {
      tagId: tag.id,
      label,
      renumbered: label !== proposed,
      replayed: false,
      status: tag.status === "active" ? "active" : "issued",
    },
  };
}

export async function markTagVerified(
  tagId: string,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  const tag = store().tags.find((t) => t.id === tagId);
  if (!tag) return { ok: false, reason: "not_found" };

  const original = { ...tag };
  tag.status = "active";
  tag.verifiedAt = new Date().toISOString();
  try {
    await audited("nfc_tags", tag.id, audit);
  } catch (error) {
    Object.assign(tag, original);
    throw error;
  }
  return { ok: true, value: tag };
}

/**
 * Link a verified stock tag, by its ID, to a live animal. Mirrors
 * `assign_nfc_tag_audited`, answer for answer.
 */
export async function assignTagToPet(
  label: string,
  petId: string,
  audit: AuditSpec,
): Promise<TagAssignResult> {
  const tags = store().tags;
  const tag = tags.find((candidate) => candidate.label === label);

  if (!tag) return "not_found";
  if (tag.petId !== null) return "already_linked";
  if (tag.status === "issued") return "not_verified";
  if (tag.status !== "active") return "inactive";
  if (!store().pets.some((pet) => pet.id === petId && !pet.archivedAt)) return "pet_not_found";
  if (
    tags.some(
      (candidate) =>
        candidate.petId === petId &&
        (candidate.status === "issued" || candidate.status === "active"),
    )
  ) {
    return "pet_has_tag";
  }

  tag.petId = petId;
  try {
    await audited("nfc_tags", tag.id, audit);
  } catch (error) {
    tag.petId = null;
    throw error;
  }
  return "linked";
}

/**
 * Change the printed ID of a tag still in service. Mirrors
 * `rename_nfc_tag_label_audited`, including refusing an ID any other tag has.
 */
export async function renameTagLabel(
  tagId: string,
  label: string,
  audit: AuditSpec,
): Promise<TagRenameResult> {
  const tags = store().tags;
  const tag = tags.find((candidate) => candidate.id === tagId);

  if (!tag) return "not_found";
  if (tag.status !== "issued" && tag.status !== "active") return "inactive";
  if (tag.label === label) return "unchanged";
  if (tags.some((candidate) => candidate.id !== tagId && candidate.label === label)) return "taken";

  const previous = tag.label;
  tag.label = label;
  try {
    await audited("nfc_tags", tag.id, audit);
  } catch (error) {
    tag.label = previous;
    throw error;
  }
  return "renamed";
}

/**
 * Put a tag removed from storage back into it. Mirrors
 * `restore_stock_tag_audited`: only a tag that was never on a pet, back to
 * `active` if it had been read back and `issued` if not.
 */
export async function restoreRemovedTag(
  tagId: string,
  audit: AuditSpec,
): Promise<TagRestoreResult> {
  const tag = store().tags.find((candidate) => candidate.id === tagId);

  if (!tag) return "not_found";
  if (tag.petId !== null) return "linked";
  if (tag.status !== "revoked") return "not_removed";
  if (tag.numberReleasedAt) return "released";

  const original = { ...tag };
  tag.status = tag.verifiedAt ? "active" : "issued";
  tag.revokedAt = null;
  tag.revokedReason = null;
  try {
    await audited("nfc_tags", tag.id, audit);
  } catch (error) {
    Object.assign(tag, original);
    throw error;
  }
  return "restored";
}

export async function releaseUnwrittenTagNumber(tagId: string, actor: AuditActor | null) {
  const tag = store().tags.find((candidate) => candidate.id === tagId);
  if (
    !actor ||
    !tag ||
    tag.issuedBy !== actor.id ||
    tag.status !== "issued" ||
    tag.petId !== null ||
    tag.verifiedAt !== null ||
    tag.replacedTagId !== null ||
    tag.label === null
  ) {
    return false;
  }

  const original = { ...tag };
  const now = new Date().toISOString();
  const reason = "Released unused tag reservation before writing.";
  tag.label = null;
  tag.status = "revoked";
  tag.numberReleasedAt = now;
  tag.revokedAt = now;
  tag.revokedReason = reason;
  try {
    await audited("nfc_tags", tag.id, {
      actor,
      action: "tag.label_changed",
      reason,
      changes: [
        { field: "label", before: original.label, after: null },
        { field: "status", before: "issued", after: "revoked" },
      ],
    });
  } catch (error) {
    delete tag.numberReleasedAt;
    Object.assign(tag, original);
    throw error;
  }
  return true;
}

/**
 * Retire a pet's tag and link a verified storage tag in its place. Mirrors
 * `replace_nfc_tag_with_stock_audited`, answer for answer, and — like it — both
 * changes or neither.
 */
export async function replaceTagWithStock(
  oldTagId: string,
  label: string,
  reason: string,
  audit: AuditSpec,
): Promise<TagReplaceFromStockResult> {
  const tags = store().tags;
  const old = tags.find((tag) => tag.id === oldTagId);

  if (!old) return "not_found";
  if (old.petId === null || (old.status !== "issued" && old.status !== "active")) {
    return "old_inactive";
  }

  const stock = tags.find((tag) => tag.label === label);
  if (!stock) return "stock_not_found";
  if (stock.id === old.id) return "same_tag";
  if (stock.petId !== null) return "already_linked";
  if (stock.status === "issued") return "not_verified";
  if (stock.status !== "active") return "stock_inactive";

  const oldSnapshot = { ...old };
  const stockSnapshot = { ...stock };

  // Retire first, so the one-live-tag rule is never momentarily violated.
  old.status = "replaced";
  old.revokedAt = new Date().toISOString();
  old.revokedReason = reason;
  stock.petId = old.petId;
  stock.replacedTagId = old.id;

  try {
    await audited("nfc_tags", old.id, audit);
  } catch (error) {
    Object.assign(old, oldSnapshot);
    Object.assign(stock, stockSnapshot);
    throw error;
  }
  return "replaced";
}

/** Retire the old tag and issue its replacement. Both, or neither. */
export async function replaceTag(
  oldTagId: string,
  newTokenHash: string,
  reason: string,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  const tags = store().tags;
  const old = tags.find((t) => t.id === oldTagId);

  if (!old) return { ok: false, reason: "not_found" };
  if (old.status === "replaced" || old.status === "revoked") {
    return { ok: false, reason: "refused", message: "already inactive" };
  }

  const now = new Date().toISOString();
  const original = { ...old };

  // Retire first, so the one-live-tag rule is never momentarily violated.
  old.status = "replaced";
  old.revokedAt = now;
  old.revokedReason = reason;

  const replacement: NfcTag = {
    id: newId(),
    petId: old.petId,
    tokenHash: newTokenHash,
    status: "issued",
    issuedAt: now,
    verifiedAt: null,
    revokedAt: null,
    revokedReason: null,
    // Preserves the chain, so the history reads as a sequence rather than a
    // pile of unrelated tags.
    replacedTagId: old.id,
    // A replacement is a different collar, so it gets its own ID.
    label: nextTagLabel(),
  };

  tags.push(replacement);
  try {
    await audited("nfc_tags", old.id, audit);
  } catch (error) {
    const index = tags.findIndex((tag) => tag.id === replacement.id);
    if (index >= 0) tags.splice(index, 1);
    Object.assign(old, original);
    throw error;
  }
  return { ok: true, value: replacement };
}

export async function deactivateTag(
  tagId: string,
  reason: string | null,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  const tag = store().tags.find((t) => t.id === tagId);
  if (!tag) return { ok: false, reason: "not_found" };
  if (tag.status === "replaced" || tag.status === "revoked") {
    return { ok: false, reason: "refused", message: "already inactive" };
  }

  const original = { ...tag };
  tag.status = "revoked";
  tag.revokedAt = new Date().toISOString();
  tag.revokedReason = reason;
  try {
    await audited("nfc_tags", tag.id, audit);
  } catch (error) {
    Object.assign(tag, original);
    throw error;
  }
  return { ok: true, value: tag };
}

/**
 * Soft archive and restore.
 *
 * The status is set in a single conditional write rather than read-then-write.
 * "Already archived" and "not archived" are the outcomes the caller reports,
 * and deciding them from a prior read leaves a gap in which somebody else
 * archives the same record — the Supabase backend closes that gap in the WHERE
 * clause, and this one matches its shape so the two behave the same.
 */
export async function setArchiveState(
  table: "owners" | "pets",
  id: string,
  archived: boolean,
  reason: string | null,
  audit: AuditSpec,
): Promise<WriteOutcome<Owner | Pet>> {
  const rows: (Owner | Pet)[] = table === "owners" ? store().owners : store().pets;
  const row = rows.find((r) => r.id === id);

  if (!row) return { ok: false, reason: "not_found" };

  const alreadyInState = archived ? row.archivedAt !== null : row.archivedAt === null;
  if (alreadyInState) {
    return {
      ok: false,
      reason: "refused",
      message: archived ? "already archived" : "not archived",
    };
  }

  const now = new Date().toISOString();
  row.archivedAt = archived ? now : null;
  row.archiveReason = archived ? reason : null;
  row.updatedAt = now;
  row.version += 1;

  await audited(table, id, audit);
  return { ok: true, value: row };
}

/**
 * A staff account, in memory.
 *
 * There is no auth service here, so there is no credential to create — the
 * fixture store holds staff metadata and nothing else, exactly as
 * `public.profiles` does. The temporary password is generated and returned so
 * the screen has the same shape to render and the end-to-end suite exercises
 * the same flow, but nothing checks it against anything, because in this
 * backend there is nothing to sign in to.
 *
 * The duplicate-email refusal is reproduced deliberately. It is the one
 * failure an administrator will actually hit, and a backend that cheerfully
 * accepts a second Ana Reyes would let the interface be built against a
 * success that PostgreSQL will not give it.
 *
 * It keys on the EMAIL, from the store's stand-in for `auth.users`, because
 * that is what the real constraint is. An earlier version of this matched on
 * the display name — which refuses two staff who happen to share a name, and
 * accepts two who share an address, while telling the administrator in both
 * cases that the email was taken. The end-to-end test passed either way,
 * because it used the same name AND email.
 */
export async function createStaffAccount(
  input: StaffAccountInput,
): Promise<WriteOutcome<StaffAccountCreated>> {
  const email = input.email.trim().toLowerCase();
  const taken = [...store().staffEmails.values()].some((e) => e.toLowerCase() === email);

  if (taken) {
    return {
      ok: false,
      reason: "refused",
      message: "An account already exists for that email address.",
    };
  }

  const profile: Profile = {
    id: newId(),
    displayName: input.displayName,
    role: input.role,
    active: true,
    createdAt: new Date().toISOString(),
  };

  store().profiles.push(profile);
  store().staffEmails.set(profile.id, email);

  return { ok: true, value: { profile, temporaryPassword: generateTemporaryPassword() } };
}

/**
 * A reset, with nothing to reset.
 *
 * The profile must exist — that check is real and is what the screen depends
 * on — but the password it returns opens nothing, because this backend has no
 * credentials. Returning one anyway keeps the two backends the same shape,
 * which is what `backend-parity.test.ts` is for.
 */
export async function resetStaffPassword(profileId: string): Promise<WriteOutcome<PasswordReset>> {
  const profile = store().profiles.find((p) => p.id === profileId);
  if (!profile) return { ok: false, reason: "not_found" };

  // No sessions exist in this backend, so there are none left open.
  return { ok: true, value: { password: generateTemporaryPassword(), signedOutEverywhere: true } };
}

/**
 * The audit entry is written HERE, beside the change, in both backends.
 *
 * Checklist item 22. PostgreSQL does it inside one transaction; this store is
 * in memory, so "the same transaction" is simply the same function. What
 * matters for parity is that the entry is written by the same layer in both,
 * so the two trails cannot come to differ in shape or in whether they exist.
 */
async function audited(
  entityTable: string,
  entityId: string | null,
  audit: AuditSpec,
): Promise<void> {
  await record({
    actor: audit.actor,
    action: audit.action,
    entityTable,
    entityId,
    reason: audit.reason,
    changes: audit.changes,
  });
}

export async function setProfileRole(
  profileId: string,
  role: UserRole,
  audit: AuditSpec,
): Promise<WriteOutcome<Profile>> {
  const profile = store().profiles.find((p) => p.id === profileId);
  if (!profile) return { ok: false, reason: "not_found" };

  profile.role = role;
  await audited("profiles", profileId, audit);
  return { ok: true, value: profile };
}

export async function setProfileActive(
  profileId: string,
  active: boolean,
  audit: AuditSpec,
): Promise<WriteOutcome<Profile>> {
  const profile = store().profiles.find((p) => p.id === profileId);
  if (!profile) return { ok: false, reason: "not_found" };

  profile.active = active;
  await audited("profiles", profileId, audit);
  return { ok: true, value: profile };
}

/**
 * One exception per person per capability.
 *
 * A second grant REPLACES the first rather than stacking, matching the UNIQUE
 * constraint in migration 001. Two rows for the same pair would make "why can
 * this person not do X" unanswerable, which is the question the whole grant
 * record exists to answer.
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
  const grants = store().capabilityGrants;
  const index = grants.findIndex(
    (g) => g.profileId === grant.profileId && g.capability === grant.capability,
  );

  /*
    The stored row carries more than the input does — who granted it and when.
    In PostgreSQL those are defaults and a trigger; here they are filled in,
    and `grantedByName` is looked up rather than passed so the two backends
    take the same arguments.
  */
  const row: CapabilityGrant = {
    id: index === -1 ? newId() : grants[index]!.id,
    profileId: grant.profileId,
    capability: grant.capability,
    granted: grant.granted,
    reason: grant.reason,
    grantedBy: "",
    grantedByName: "",
    createdAt: new Date().toISOString(),
    // The same conversion the PostgreSQL backend makes. Storing a bare date
    // here and an instant there is how the two started answering "has this
    // lapsed" differently.
    expiresAt: grantExpiryInstant(grant.expiresAt),
  };

  if (index === -1) grants.push(row);
  else grants[index] = row;

  await audited("profile_capability_grants", grant.profileId, audit);
  return { ok: true, value: null };
}

/**
 * Cut a device off.
 *
 * Always "not found" here, and that is not a stub standing in for something
 * unfinished. Fixtures mode has no sign-in, so nothing ever registers a device
 * and there is never one to revoke — the administration screen shows its empty
 * state, and this exists so both backends satisfy the same contract rather than
 * the screen branching on which is running.
 */
export async function revokeDevice(
  deviceId: string,
  _reason: string | null,
): Promise<WriteOutcome<null>> {
  const devices = store().trustedDevices;
  const device = devices.find((d) => d.id === deviceId && d.revokedAt === null);
  if (!device) return { ok: false, reason: "not_found" };

  const index = devices.indexOf(device);
  devices[index] = { ...device, revokedAt: new Date().toISOString() };
  return { ok: true, value: null };
}

export async function removeCapabilityGrant(
  profileId: string,
  capability: Capability,
  audit: RemovalAuditSpec,
): Promise<WriteOutcome<{ granted: boolean }>> {
  const grants = store().capabilityGrants;
  const index = grants.findIndex((g) => g.profileId === profileId && g.capability === capability);
  if (index === -1) return { ok: false, reason: "not_found" };

  const [removed] = grants.splice(index, 1);

  /*
    The action is chosen from what was REMOVED -- taking away a grant is a
    revocation, taking away a withholding is a restoration -- and it is chosen
    here rather than by the caller for the same reason PostgreSQL chooses it
    inside the delete: reading the row first leaves a gap in which the flag can
    change, and the entry would then name the wrong direction.
  */
  await audited("profile_capability_grants", profileId, {
    actor: audit.actor,
    action: removed!.granted ? audit.actionIfGranted : audit.actionIfWithheld,
    reason: audit.reason,
    changes: audit.changes,
  });

  return { ok: true, value: { granted: removed!.granted } };
}

/**
 * Append a scan event. PRIVATE, and it has to stay that way.
 *
 * It takes a `petId` and a `result` and believes both, which is exactly the
 * capability `resolve.ts` describes removing: `scan_events` rows are what
 * `can_view_exact_location` reads to decide whether Field Personnel may see a
 * household's exact address, so anything able to assert a `known` row naming a
 * pet can hand itself that household.
 *
 * The two callers below are the only ones entitled to it, and for different
 * reasons. `resolveTagDigest` does not take the pet from its caller — it
 * derives it from the shared domain rule against the tag it found.
 * `recordScanRefusal` discards the pet entirely. Neither lets a caller name
 * one, which is the property that matters.
 *
 * It was exported for a while with no caller outside this module, so the
 * unrestricted version was reachable from the dispatcher. Nothing had reached
 * for it; `backend-parity.test.ts` would have caught it if anything had, since
 * the Supabase backend deliberately has no such function — the equivalent
 * there is one SECURITY DEFINER function that re-decides the outcome in SQL.
 * A backstop is not a reason to leave the trap set.
 */
const photoLinks = new Map<string, Promise<PhotoLinkOutcome>>();

export async function setPetPhotoPath(
  petId: string,
  photoPath: string | null,
  actor: AuditActor | null,
  canReplace: boolean,
): Promise<PhotoLinkOutcome> {
  const prior = photoLinks.get(petId);
  const link = (prior ?? Promise.resolve()).then(async (): Promise<PhotoLinkOutcome> => {
    const pet = store().pets.find((p) => p.id === petId && !p.archivedAt);
    if (!pet) return { status: "not_found" };
    const previousPhotoPath = pet.photoPath;
    if ((previousPhotoPath !== null || photoPath === null) && !canReplace) {
      return { status: "forbidden" };
    }

    const updatedAt = new Date().toISOString();
    try {
      await audited("pets", pet.id, {
        actor,
        action: "pet.updated",
        reason:
          photoPath === null
            ? "Identification photograph removed."
            : previousPhotoPath
              ? "Identification photograph replaced."
              : "Identification photograph added.",
        changes: [{ field: "photoPath", before: previousPhotoPath, after: photoPath }],
      });
    } catch {
      return { status: "unconfirmed" };
    }
    pet.photoPath = photoPath;
    pet.updatedAt = updatedAt;
    pet.version += 1;
    return { status: "linked", updatedAt, previousPhotoPath };
  });
  photoLinks.set(petId, link);
  try {
    return await link;
  } finally {
    if (photoLinks.get(petId) === link) photoLinks.delete(petId);
  }
}

export async function resolveTagToken(
  token: string | null,
  actorId: string | null,
  clientEventId?: string,
): Promise<RecordedScan> {
  const id = clientEventId?.toLowerCase();
  const syncIdTaken = id ? await isFixtureSyncIdTaken(id) : false;
  const existing = id
    ? store().scanEvents.find((scan) => scan.clientOperationId === id)
    : undefined;
  if (existing ? existing.actorId !== actorId : syncIdTaken) {
    return { result: "unauthorized", petId: null };
  }

  const tag = token ? store().tags.find((t) => t.tokenHash === hashTagToken(token)) : undefined;
  const outcome =
    token === null
      ? { result: "malformed" as const, petId: null }
      : resolveScanOutcome({
          tag: tag ? { status: tag.status, petId: tag.petId } : null,
          petIsLive: tag ? store().pets.some((p) => p.id === tag.petId && !p.archivedAt) : false,
        });

  if (existing) {
    if (
      existing.source !== "online" ||
      (outcome.result === "known" &&
        (existing.result !== "known" || existing.petId !== outcome.petId))
    ) {
      return { result: "unknown", petId: null, persistedAt: existing.occurredAt };
    }
    return { ...outcome, persistedAt: existing.occurredAt };
  }

  const recorded = appendFixtureScan({
    ...outcome,
    actorId,
    source: "online",
    clientOperationId: id,
  });
  return { ...outcome, persistedAt: recorded.occurredAt };
}

export async function recordScanRefusal(actorId: string | null, result: ScanResult): Promise<void> {
  appendFixtureScan({ actorId, petId: null, result, source: "online" });
}

/**
 * Changing your own password, where there are no passwords.
 *
 * This backend has no auth service, so there is nothing to change and
 * pretending otherwise would let the screen be built against a success that
 * only fixtures give it. It refuses in the same words the device sign-in route
 * uses for the same situation, so the answer is at least consistent.
 */
export async function changeOwnPassword(
  _currentPassword: string,
  _newPassword: string,
): Promise<WriteOutcome<null>> {
  return {
    ok: false,
    reason: "refused",
    message:
      "This server runs on fixture data and has no accounts. Set IDENTIPET_DATA_SOURCE=supabase to change a password.",
  };
}

export async function recordPerformanceAttempts(
  attempts: readonly PerformanceAttemptRecord[],
  recorderRole: UserRole,
): Promise<number> {
  // As `record_performance_attempts`: the role, never the person; thirty days.
  const cutoff = new Date(Date.now() - PERFORMANCE_RETENTION_DAYS * 86_400_000).toISOString();
  const known = new Set(store().performanceAttempts.map((a) => a.attemptId));
  let added = 0;
  for (const attempt of attempts) {
    if (known.has(attempt.attemptId) || attempt.occurredAt < cutoff) continue;
    known.add(attempt.attemptId);
    store().performanceAttempts.push({ ...attempt, recorderRole });
    added += 1;
  }
  const kept = store().performanceAttempts.filter((a) => a.occurredAt >= cutoff);
  store().performanceAttempts.length = 0;
  store().performanceAttempts.push(...kept);
  return added;
}
