"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { REGISTRATION_FORBIDDEN_MESSAGE, can } from "@identipet/domain";
import {
  fieldErrorsFrom,
  optionalPinSchema,
  ownerInputSchema,
  type FormState,
} from "@identipet/domain";
import { setHouseholdLocation } from "@/lib/location/access";
import { actorFrom, diffFields } from "@/lib/audit/record";
import {
  createOwner as createOwnerRecord,
  updateOwner as updateOwnerRecord,
} from "@/lib/data/writes";
import { findPossibleDuplicateOwners, getOwner } from "@/lib/data/repository";
import { getExplicitViewer } from "@/lib/session/viewer";

/**
 * Owner create/update.
 *
 * Authorization is re-checked HERE, inside the action, not merely on the page
 * that renders the form. This version's own docs are explicit about it: a
 * Server Action is a callable endpoint, so "the form is only shown to admins"
 * is not a control. When Supabase lands, RLS repeats the same check a third
 * time against auth.uid().
 */

function readOwnerForm(formData: FormData) {
  return {
    firstName: String(formData.get("firstName") ?? ""),
    middleName: String(formData.get("middleName") ?? ""),
    lastName: String(formData.get("lastName") ?? ""),
    contactNumber: String(formData.get("contactNumber") ?? ""),
    email: String(formData.get("email") ?? ""),
    addressLine: String(formData.get("addressLine") ?? ""),
    barangayId: String(formData.get("barangayId") ?? ""),
  };
}

const OWNER_AUDIT_FIELDS = [
  "firstName",
  "middleName",
  "lastName",
  "contactNumber",
  "email",
  "addressLine",
  "barangayId",
] as const;

/** A form field that is either a number or absent. Blank, missing and unparseable all read as null. */
function numberOrNull(value: FormDataEntryValue | null): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function createOwner(_prevState: FormState, formData: FormData): Promise<FormState> {
  /*
    getExplicitViewer, not getViewer.

    A Server Action is a POST endpoint. getViewer() falls back to administrator
    when no cookie is set — harmless while rendering a page for someone who has
    just arrived, and not harmless on something that mutates. Two API routes
    were found serving the whole register to anonymous callers for exactly this
    reason; actions are the same shape with writes attached.

    A real browser always has the cookie by the time it can submit anything:
    proxy.ts mints it on the navigation that delivered the form.
  */
  const viewer = await getExplicitViewer();
  if (!viewer || !viewer.active) {
    return { status: "error", message: "Your session is not active. Sign in again." };
  }

  if (!can(viewer, "register_records")) {
    return { status: "error", message: REGISTRATION_FORBIDDEN_MESSAGE };
  }

  const parsed = ownerInputSchema.safeParse(readOwnerForm(formData));
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const input = parsed.data;

  /*
    The duplicate check, BEFORE the household exists — as the field app asks
    it. The record page used to be the first place a duplicate was mentioned,
    which is after the second record had been made. Same lookup and the same
    five-match limit as GET /api/owners/similar, and the same way past it: the
    person says these are different households.
  */
  if (formData.get("notDuplicate") !== "yes") {
    const matches = await findPossibleDuplicateOwners(input.firstName, input.lastName);
    if (matches.length > 0) {
      return {
        status: "error",
        message: "This household may already be registered. Open it, or confirm it is different.",
        duplicates: matches.slice(0, 5).map(({ owner }) => ({
          id: owner.id,
          name: owner.fullName,
          detail: [owner.addressLine, owner.barangayName].filter(Boolean).join(", ") || null,
        })),
      };
    }
  }

  /*
    The optional pin, validated BEFORE the household is created.

    The registration form may now carry a location. Checking it first means a
    missing consent tick cannot leave a household registered and a clerk
    staring at an error about a field they can no longer reach — the record
    would already exist, and resubmitting would create a second one.

    A viewer without `view_exact_location` is not offered the section at all
    (see OwnerForm), and anything they post anyway is ignored rather than
    refused: the household is the point of the form, and the database would
    turn the write down regardless.
  */
  const rawSource = formData.get("locationSource");
  const pin = optionalPinSchema.safeParse({
    longitude: numberOrNull(formData.get("longitude")),
    latitude: numberOrNull(formData.get("latitude")),
    source: rawSource === "device_gps" || rawSource === "manual_pin" ? rawSource : null,
    accuracyM: numberOrNull(formData.get("accuracyM")),
    consentGiven: formData.get("locationConsent") === "on",
  });

  if (!pin.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(pin.error),
    };
  }

  const point =
    can(viewer, "view_exact_location") &&
    pin.data.longitude !== null &&
    pin.data.latitude !== null &&
    pin.data.source !== null
      ? {
          longitude: pin.data.longitude,
          latitude: pin.data.latitude,
          source: pin.data.source,
          // Only a device reading carries one; a pin or a typed pair does not,
          // and a plausible number beside a guess is worse than a blank.
          accuracyM: pin.data.source === "device_gps" ? pin.data.accuracyM : null,
        }
      : null;

  // Every record is verified on save — the office retired the draft/pending
  // review step, which was never built (see migration 044). The insert policy
  // accepts nothing else.
  const registrationStatus = "verified" as const;

  const created = await createOwnerRecord(input, registrationStatus, {
    actor: actorFrom(viewer),
    action: "owner.created",
    changes: diffFields(null, input as unknown as Record<string, unknown>, OWNER_AUDIT_FIELDS),
  });
  if (!created.ok) {
    /*
      The only failure a create can have here is a refusal — there is no row to
      be missing and no version to be stale. It reaches the person as a
      sentence rather than a constraint name, because "owners_contact_number_check"
      is not something a clerk at a barangay hall can act on.
    */
    return {
      status: "error",
      message: "That record could not be saved. Check the details and try again.",
    };
  }
  const owner = created.value;

  /*
    The point, written through the same audited path the capture panel uses —
    `write_household_location`, which stamps consent, records the entry in the
    same transaction, and redacts the coordinates out of it.

    A failure here does NOT fail the registration. The household is real and
    saved; losing the pin is a thing somebody can fix from the record in a few
    seconds, and throwing the whole form away would cost them every field they
    typed. It is reported rather than swallowed, which is why this returns
    instead of redirecting.
  */
  if (point) {
    const written = await setHouseholdLocation(
      owner.id,
      {
        longitude: point.longitude,
        latitude: point.latitude,
        accuracyM: point.accuracyM,
        source: point.source,
      },
      actorFrom(viewer),
    );

    if (!written.ok) {
      revalidatePath("/owners");
      revalidatePath("/");
      return {
        status: "error",
        message:
          "The household was registered, but its location could not be saved. Open the record and place the pin again.",
      };
    }
  }

  revalidatePath("/owners");
  revalidatePath("/");
  redirect(`/owners/${owner.id}`);
}

export async function updateOwner(
  ownerId: string,
  baseVersion: number,
  _prevState: FormState,
  formData: FormData,
): Promise<FormState> {
  const viewer = await getExplicitViewer();
  if (!viewer || !viewer.active) {
    return { status: "error", message: "Your session is not active. Sign in again." };
  }

  const existing = await getOwner(ownerId);
  if (!existing) {
    return { status: "error", message: "That owner record no longer exists." };
  }

  // A verified record is a clinical/administrative statement of fact. Amending
  // one needs the explicit capability, not just an edit button.
  if (!can(viewer, "edit_verified_records")) {
    return {
      status: "error",
      message: "This record is verified. You do not have permission to amend it.",
    };
  }

  const parsed = ownerInputSchema.safeParse(readOwnerForm(formData));
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const input = parsed.data;

  const result = await updateOwnerRecord(ownerId, baseVersion, input, {
    actor: actorFrom(viewer),
    action: "owner.updated",
    changes: diffFields(
      existing as unknown as Record<string, unknown>,
      input as unknown as Record<string, unknown>,
      OWNER_AUDIT_FIELDS,
    ),
  });

  if (!result.ok) {
    if (result.reason === "not_found") {
      return { status: "error", message: "That owner record no longer exists." };
    }
    if (result.reason === "refused") {
      return {
        status: "error",
        message: "That change could not be saved. Check the details and try again.",
      };
    }
    // Stale write. Refused, surfaced, never merged.
    return {
      status: "error",
      message:
        "Someone else changed this record while you were editing. Review their version before saving again.",
      conflict: { yourVersion: baseVersion, currentVersion: result.currentVersion },
    };
  }

  revalidatePath("/owners");
  revalidatePath(`/owners/${ownerId}`);
  redirect(`/owners/${ownerId}`);
}
