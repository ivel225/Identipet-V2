import "server-only";

import { DATA_SOURCE } from "./source";
import * as fixtures from "./writes.fixtures";
import * as supabase from "./writes.supabase";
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
  StaffAccountCreated,
  StaffAccountInput,
  TagIssueInput,
  VaccinationWriteInput,
  WriteOutcome,
} from "./writes.types";

/**
 * Write-side data access. The seam for everything that changes a record.
 *
 * Mirrors `repository.ts` on the read side, for the same reason: a Server
 * Action should express the RULE — who may do this, what counts as valid, what
 * gets audited — without also containing the storage. Those rules are the part
 * that must not differ between backends, and inline store mutations made them
 * impossible to share.
 *
 * What stays in the actions: validation, the capability check, the audit
 * entry, and revalidation. What moves here: the write itself.
 *
 * The capability check remains in the action even though the database enforces
 * the same thing, and that duplication is deliberate. The policy is what makes
 * a refusal true; the check is what turns it into a sentence a clerk can act
 * on rather than a constraint violation.
 */

export type {
  OwnerWriteInput,
  PetWriteInput,
  VaccinationWriteInput,
  WriteFailure,
  WriteOutcome,
} from "./writes.types";

function backend() {
  return DATA_SOURCE === "supabase" ? supabase : fixtures;
}

export async function createOwner(
  input: OwnerWriteInput,
  status: RegistrationStatus,
): Promise<WriteOutcome<Owner>> {
  return backend().createOwner(input, status);
}

export async function updateOwner(
  id: string,
  baseVersion: number,
  input: OwnerWriteInput,
): Promise<WriteOutcome<Owner>> {
  return backend().updateOwner(id, baseVersion, input);
}

export async function createPet(
  input: PetWriteInput,
  status: RegistrationStatus,
): Promise<WriteOutcome<Pet>> {
  return backend().createPet(input, status);
}

export async function updatePet(
  id: string,
  baseVersion: number,
  input: PetWriteInput,
): Promise<WriteOutcome<Pet>> {
  return backend().updatePet(id, baseVersion, input);
}

export async function createVaccination(
  input: VaccinationWriteInput,
): Promise<WriteOutcome<VaccinationRecord>> {
  return backend().createVaccination(input);
}

export async function correctVaccination(
  originalId: string,
  reason: string,
  input: VaccinationWriteInput,
): Promise<WriteOutcome<VaccinationRecord>> {
  return backend().correctVaccination(originalId, reason, input);
}

export async function issueTag(input: TagIssueInput): Promise<WriteOutcome<NfcTag>> {
  return backend().issueTag(input);
}

export async function markTagVerified(tagId: string): Promise<WriteOutcome<NfcTag>> {
  return backend().markTagVerified(tagId);
}

export async function replaceTag(
  oldTagId: string,
  newTokenHash: string,
  reason: string,
): Promise<WriteOutcome<NfcTag>> {
  return backend().replaceTag(oldTagId, newTokenHash, reason);
}

export async function deactivateTag(tagId: string, reason: string): Promise<WriteOutcome<NfcTag>> {
  return backend().deactivateTag(tagId, reason);
}

/** Soft archive or restore an owner or a pet. Never a hard delete. */
export async function setArchiveState(
  table: "owners" | "pets",
  id: string,
  archived: boolean,
  reason: string | null,
): Promise<WriteOutcome<Owner | Pet>> {
  return backend().setArchiveState(table, id, archived, reason);
}

/**
 * Create a staff account: credentials, then metadata.
 *
 * Two systems, no transaction between them — Supabase Auth owns `auth.users`
 * and the register owns `public.profiles`. The backends below each say how
 * they keep that from leaving half an account behind.
 */
export async function createStaffAccount(
  input: StaffAccountInput,
): Promise<WriteOutcome<StaffAccountCreated>> {
  return backend().createStaffAccount(input);
}

/** Replace somebody's password with a fresh one-time password. */
export async function resetStaffPassword(profileId: string): Promise<WriteOutcome<string>> {
  return backend().resetStaffPassword(profileId);
}

/**
 * Change the signed-in person's own password.
 *
 * Takes no id: the backends act as whoever the request is, so this cannot
 * reach another account even if a caller wanted it to.
 */
export async function changeOwnPassword(newPassword: string): Promise<WriteOutcome<null>> {
  return backend().changeOwnPassword(newPassword);
}

export async function setProfileRole(
  profileId: string,
  role: UserRole,
): Promise<WriteOutcome<Profile>> {
  return backend().setProfileRole(profileId, role);
}

export async function setProfileActive(
  profileId: string,
  active: boolean,
): Promise<WriteOutcome<Profile>> {
  return backend().setProfileActive(profileId, active);
}

export async function upsertCapabilityGrant(grant: {
  profileId: string;
  capability: Capability;
  granted: boolean;
  reason: string;
  expiresAt: string | null;
}): Promise<WriteOutcome<null>> {
  return backend().upsertCapabilityGrant(grant);
}

export async function removeCapabilityGrant(
  profileId: string,
  capability: Capability,
): Promise<WriteOutcome<{ granted: boolean }>> {
  return backend().removeCapabilityGrant(profileId, capability);
}

/** Cut a device off, with a reason, audited in the same transaction. */
export async function revokeDevice(deviceId: string, reason: string): Promise<WriteOutcome<null>> {
  return backend().revokeDevice(deviceId, reason);
}

/**
 * Resolve a tag digest and record the scan.
 *
 * The outcome is decided by the backend, never by the caller. In Supabase mode
 * that is `resolve_scan`, which is the only writer of `scan_events` — see
 * migration 010 for why an INSERT policy there would hand any device any
 * household's address.
 */
export async function resolveTagDigest(
  tokenHash: string,
  actorId: string | null,
): Promise<{ result: ScanResult; petId: string | null }> {
  return backend().resolveTagDigest(tokenHash, actorId);
}

/** Records a scan refused before any lookup. Never carries a pet. */
export async function recordScanRefusal(actorId: string | null, result: ScanResult): Promise<void> {
  return backend().recordScanRefusal(actorId, result);
}

/** Point a pet at its photograph, or at none. */
export async function setPetPhotoPath(
  petId: string,
  photoPath: string | null,
): Promise<WriteOutcome<{ updatedAt: string }>> {
  return backend().setPetPhotoPath(petId, photoPath);
}
