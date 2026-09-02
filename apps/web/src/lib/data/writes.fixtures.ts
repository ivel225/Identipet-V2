import "server-only";

import { BARANGAYS } from "./fixtures";
import { newId, store, updateWithVersion } from "./store";
import type { Owner, Pet, RegistrationStatus } from "@identipet/domain";
import type { OwnerWriteInput, PetWriteInput, WriteOutcome } from "./writes.types";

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
  return { ok: true, value: owner };
}

export async function updateOwner(
  id: string,
  baseVersion: number,
  input: OwnerWriteInput,
): Promise<WriteOutcome<Owner>> {
  const { fullName, barangayName } = derive(input);

  const result = updateWithVersion(store().owners, id, baseVersion, (current) => ({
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

  return result.ok
    ? { ok: true, value: result.value }
    : result.reason === "not_found"
      ? { ok: false, reason: "not_found" }
      : { ok: false, reason: "conflict", currentVersion: result.currentVersion };
}

export async function createPet(
  input: PetWriteInput,
  status: RegistrationStatus,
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
  return { ok: true, value: pet };
}

export async function updatePet(
  id: string,
  baseVersion: number,
  input: PetWriteInput,
): Promise<WriteOutcome<Pet>> {
  const result = updateWithVersion(store().pets, id, baseVersion, (current) => ({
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

  return result.ok
    ? { ok: true, value: result.value }
    : result.reason === "not_found"
      ? { ok: false, reason: "not_found" }
      : { ok: false, reason: "conflict", currentVersion: result.currentVersion };
}
