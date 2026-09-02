"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { BARANGAYS } from "@/lib/data/fixtures";
import { newId, store, updateWithVersion } from "@/lib/data/store";
import { can } from "@identipet/domain";
import {
  fieldErrorsFrom,
  ownerInputSchema,
  type FormState,
  type OwnerInput,
} from "@identipet/domain";
import { actorFrom, diffFields, record } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";
import type { Owner } from "@identipet/domain";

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

function composeNames(input: OwnerInput) {
  const fullName = [input.firstName, input.middleName, input.lastName]
    .filter((part): part is string => Boolean(part))
    .join(" ");
  const barangay = BARANGAYS.find((b) => b.id === input.barangayId) ?? null;
  return { fullName, barangayName: barangay?.name ?? null };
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

  const parsed = ownerInputSchema.safeParse(readOwnerForm(formData));
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const input = parsed.data;
  const { fullName, barangayName } = composeNames(input);
  const now = new Date().toISOString();

  // Field personnel capture drafts. Staff who may amend verified records can
  // submit straight to pending. Nothing is created as `verified` — that is a
  // deliberate second step by a human.
  const registrationStatus = can(viewer, "edit_verified_records") ? "pending" : "draft";

  const owner: Owner = {
    id: newId(),
    firstName: input.firstName,
    middleName: input.middleName,
    lastName: input.lastName,
    fullName,
    contactNumber: input.contactNumber,
    email: input.email,
    addressLine: input.addressLine,
    barangayId: input.barangayId,
    barangayName,
    hasHouseholdLocation: false,
    locationSource: null,
    locationVerifiedAt: null,
    registrationStatus,
    createdAt: now,
    updatedAt: now,
    version: 1,
    archivedAt: null,
    archiveReason: null,
  };

  store().owners.push(owner);

  await record({
    actor: actorFrom(viewer),
    action: "owner.created",
    entityTable: "owners",
    entityId: owner.id,
    changes: diffFields(null, owner as unknown as Record<string, unknown>, [
      "firstName",
      "middleName",
      "lastName",
      "contactNumber",
      "email",
      "addressLine",
      "barangayId",
    ]),
  });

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

  const existing = store().owners.find((o) => o.id === ownerId);
  if (!existing) {
    return { status: "error", message: "That owner record no longer exists." };
  }

  // A verified record is a clinical/administrative statement of fact. Amending
  // one needs the explicit capability, not just an edit button.
  if (existing.registrationStatus === "verified" && !can(viewer, "edit_verified_records")) {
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
  const { fullName, barangayName } = composeNames(input);

  const result = updateWithVersion(store().owners, ownerId, baseVersion, (current) => ({
    ...current,
    firstName: input.firstName,
    middleName: input.middleName,
    lastName: input.lastName,
    fullName,
    contactNumber: input.contactNumber,
    email: input.email,
    addressLine: input.addressLine,
    barangayId: input.barangayId,
    barangayName,
    updatedAt: new Date().toISOString(),
  }));

  if (!result.ok) {
    if (result.reason === "not_found") {
      return { status: "error", message: "That owner record no longer exists." };
    }
    // Stale write. Refused, surfaced, never merged.
    return {
      status: "error",
      message:
        "Someone else changed this record while you were editing. Review their version before saving again.",
      conflict: { yourVersion: baseVersion, currentVersion: result.currentVersion },
    };
  }

  await record({
    actor: actorFrom(viewer),
    action: "owner.updated",
    entityTable: "owners",
    entityId: ownerId,
    changes: diffFields(
      existing as unknown as Record<string, unknown>,
      result.value as unknown as Record<string, unknown>,
      [
        "firstName",
        "middleName",
        "lastName",
        "contactNumber",
        "email",
        "addressLine",
        "barangayId",
      ],
    ),
  });

  revalidatePath("/owners");
  revalidatePath(`/owners/${ownerId}`);
  redirect(`/owners/${ownerId}`);
}
