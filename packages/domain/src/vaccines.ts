import type { PetSpecies } from "./types";

/**
 * The vaccine catalog.
 *
 * This mirrors `public.vaccine_catalog` in migration 002. It exists so that
 * "Anti-Rabies", "anti rabies", "ARV" and "Rabies vac" do not all end up in the
 * same column meaning the same thing — a register that cannot answer "how many
 * animals are covered against rabies" is not a register.
 *
 * Two rules make this a default rather than a cage:
 *
 *   * The list is filtered to the species being treated, because offering a
 *     canine-only vaccine for a cat invites a mis-click that no later report
 *     can detect.
 *   * Anything not listed can still be recorded free-hand. A clinic that is
 *     given no way to write down what it actually administered will write down
 *     the nearest option instead, and that is worse than an untidy string.
 *
 * `defaultIntervalDays` proposes the next due date. It is a nominal schedule,
 * not a constraint — staff override it, and the override wins.
 */
export interface Vaccine {
  /** Stable identifier. Matches vaccine_catalog.code. */
  code: string;
  /** What staff see, and what is stored on the record. */
  name: string;
  /** Species this vaccine is offered for. */
  species: readonly PetSpecies[];
  /** Nominal days to the next dose, or null when there is no routine booster. */
  defaultIntervalDays: number | null;
  active: boolean;
}

/**
 * Seeded catalog for the pilot.
 *
 * Intervals are the routine adult booster schedules a city veterinary office
 * would use. Puppy and kitten primary series are shorter and deliberately not
 * modelled here — proposing an adult interval for a first dose would be worse
 * than proposing nothing, so those are left to the clinician.
 */
export const VACCINE_CATALOG: readonly Vaccine[] = [
  {
    code: "rabies",
    name: "Anti-Rabies",
    species: ["dog", "cat"],
    defaultIntervalDays: 365,
    active: true,
  },
  {
    code: "dhppil",
    name: "DHPPiL (Distemper, Hepatitis, Parainfluenza, Parvovirus, Leptospirosis)",
    species: ["dog"],
    defaultIntervalDays: 365,
    active: true,
  },
  {
    code: "dhpp",
    name: "DHPP (Distemper, Hepatitis, Parainfluenza, Parvovirus)",
    species: ["dog"],
    defaultIntervalDays: 365,
    active: true,
  },
  {
    code: "lepto",
    name: "Leptospirosis (standalone)",
    species: ["dog"],
    defaultIntervalDays: 365,
    active: true,
  },
  {
    code: "bordetella",
    name: "Bordetella (kennel cough)",
    species: ["dog"],
    defaultIntervalDays: 182,
    active: true,
  },
  {
    code: "fvrcp",
    name: "FVRCP (Feline Viral Rhinotracheitis, Calicivirus, Panleukopenia)",
    species: ["cat"],
    defaultIntervalDays: 365,
    active: true,
  },
  {
    code: "felv",
    name: "Feline Leukaemia (FeLV)",
    species: ["cat"],
    defaultIntervalDays: 365,
    active: true,
  },
  {
    code: "deworm",
    name: "Deworming (recorded alongside vaccination)",
    species: ["dog", "cat", "other"],
    defaultIntervalDays: 90,
    active: true,
  },
];

/**
 * The sentinel for "not in the list".
 *
 * Deliberately not a valid vaccine code, so a form value can never be confused
 * with a catalog entry.
 */
export const OTHER_VACCINE = "__other__";

/** Active catalog entries offered for this species, in catalog order. */
export function vaccinesFor(species: PetSpecies): Vaccine[] {
  return VACCINE_CATALOG.filter((v) => v.active && v.species.includes(species));
}

/** Look up by the stored name, which is what a saved record carries. */
export function vaccineByName(name: string): Vaccine | undefined {
  const needle = name.trim().toLowerCase();
  return VACCINE_CATALOG.find((v) => v.name.toLowerCase() === needle);
}

/** Look up by code. */
export function vaccineByCode(code: string): Vaccine | undefined {
  return VACCINE_CATALOG.find((v) => v.code === code);
}

/**
 * The next due date this vaccine nominally implies.
 *
 * Returns null when the vaccine is unknown, has no routine booster, or the
 * administered date is not a usable calendar date — a proposal built from a
 * date the caller never really supplied is a guess wearing a suit.
 *
 * Date arithmetic is done in UTC on purpose. Constructing a local-midnight
 * Date and adding days shifts across a DST boundary, which is how a booster
 * quietly lands a day early or late.
 */
export function proposeNextDueDate(
  dateAdministered: string,
  vaccine: Vaccine | undefined,
): string | null {
  if (!vaccine?.defaultIntervalDays) return null;

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateAdministered.trim());
  if (!match) return null;

  const [, year, month, day] = match;
  const start = Date.UTC(Number(year), Number(month) - 1, Number(day));
  if (Number.isNaN(start)) return null;

  // Reject a date that does not exist, e.g. 2026-02-30, which Date.UTC would
  // silently roll forward into March.
  const parsed = new Date(start);
  if (
    parsed.getUTCFullYear() !== Number(year) ||
    parsed.getUTCMonth() !== Number(month) - 1 ||
    parsed.getUTCDate() !== Number(day)
  ) {
    return null;
  }

  const due = new Date(start + vaccine.defaultIntervalDays * 86_400_000);
  return due.toISOString().slice(0, 10);
}
