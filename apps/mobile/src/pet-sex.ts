import {
  PET_SEX_CHOICES,
  isPetSexChoice,
  petSexLabel,
  type PetSexChoice,
  type PetSexLabel,
} from "@identipet/domain";

/**
 * Pet sex on the phone: the options staff may choose, and how a stored value
 * reads. Forms offer only Male or Female, with nothing chosen in advance. A
 * stored "unknown" (pets saved before the rule) reads "Not recorded" and is
 * never rewritten here.
 */

export const PET_SEX_OPTIONS: { id: PetSexChoice; label: string }[] = PET_SEX_CHOICES.map((id) => ({
  id,
  label: petSexLabel(id),
}));

/** A stored sex as it reads to people. Anything other than male or female reads "Not recorded". */
export function displaySex(sex: string | null | undefined): PetSexLabel {
  return petSexLabel(isPetSexChoice(sex) ? sex : "unknown");
}
