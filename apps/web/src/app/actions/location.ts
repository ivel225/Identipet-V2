"use server";

import { revalidatePath } from "next/cache";
import { getOwner } from "@/lib/data/repository";
import { canViewExactLocation, setHouseholdLocation } from "@/lib/location/access";
import { actorFrom, record } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";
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

  const owner = await getOwner(ownerId);
  if (!owner || owner.archivedAt) {
    return { status: "error", message: "That owner record could not be found." };
  }

  // Capturing is a field task, so Field Personnel may do it — but only for a
  // household they are currently working with, which is the same entitlement
  // that governs reading the coordinates back.
  const mayCapture =
    can(viewer, "view_exact_location") ||
    (await canViewExactLocation(ownerId, {
      id: viewer.profile.id,
      role: viewer.role,
      active: viewer.active,
    }));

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

  /*
    Whether a point already existed, for the audit entry's sake — "captured"
    and "changed" are different events and an auditor cares which. Read
    BEFORE the write, and read as the existence bit rather than the
    coordinates, because the reason to know is the verb, not the value.
  */
  const previous = owner.hasHouseholdLocation;

  const written = await setHouseholdLocation(ownerId, {
    longitude: input.longitude,
    latitude: input.latitude,
    accuracyM: input.accuracyM,
    source: input.source,
  });

  if (!written.ok) {
    return {
      status: "error",
      message: "That location could not be saved. Try capturing it again.",
    };
  }

  /*
    Coordinates are NOT written to the audit trail — only that they changed.
    `view_audit_log` is a weaker bar than `view_exact_location`, so recording
    the values would route round the very gate that protects them.

    The previous SOURCE is not recorded either, and that is a narrowing from
    what this used to do. It read the old value out of the in-memory location
    map, which no longer exists in Supabase mode — the column is revoked, and
    an application that could read the old point to describe it could read the
    current one too. What an auditor needs is that a point was captured or
    changed, by whom, and when; the previous capture method is in the earlier
    audit entry for that household.
  */
  await record({
    actor: actorFrom(viewer),
    action: previous ? "location.updated" : "location.captured",
    entityTable: "owners",
    entityId: ownerId,
    changes: [
      { field: "householdLocation", before: previous ? "recorded" : null, after: "recorded" },
      { field: "locationSource", before: null, after: input.source },
      { field: "accuracyM", before: null, after: "recorded" },
    ],
  });

  revalidatePath(`/owners/${ownerId}`);
  revalidatePath("/owners");

  return {
    status: "success",
    message: previous
      ? "Household location updated. It needs verifying before it is treated as confirmed."
      : "Household location captured. It needs verifying before it is treated as confirmed.",
  };
}
