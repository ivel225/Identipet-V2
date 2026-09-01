import { z } from "zod";

/**
 * Shared validation, used by BOTH the client form and the Server Action.
 *
 * The client copy exists for fast feedback; the server copy is the one that
 * decides. Never assume a value reached the action through your form — a
 * Server Action is a public endpoint, so everything is re-validated there.
 *
 * Constraints mirror the CHECK constraints in supabase/migrations/, which are
 * the final authority. Where they disagree, the database wins and this file
 * is the bug.
 */

const trimmed = (max: number) => z.string().trim().max(max, `Must be ${max} characters or fewer`);

const requiredText = (label: string, max: number) => trimmed(max).min(1, `${label} is required`);

/** Optional free text: empty string and whitespace both become null. */
const optionalText = (max: number) =>
  trimmed(max)
    .transform((v) => (v.length === 0 ? null : v))
    .nullable();

/**
 * Philippine mobile and landline shapes, kept permissive on purpose.
 *
 * Over-strict phone validation is a classic way to lock out legitimate
 * records; the database CHECK is the same permissive pattern.
 */
const contactNumber = trimmed(20)
  .refine((v) => v.length === 0 || /^[0-9+][0-9 ()+-]{6,19}$/.test(v), {
    message: "Enter a valid contact number, e.g. +63 917 555 0101",
  })
  .transform((v) => (v.length === 0 ? null : v))
  .nullable();

const email = trimmed(160)
  .refine((v) => v.length === 0 || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), {
    message: "Enter a valid email address",
  })
  .transform((v) => (v.length === 0 ? null : v))
  .nullable();

const optionalUuid = z
  .string()
  .trim()
  .transform((v) => (v.length === 0 ? null : v))
  .nullable()
  .refine((v) => v === null || z.uuid().safeParse(v).success, {
    message: "Select a valid option",
  });

/** A birth date that is either blank or a real, non-future calendar date. */
const birthDate = z
  .string()
  .trim()
  .transform((v) => (v.length === 0 ? null : v))
  .nullable()
  .refine(
    (v) => {
      if (v === null) return true;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
      const parsed = new Date(`${v}T00:00:00Z`);
      if (Number.isNaN(parsed.getTime())) return false;
      // Guard against 2026-02-31 style inputs that Date silently rolls over.
      if (parsed.toISOString().slice(0, 10) !== v) return false;
      return parsed.getTime() <= Date.now();
    },
    { message: "Enter a real date that is not in the future" },
  );

export const ownerInputSchema = z.object({
  firstName: requiredText("First name", 80),
  middleName: optionalText(80),
  lastName: requiredText("Last name", 80),
  contactNumber,
  email,
  addressLine: optionalText(200),
  barangayId: optionalUuid,
});

export type OwnerInput = z.infer<typeof ownerInputSchema>;

export const petInputSchema = z.object({
  ownerId: z.uuid("Select the owner this pet belongs to"),
  name: requiredText("Pet name", 80),
  species: z.enum(["dog", "cat", "other"], { message: "Select a species" }),
  breed: optionalText(80),
  sex: z.enum(["male", "female", "unknown"]),
  color: optionalText(80),
  birthDate,
  distinguishingMarks: optionalText(2000),
});

export type PetInput = z.infer<typeof petInputSchema>;

/**
 * A calendar date that is either blank or real. Optionally bounded to the past.
 *
 * Written by hand rather than with z.coerce.date() because "2026-02-31" is
 * silently rolled over to 2026-03-03 by the Date constructor, and a
 * vaccination filed against a date the clinic never worked is worse than a
 * rejected form.
 */
const calendarDate = (opts: { allowFuture: boolean; label: string }) =>
  z
    .string()
    .trim()
    .transform((v) => (v.length === 0 ? null : v))
    .nullable()
    .refine(
      (v) => {
        if (v === null) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
        const parsed = new Date(`${v}T00:00:00Z`);
        if (Number.isNaN(parsed.getTime())) return false;
        // Catches 2026-02-31, which Date rolls over rather than rejecting.
        if (parsed.toISOString().slice(0, 10) !== v) return false;
        if (!opts.allowFuture && parsed.getTime() > Date.now()) return false;
        return true;
      },
      {
        message: opts.allowFuture
          ? `${opts.label} must be a real date`
          : `${opts.label} must be a real date that is not in the future`,
      },
    );

export const vaccinationInputSchema = z
  .object({
    petId: z.uuid("Select the pet this record belongs to"),
    vaccineName: requiredText("Vaccine", 120),
    // Administration cannot be in the future: you are recording something that
    // already happened.
    dateAdministered: calendarDate({ allowFuture: false, label: "Date administered" }).refine(
      (v) => v !== null,
      { message: "Date administered is required" },
    ),
    // The next dose is, by definition, in the future.
    nextDueDate: calendarDate({ allowFuture: true, label: "Next due date" }),
    dose: optionalText(40),
    manufacturer: optionalText(120),
    batchLot: optionalText(80),
    administeredBy: optionalText(120),
    facility: optionalText(160),
    notes: optionalText(2000),
  })
  .refine(
    (v) =>
      v.nextDueDate === null || v.dateAdministered === null || v.nextDueDate >= v.dateAdministered,
    {
      message: "The next dose cannot be due before the dose was given",
      path: ["nextDueDate"],
    },
  );

export type VaccinationInput = z.infer<typeof vaccinationInputSchema>;

/**
 * A correction to an existing vaccination record.
 *
 * Corrections are never silent edits. The reason is mandatory and minimum
 * length, because "why was this clinical record changed" is the question an
 * audit actually asks, and a blank or one-character reason answers nothing.
 */
export const vaccinationCorrectionSchema = z.object({
  reason: requiredText("Correction reason", 500).refine((v) => v.trim().length >= 10, {
    message: "Explain the correction in at least 10 characters",
  }),
});

export type VaccinationCorrection = z.infer<typeof vaccinationCorrectionSchema>;

/**
 * A permission exception, in either direction.
 *
 * The reason must be substantive for the same purpose as a vaccination
 * correction reason: six months later, "why does this person hold
 * export_reports when their role does not" has to be answerable from the
 * record alone.
 */
export const capabilityGrantSchema = z.object({
  profileId: z.uuid("Select a staff member"),
  capability: z.enum([
    "manage_users",
    "manage_tags",
    "manage_vaccinations",
    "edit_verified_records",
    "view_exact_location",
    "view_aggregate_map",
    "export_reports",
    "view_audit_log",
  ]),
  /** true grants a capability the role lacks; false revokes one it has. */
  granted: z.boolean(),
  reason: requiredText("Reason", 500).refine((v) => v.trim().length >= 10, {
    message: "Explain this exception in at least 10 characters",
  }),
  /** Blank means indefinite. A dated exception is easier to defend. */
  expiresAt: z
    .string()
    .trim()
    .transform((v) => (v.length === 0 ? null : v))
    .nullable()
    .refine((v) => v === null || /^\d{4}-\d{2}-\d{2}$/.test(v), {
      message: "Enter a date, or leave blank for no expiry",
    }),
});

export type CapabilityGrantInput = z.infer<typeof capabilityGrantSchema>;

/**
 * Archiving a record.
 *
 * Archive, never delete. Audit entries, scan history and vaccination records
 * all reference these rows; removing one would leave a trail pointing at
 * nothing, which is worse than keeping a row nobody searches for.
 *
 * The reason is mandatory for the same purpose it is on a correction: the
 * question later is not "was this archived" but "why".
 */
export const archiveSchema = z.object({
  reason: requiredText("Reason", 500).refine((v) => v.trim().length >= 10, {
    message: "Explain why this is being archived, in at least 10 characters",
  }),
});

export type ArchiveInput = z.infer<typeof archiveSchema>;

export const roleChangeSchema = z.object({
  profileId: z.uuid(),
  role: z.enum(["administrator", "veterinary_staff", "field_personnel"]),
  reason: requiredText("Reason", 500).refine((v) => v.trim().length >= 10, {
    message: "Explain the role change in at least 10 characters",
  }),
});

export const activationSchema = z.object({
  profileId: z.uuid(),
  active: z.boolean(),
  reason: requiredText("Reason", 500).refine((v) => v.trim().length >= 10, {
    message: "Explain the change in at least 10 characters",
  }),
});

/**
 * A captured household location.
 *
 * Longitude FIRST, latitude second — the same order as PostGIS ST_MakePoint
 * and GeoJSON, and the opposite of how people say it out loud. Transposition
 * is the classic bug here: swapped coordinates for a Philippine barangay land
 * in the Arabian Sea, which is obvious on a map and invisible in a database
 * column. The ranges below catch the common case where a latitude ends up in
 * the longitude slot only if it exceeds 90, so the boundary check is what
 * actually protects against it.
 */
export const householdLocationSchema = z.object({
  longitude: z
    .number()
    .min(-180, "Longitude must be between -180 and 180")
    .max(180, "Longitude must be between -180 and 180"),
  latitude: z
    .number()
    .min(-90, "Latitude must be between -90 and 90")
    .max(90, "Latitude must be between -90 and 90"),
  /**
   * Reported accuracy radius in metres.
   *
   * Kept because a fix good to 2000m is not a household location, and staff
   * reviewing a registration need to see that rather than trusting a pin.
   */
  accuracyM: z
    .number()
    .nonnegative("Accuracy cannot be negative")
    .max(100_000, "That accuracy reading is implausible")
    .nullable(),
  source: z.enum(["device_gps", "manual_pin"], { message: "Select how the location was captured" }),
  /**
   * Whether the household consented to their location being recorded.
   *
   * Not a checkbox for form's sake: the database refuses a household_location
   * with no location_consent_at, so a capture without consent cannot be
   * stored at all.
   */
  consentGiven: z.literal(true, {
    message: "The household must agree before their location is recorded",
  }),
});

export type HouseholdLocationInput = z.infer<typeof householdLocationSchema>;

/**
 * Shape returned by every Server Action to its form.
 *
 * `fieldErrors` is keyed by field name so the form can place each message
 * beside its input rather than dumping a list at the top.
 */
export interface FormState {
  status: "idle" | "success" | "error";
  message?: string;
  fieldErrors?: Record<string, string[]>;
  /** Set on a version conflict so the UI can offer a comparison. */
  conflict?: { yourVersion: number; currentVersion: number };
}

export const IDLE_FORM_STATE: FormState = { status: "idle" };

/** Zod 4 replaces the deprecated `error.flatten()` with `z.flattenError()`. */
export function fieldErrorsFrom(error: z.ZodError): Record<string, string[]> {
  const flattened = z.flattenError(error);
  return flattened.fieldErrors as Record<string, string[]>;
}
