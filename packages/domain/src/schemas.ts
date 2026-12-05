import { z } from "zod";
import { ALL_CAPABILITIES } from "./labels";
import { isAfterPilotToday } from "./pilot-time";
import { petSexChoiceSchema } from "./pet-sex";

import { MIN_PASSWORD_LENGTH } from "./temporary-password";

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
      /*
        "Not in the future" WHERE THE REGISTER IS USED, not in UTC.

        Cagayan de Oro is UTC+8, so from midnight until eight in the morning
        local time it is still yesterday in UTC — and this compared midnight
        UTC of the entered date against `Date.now()`. For those eight hours an
        animal born this morning could not be registered, because its birthday
        had not happened yet as far as the server was concerned. See
        `pilot-time.ts`.
      */
      return !isAfterPilotToday(v);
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
  // Male or Female only. Stored "unknown" rows stay readable as `PetSex`, but
  // no write may create or set one. See `pet-sex.ts`.
  sex: petSexChoiceSchema,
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
        // In the pilot's timezone, not the server's. See `pilot-time.ts` — a
        // dose given TODAY was refused as future for the first eight hours of
        // every local day.
        if (!opts.allowFuture && isAfterPilotToday(v)) return false;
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
  capability: z.enum(ALL_CAPABILITIES),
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
 * The reason is OPTIONAL, unlike a correction's. It was mandatory, with a
 * ten-character minimum, and the minimum is what changed the outcome: a clerk
 * told to write something to get past the form writes "duplicate" whether or
 * not it is one, and a trail full of that is less honest than one that says
 * nobody gave a reason. Left empty it is stored as NULL — not as an invented
 * phrase — and the audit entry still records who archived what, and when.
 *
 * A correction still demands one. Replacing a clinical record is a claim that
 * the original was wrong, and the reason is the only thing that says how.
 */
export const archiveSchema = z.object({
  reason: optionalText(500),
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
 * A new staff account.
 *
 * The password is NOT here, and that is the point: nobody types an initial
 * password for somebody else. The server generates one, shows it once, and
 * stores only what Supabase Auth stores — a bcrypt digest in
 * `auth.users.encrypted_password`. An administrator choosing the password
 * would mean it exists in their head, in the form they typed it into, and
 * probably in a message they sent to the new staff member.
 *
 * The email is not checked against a municipal domain. The pilot's addresses
 * are `@cdo.local` today and there is no promise they stay that way; a rule
 * guessed here becomes a rule somebody has to work around later.
 */
export const staffAccountSchema = z.object({
  email: trimmed(254)
    .min(1, "Email address is required")
    .pipe(z.email("Enter a valid email address"))
    .transform((v) => v.toLowerCase()),
  displayName: requiredText("Name", 120),
  role: z.enum(["administrator", "veterinary_staff", "field_personnel"]),
  reason: requiredText("Reason", 500).refine((v) => v.trim().length >= 10, {
    message: "Explain why this account is being created, in at least 10 characters",
  }),
});

/**
 * Resetting somebody else's password.
 *
 * Takes no password either, for the same reason, and takes a reason because
 * "who reset this person's password, and why" is precisely the question an
 * audit asks after an account is misused.
 */
export const passwordResetSchema = z.object({
  profileId: z.uuid(),
  reason: requiredText("Reason", 500).refine((v) => v.trim().length >= 10, {
    message: "Explain why the password is being reset, in at least 10 characters",
  }),
});

/**
 * Changing your own password.
 *
 * No reason field, unlike everything else on the staff-administration screen.
 * A reason exists there because somebody is acting on another person's
 * account and an auditor will one day ask why; choosing your own password is
 * nobody else's business, and demanding an explanation for it would be theatre.
 * The event is still audited — who changed their password and when — because
 * that is the part an auditor actually needs.
 *
 * The confirmation field is checked here rather than only in the browser. A
 * typo in a password nobody can read back is the one mistake that locks a
 * person out of the thing they were trying to secure.
 */
export const passwordChangeSchema = z
  .object({
    // Asked because a signed-in session is not proof of who is holding it.
    currentPassword: z
      .string()
      .min(1, "Enter your current password")
      .max(200, "Must be 200 characters or fewer"),
    newPassword: z
      .string()
      .min(
        MIN_PASSWORD_LENGTH,
        `Use at least ${MIN_PASSWORD_LENGTH} characters. Length is what makes a password hard to guess.`,
      )
      .max(72, "Must be 72 characters or fewer"),
    confirmPassword: z.string(),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    message: "Both entries must match",
    path: ["confirmPassword"],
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
 * A pin dropped while REGISTERING a household, which is optional.
 *
 * Registration must not depend on being able to point at a roof. A clerk at a
 * counter often has an address and nothing more, and the household's location
 * can be captured later from the record — by somebody standing at the gate,
 * which is where a good one comes from anyway. So an empty section submits
 * nothing and the registration goes through.
 *
 * What is NOT optional is consent, once a point exists. The database refuses a
 * household_location with no `location_consent_at`, and this schema refuses it
 * one layer earlier so the person sees a sentence rather than a failed write.
 * Both coordinates are required together for the same reason: half a point is
 * not a location.
 */
export const optionalPinSchema = z
  .object({
    longitude: z
      .number()
      .min(-180, "Longitude must be between -180 and 180")
      .max(180, "Longitude must be between -180 and 180")
      .nullable(),
    latitude: z
      .number()
      .min(-90, "Latitude must be between -90 and 90")
      .max(90, "Latitude must be between -90 and 90")
      .nullable(),
    /**
     * How the point was obtained, which the register must never guess at.
     *
     * A device reading and a pin somebody dropped are different claims about
     * the same field, and only one of them says a satellite saw the house.
     */
    source: z.enum(["device_gps", "manual_pin"]).nullable(),
    /** Metres, and only ever from a device. A dropped pin has none. */
    accuracyM: z
      .number()
      .nonnegative("Accuracy cannot be negative")
      .max(100_000, "That accuracy reading is implausible")
      .nullable(),
    consentGiven: z.boolean(),
  })
  .refine((v) => (v.longitude === null) === (v.latitude === null), {
    message: "A location needs both a longitude and a latitude",
    path: ["longitude"],
  })
  .refine((v) => v.longitude === null || v.source !== null, {
    message: "A location must record how it was captured",
    path: ["longitude"],
  })
  .refine((v) => v.longitude === null || v.consentGiven, {
    message: "The household must agree before their location is recorded",
    path: ["consentGiven"],
  });

export type OptionalPinInput = z.infer<typeof optionalPinSchema>;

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
  /**
   * A credential to show once and never again.
   *
   * Set only by creating an account and resetting a password. It is returned
   * rather than stored — the same arrangement as an issued tag payload — so
   * the screen has one chance to display it, and there is nothing to fetch it
   * back from afterwards. Nothing writes this to the audit log.
   */
  oneTimeSecret?: { label: string; value: string };
  /**
   * Households that may be the one being registered, when a new one was held
   * back for looking like a duplicate. The form lists them and offers to save
   * anyway — the same check, limit and choice the field app gives.
   */
  duplicates?: { id: string; name: string; detail: string | null }[];
}

export const IDLE_FORM_STATE: FormState = { status: "idle" };

/** Zod 4 replaces the deprecated `error.flatten()` with `z.flattenError()`. */
export function fieldErrorsFrom(error: z.ZodError): Record<string, string[]> {
  const flattened = z.flattenError(error);
  return flattened.fieldErrors as Record<string, string[]>;
}
