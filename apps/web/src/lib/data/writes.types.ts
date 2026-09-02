import type { Owner, Pet, RegistrationStatus } from "@identipet/domain";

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
