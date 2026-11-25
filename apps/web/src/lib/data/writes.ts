import "server-only";

import { DATA_SOURCE } from "./source";
import type { AuditActor } from "@/lib/audit/record";
import type { AuditAction, AuditChange } from "@identipet/domain";
import * as fixtures from "./writes.fixtures";
import * as supabase from "./writes.supabase";
import type {
  Capability,
  NfcTag,
  PerformanceAttemptRecord,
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
 * Write-side data access. The seam for everything that changes a record.
 *
 * Mirrors `repository.ts` on the read side, for the same reason: a Server
 * Action should express the RULE — who may do this, what counts as valid, what
 * gets audited — without also containing the storage. Those rules are the part
 * that must not differ between backends, and inline store mutations made them
 * impossible to share.
 *
 * What stays in the actions: validation, the capability check, and
 * revalidation. What moves here: the write and its audit entry together.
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
  audit: AuditSpec,
): Promise<WriteOutcome<Owner>> {
  return backend().createOwner(input, status, audit);
}

export async function updateOwner(
  id: string,
  baseVersion: number,
  input: OwnerWriteInput,
  audit: AuditSpec,
): Promise<WriteOutcome<Owner>> {
  return backend().updateOwner(id, baseVersion, input, audit);
}

export async function createPet(
  input: PetWriteInput,
  status: RegistrationStatus,
  audit: AuditSpec,
): Promise<WriteOutcome<Pet>> {
  return backend().createPet(input, status, audit);
}

export async function updatePet(
  id: string,
  baseVersion: number,
  input: PetWriteInput,
  audit: AuditSpec,
): Promise<WriteOutcome<Pet>> {
  return backend().updatePet(id, baseVersion, input, audit);
}

export async function createVaccination(
  input: VaccinationWriteInput,
  audit: AuditSpec,
): Promise<WriteOutcome<VaccinationRecord>> {
  return backend().createVaccination(input, audit);
}

export async function correctVaccination(
  originalId: string,
  reason: string,
  input: VaccinationWriteInput,
  audit: AuditSpec,
): Promise<WriteOutcome<VaccinationRecord>> {
  return backend().correctVaccination(originalId, reason, input, audit);
}

export async function issueTag(
  input: TagIssueInput,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  return backend().issueTag(input, audit);
}

export async function markTagVerified(
  tagId: string,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  return backend().markTagVerified(tagId, audit);
}

/** A stock tag numbered offline, on sync. First to sync keeps a number. */
export async function registerOfflineTag(
  input: OfflineTagInput,
  audit: AuditSpec,
): Promise<WriteOutcome<OfflineTagRegistered>> {
  return backend().registerOfflineTag(input, audit);
}

/** Link a verified stock tag, by its ID, to a live animal with no live tag. */
export async function assignTagToPet(
  label: string,
  petId: string,
  audit: AuditSpec,
): Promise<TagAssignResult> {
  return backend().assignTagToPet(label, petId, audit);
}

/** Change the printed ID of a tag still in service, refusing one already taken. */
export async function renameTagLabel(
  tagId: string,
  label: string,
  audit: AuditSpec,
): Promise<TagRenameResult> {
  return backend().renameTagLabel(tagId, label, audit);
}

/** Put a tag that was removed from storage back into it, with its ID and code. */
export async function restoreRemovedTag(
  tagId: string,
  audit: AuditSpec,
): Promise<TagRestoreResult> {
  return backend().restoreRemovedTag(tagId, audit);
}

export async function releaseUnwrittenTagNumber(tagId: string, actor: AuditActor | null) {
  return DATA_SOURCE === "supabase"
    ? supabase.releaseUnwrittenTagNumber(tagId)
    : fixtures.releaseUnwrittenTagNumber(tagId, actor);
}

/** Retire a pet's tag and link a verified storage tag in its place, in one step. */
export async function replaceTagWithStock(
  oldTagId: string,
  label: string,
  reason: string,
  audit: AuditSpec,
): Promise<TagReplaceFromStockResult> {
  return backend().replaceTagWithStock(oldTagId, label, reason, audit);
}

export async function replaceTag(
  oldTagId: string,
  newTokenHash: string,
  reason: string,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  return backend().replaceTag(oldTagId, newTokenHash, reason, audit);
}

export async function deactivateTag(
  tagId: string,
  reason: string | null,
  audit: AuditSpec,
): Promise<WriteOutcome<NfcTag>> {
  return backend().deactivateTag(tagId, reason, audit);
}

/** Soft archive or restore an owner or a pet. Never a hard delete. */
export async function setArchiveState(
  table: "owners" | "pets",
  id: string,
  archived: boolean,
  reason: string | null,
  audit: AuditSpec,
): Promise<WriteOutcome<Owner | Pet>> {
  return backend().setArchiveState(table, id, archived, reason, audit);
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

/**
 * A reset password, and whether every existing sign-in of that person was
 * actually ended. The screen says "signed out everywhere" only when it was.
 */
export interface PasswordReset {
  password: string;
  signedOutEverywhere: boolean;
}

/** Replace somebody's password with a fresh one-time password. */
export async function resetStaffPassword(profileId: string): Promise<WriteOutcome<PasswordReset>> {
  return backend().resetStaffPassword(profileId);
}

/**
 * Change the signed-in person's own password.
 *
 * Takes no id: the backends act as whoever the request is, so this cannot
 * reach another account even if a caller wanted it to. Takes the CURRENT
 * password too: a signed-in session is not proof of who is holding it.
 */
export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string,
): Promise<WriteOutcome<null>> {
  return backend().changeOwnPassword(currentPassword, newPassword);
}

/**
 * What to record alongside a write, for the writes that carry their audit.
 *
 * Checklist item 22. A permission change and its audit entry used to be two
 * round trips, so a transient failure of the second left an unexplained change
 * -- and, before that was corrected, reported the whole operation as failed
 * even though the change had landed.
 *
 * The ENTITY is deliberately absent. The write knows which table and row it
 * touched, so filing the entry is its job; letting the caller name them is how
 * a role change gets filed against the wrong table by a copy-paste.
 *
 * `actor` is used by the FIXTURES backend, which has no session to ask.
 * PostgreSQL takes the actor from `auth.uid()` inside `record_audit` and
 * ignores this, so a caller cannot attribute a change to somebody else.
 */
export interface AuditSpec {
  actor: AuditActor | null;
  action: AuditAction;
  reason?: string | null;
  changes?: AuditChange[];
}

export async function setProfileRole(
  profileId: string,
  role: UserRole,
  audit: AuditSpec,
): Promise<WriteOutcome<Profile>> {
  return backend().setProfileRole(profileId, role, audit);
}

export async function setProfileActive(
  profileId: string,
  active: boolean,
  audit: AuditSpec,
): Promise<WriteOutcome<Profile>> {
  return backend().setProfileActive(profileId, active, audit);
}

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
  return backend().upsertCapabilityGrant(grant, audit);
}

/**
 * Remove one capability exception.
 *
 * Takes BOTH action names because the right one depends on what was removed --
 * taking away a grant is a revocation, taking away a withholding is a
 * restoration -- and that is only known while deleting the row. Reading it
 * first would leave a gap in which the flag can change, and the entry would
 * then name the wrong direction.
 */
export interface RemovalAuditSpec extends Omit<AuditSpec, "action"> {
  actionIfGranted: AuditAction;
  actionIfWithheld: AuditAction;
}

export async function removeCapabilityGrant(
  profileId: string,
  capability: Capability,
  audit: RemovalAuditSpec,
): Promise<WriteOutcome<{ granted: boolean }>> {
  return backend().removeCapabilityGrant(profileId, capability, audit);
}

/** Cut a device off, audited in the same transaction. The reason is optional. */
export async function revokeDevice(
  deviceId: string,
  reason: string | null,
): Promise<WriteOutcome<null>> {
  return backend().revokeDevice(deviceId, reason);
}

/**
 * Resolve a scanned tag token and record the scan.
 *
 * The outcome is decided by the backend, never by the caller. In Supabase mode
 * that is `resolve_scan_token`, the only route to `scan_events` — see
 * migration 010 for why an INSERT policy there would hand any device any
 * household's address, and 049 for why it takes the token and not the digest.
 */
export async function resolveTagToken(
  token: string | null,
  actorId: string | null,
  clientEventId?: string,
): Promise<RecordedScan> {
  return backend().resolveTagToken(token, actorId, clientEventId);
}

/** Records a scan refused before any lookup. Never carries a pet. */
export async function recordScanRefusal(actorId: string | null, result: ScanResult): Promise<void> {
  return backend().recordScanRefusal(actorId, result);
}

/** Point a pet at its photograph, or at none. */
export async function setPetPhotoPath(
  petId: string,
  photoPath: string | null,
  actor: AuditActor | null,
  canReplace: boolean,
): Promise<PhotoLinkOutcome> {
  return backend().setPetPhotoPath(petId, photoPath, actor, canReplace);
}

/**
 * Store timed scan attempts from performance testing. An attempt already
 * stored (the same `attemptId`, resent after a lost reply) is skipped, not
 * duplicated. Returns how many were new.
 */
export async function recordPerformanceAttempts(
  attempts: readonly PerformanceAttemptRecord[],
  recorderRole: UserRole,
): Promise<number> {
  return backend().recordPerformanceAttempts(attempts, recorderRole);
}
