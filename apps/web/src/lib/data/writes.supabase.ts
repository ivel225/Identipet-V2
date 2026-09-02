import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { Owner, Pet, RegistrationStatus } from "@identipet/domain";
import type { OwnerWriteInput, PetWriteInput, WriteOutcome } from "./writes.types";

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
