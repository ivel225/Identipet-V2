import type { Owner, Pet, Profile, RegistrationStatus } from "@identipet/domain";

/**
 * The write-side contract, shared by both backends.
 *
 * Separate from the read contract because the two have genuinely different
 * failure modes. A read either returns rows or is refused; a write can also
 * lose a race, and `conflict` is the outcome the whole optimistic-concurrency
 * design exists to surface rather than paper over.
 */

/**
 * What a write can do other than succeed.
 *
 *   * `not_found`  — the row is gone, or the caller may not see it. RLS makes
 *                    those indistinguishable on purpose: "this exists but you
 *                    cannot have it" is itself a disclosure.
 *   * `conflict`   — somebody else saved first. The caller is told the current
 *                    version so it can show what it would be overwriting.
 *   * `refused`    — the database declined it. A policy, a constraint, or a
 *                    trigger; the message says which.
 */
export type WriteFailure =
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; currentVersion: number }
  | { ok: false; reason: "refused"; message: string };

export type WriteOutcome<T> = { ok: true; value: T } | WriteFailure;

export interface StaffAccountInput {
  email: string;
  displayName: string;
  role: Profile["role"];
}

/**
 * A new account, and the one moment its password is knowable.
 *
 * `temporaryPassword` is returned, never stored and never logged — the same
 * arrangement as an issued tag's payload, for the same reason. If it is lost
 * between this response and the person it belongs to, it is reset rather than
 * recovered, because there is nothing to recover it from.
 */
export interface StaffAccountCreated {
  profile: Profile;
  temporaryPassword: string;
}

export interface OwnerWriteInput {
  firstName: string;
  middleName: string | null;
  lastName: string;
  contactNumber: string | null;
  email: string | null;
  addressLine: string | null;
  barangayId: string | null;
}

export interface PetWriteInput {
  ownerId: string;
  name: string;
  species: Pet["species"];
  breed: string | null;
  sex: Pet["sex"];
  color: string | null;
  birthDate: string | null;
  distinguishingMarks: string | null;
}

export interface DataWrites {
  createOwner(input: OwnerWriteInput, status: RegistrationStatus): Promise<WriteOutcome<Owner>>;
  updateOwner(
    id: string,
    baseVersion: number,
    input: OwnerWriteInput,
  ): Promise<WriteOutcome<Owner>>;

  createPet(input: PetWriteInput, status: RegistrationStatus): Promise<WriteOutcome<Pet>>;
  updatePet(id: string, baseVersion: number, input: PetWriteInput): Promise<WriteOutcome<Pet>>;
}

export interface VaccinationWriteInput {
  petId: string;
  vaccineName: string;
  dateAdministered: string;
  nextDueDate: string | null;
  dose: string | null;
  manufacturer: string | null;
  batchLot: string | null;
  administeredBy: string | null;
  facility: string | null;
  notes: string | null;
}

/**
 * Tag writes carry a DIGEST, never a token.
 *
 * The plaintext exists on the physical tag and, for one response, in front of
 * whoever issued it. Hashing happens in the action before it reaches either
 * backend, so neither has a parameter that could accidentally be stored,
 * logged, or returned.
 */
export interface TagIssueInput {
  petId: string;
  tokenHash: string;
}
