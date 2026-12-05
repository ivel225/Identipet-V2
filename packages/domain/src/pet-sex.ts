import { z } from "zod";
import type { PetSex } from "./types";

/**
 * Pet sex: what staff may CHOOSE versus what the database may already HOLD.
 *
 * Forms, write APIs and sync offer only Male or Female. `PetSex` keeps
 * "unknown" because pets saved before that rule still carry it; they are not
 * rewritten or guessed, and read as "Not recorded" until staff edit them and
 * pick one. Every write schema uses `petSexChoiceSchema`; every read type keeps
 * `PetSex`.
 */
export const PET_SEX_CHOICES = ["male", "female"] as const;

export type PetSexChoice = (typeof PET_SEX_CHOICES)[number];

export const PET_SEX_CHOICE_MESSAGE = "Choose Male or Female.";

export const petSexChoiceSchema = z.enum(PET_SEX_CHOICES, { message: PET_SEX_CHOICE_MESSAGE });

export type PetSexLabel = "Male" | "Female" | "Not recorded";

const PET_SEX_LABELS: Record<PetSex, PetSexLabel> = {
  male: "Male",
  female: "Female",
  unknown: "Not recorded",
};

/** How a stored sex reads to people. Old "unknown" rows read "Not recorded". */
export function petSexLabel(sex: PetSex): PetSexLabel {
  return PET_SEX_LABELS[sex] ?? "Not recorded";
}

/** True for a value staff may save: Male or Female. */
export function isPetSexChoice(value: unknown): value is PetSexChoice {
  return value === "male" || value === "female";
}
