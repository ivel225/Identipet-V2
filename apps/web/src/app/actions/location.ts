"use server";

import { revalidatePath } from "next/cache";
import { store } from "@/lib/data/store";
import { canViewExactLocation } from "@/lib/location/access";
import { getViewer } from "@/lib/session/viewer";
import { can, fieldErrorsFrom, householdLocationSchema, type FormState } from "@identipet/domain";

/**
 * Capturing a household's registered location.
 *
 * Note what is being recorded: where the OWNER's household is, for the
 * registration record. It is not, and must never become, a pet's live
 * position — the system does not track animals.
 *
 * Three rules the database also enforces:
 *   * Longitude first, latitude second, both range-checked.
 *   * Consent is mandatory. A point with no recorded consent cannot be stored.
 *   * The change is audited, because moving a household on a map is a
 *     meaningful edit to a person's record, not a cosmetic one.
 */

function readForm(formData: FormData) {
  const num = (key: string) => {
    const raw = formData.get(key);
    if (typeof raw !== "string" || raw.trim() === "") return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : NaN;
  };

  return {
    longitude: num("longitude"),
    latitude: num("latitude"),
    accuracyM: num("accuracyM"),
    source: String(formData.get("source") ?? ""),
    consentGiven: formData.get("consentGiven") === "on" || formData.get("consentGiven") === "true",
  };
}

export async function captureHouseholdLocation(
  ownerId: string,
  _prevState: FormState,
  formData: FormData,
): Promise<FormState> {
  const viewer = await getViewer();

  if (!viewer || !viewer.active) {
    return { status: "error", message: "Your session is not active. Sign in again." };
  }

  const owner = store().owners.find((o) => o.id === ownerId && !o.archivedAt);
  if (!owner) {
    return { status: "error", message: "That owner record could not be found." };
  }

  // Capturing is a field task, so Field Personnel may do it — but only for a
  // household they are currently working with, which is the same entitlement
  // that governs reading the coordinates back.
  const mayCapture =
    can(viewer, "view_exact_location") ||
    canViewExactLocation(ownerId, {
      id: viewer.profile.id,
      role: viewer.role,
      active: viewer.active,
    });

  if (!mayCapture) {
    return {
      status: "error",
      message:
        "You can capture a location for this household only after a valid scan of one of their pets.",
    };
  }

  const parsed = householdLocationSchema.safeParse(readForm(formData));
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const input = parsed.data;
  const now = new Date().toISOString();
  const previous = store().householdLocations.get(ownerId) ?? null;

  store().householdLocations.set(ownerId, {
    longitude: input.longitude,
    latitude: input.latitude,
    accuracyM: input.accuracyM,
    source: input.source,
    consentAt: now,
    // Capturing is not verifying. A separate step by someone with the
    // capability confirms the point is right.
    verifiedAt: null,
  });

  owner.hasHouseholdLocation = true;
  owner.locationSource = input.source;
  owner.locationVerifiedAt = null;
  owner.updatedAt = now;
  owner.version += 1;

  // TODO(Chunk 20): write an audit_event carrying the before/after coordinates.
  // The shape is settled — record_audit() exists in migration 001 — but there
  // is no audit sink until the database is attached.
  void previous;

  revalidatePath(`/owners/${ownerId}`);
  revalidatePath("/owners");

  return {
    status: "success",
    message: previous
      ? "Household location updated. It needs verifying before it is treated as confirmed."
      : "Household location captured. It needs verifying before it is treated as confirmed.",
  };
}
