/**
 * What a record is missing, in the words a person would use — "No contact number",
 * the same phrasing as the owners list's long-standing "No household location".
 *
 * A household with no contact number cannot be reached after a bite; an
 * animal with no photograph or markings cannot be told apart from the next
 * brown aspin once its collar is gone. None of these fields is required to
 * save — a gate conversation rarely produces all of them — so the record
 * saves, and nothing afterwards said what it still lacked. This does.
 *
 * Written once, here, so the website and the phone list exactly the same gaps
 * in the same order. Absence only: a field holding a value is never judged on
 * whether the value looks right.
 */

import type { PetSex } from "./types";

const blank = (value: string | null | undefined) => value == null || value.trim() === "";

export function missingOwnerInfo(owner: {
  contactNumber: string | null;
  email: string | null;
  addressLine: string | null;
  barangayId: string | null;
  hasHouseholdLocation: boolean;
}): string[] {
  const missing: string[] = [];
  if (blank(owner.contactNumber)) missing.push("No contact number");
  if (blank(owner.email)) missing.push("No email");
  if (blank(owner.addressLine)) missing.push("No street address");
  if (blank(owner.barangayId)) missing.push("No barangay");
  if (!owner.hasHouseholdLocation) missing.push("No household location");
  return missing;
}

export function missingPetInfo(pet: {
  /**
   * Optional so callers without the field keep compiling. A pet saved as
   * "unknown" before sex became required is flagged until staff choose one.
   */
  sex?: PetSex;
  breed: string | null;
  color: string | null;
  birthDate: string | null;
  distinguishingMarks: string | null;
  photoPath: string | null;
}): string[] {
  const missing: string[] = [];
  if (pet.sex === "unknown") missing.push("Sex not recorded");
  if (blank(pet.breed)) missing.push("No breed");
  if (blank(pet.color)) missing.push("No colour");
  if (blank(pet.birthDate)) missing.push("No birth date");
  if (blank(pet.distinguishingMarks)) missing.push("No distinguishing marks");
  if (blank(pet.photoPath)) missing.push("No photograph");
  return missing;
}
