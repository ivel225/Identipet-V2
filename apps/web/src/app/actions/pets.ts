"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getOwner, getPet } from "@/lib/data/repository";
import { createPet as createPetRecord, updatePet as updatePetRecord } from "@/lib/data/writes";
import { can } from "@identipet/domain";
import { fieldErrorsFrom, petInputSchema, type FormState } from "@identipet/domain";
import { actorFrom, diffFields, record } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";

/** See the note in owners.ts — authorization is re-checked inside the action. */

function readPetForm(formData: FormData) {
  return {
    ownerId: String(formData.get("ownerId") ?? ""),
    name: String(formData.get("name") ?? ""),
    species: String(formData.get("species") ?? ""),
    breed: String(formData.get("breed") ?? ""),
    sex: String(formData.get("sex") ?? "unknown"),
    color: String(formData.get("color") ?? ""),
    birthDate: String(formData.get("birthDate") ?? ""),
    distinguishingMarks: String(formData.get("distinguishingMarks") ?? ""),
  };
}

export async function createPet(_prevState: FormState, formData: FormData): Promise<FormState> {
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

  const parsed = petInputSchema.safeParse(readPetForm(formData));
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const input = parsed.data;

  /*
    Referential integrity, checked here for the MESSAGE and enforced by the
    foreign key for real. The check is what puts "Select an existing owner"
    against the right field; the constraint is what makes it true even when a
    request arrives from something that is not this form.
  */
  const owner = await getOwner(input.ownerId);
  if (!owner || owner.archivedAt) {
    return {
      status: "error",
      message: "That owner record could not be found.",
      fieldErrors: { ownerId: ["Select an existing owner"] },
    };
  }

  // Field personnel capture drafts; staff who may amend verified records
  // submit straight to pending. Nothing is created `verified`.
  const registrationStatus = can(viewer, "edit_verified_records") ? "pending" : "draft";

  const created = await createPetRecord(input, registrationStatus);
  if (!created.ok) {
    return {
      status: "error",
      message: "That animal could not be saved. Check the details and try again.",
    };
  }
  const pet = created.value;

  await record({
    actor: actorFrom(viewer),
    action: "pet.created",
    entityTable: "pets",
    entityId: pet.id,
    changes: diffFields(null, pet as unknown as Record<string, unknown>, [
      "name",
      "species",
      "breed",
      "sex",
      "color",
      "birthDate",
      "distinguishingMarks",
      "ownerId",
    ]),
  });

  revalidatePath("/pets");
  revalidatePath(`/owners/${owner.id}`);
  revalidatePath("/");
  redirect(`/pets/${pet.id}`);
}

export async function updatePet(
  petId: string,
  baseVersion: number,
  _prevState: FormState,
  formData: FormData,
): Promise<FormState> {
  const viewer = await getExplicitViewer();
  if (!viewer || !viewer.active) {
    return { status: "error", message: "Your session is not active. Sign in again." };
  }

  const existing = await getPet(petId);
  if (!existing) {
    return { status: "error", message: "That pet record no longer exists." };
  }

  if (existing.registrationStatus === "verified" && !can(viewer, "edit_verified_records")) {
    return {
      status: "error",
      message: "This record is verified. You do not have permission to amend it.",
    };
  }

  const parsed = petInputSchema.safeParse(readPetForm(formData));
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const input = parsed.data;

  const result = await updatePetRecord(petId, baseVersion, input);

  if (!result.ok) {
    if (result.reason === "not_found") {
      return { status: "error", message: "That pet record no longer exists." };
    }
    if (result.reason === "refused") {
      return {
        status: "error",
        message: "That change could not be saved. Check the details and try again.",
      };
    }
    return {
      status: "error",
      message:
        "Someone else changed this record while you were editing. Review their version before saving again.",
      conflict: { yourVersion: baseVersion, currentVersion: result.currentVersion },
    };
  }

  await record({
    actor: actorFrom(viewer),
    action: "pet.updated",
    entityTable: "pets",
    entityId: petId,
    changes: diffFields(
      existing as unknown as Record<string, unknown>,
      result.value as unknown as Record<string, unknown>,
      ["name", "species", "breed", "sex", "color", "birthDate", "distinguishingMarks", "ownerId"],
    ),
  });

  revalidatePath("/pets");
  revalidatePath(`/pets/${petId}`);
  redirect(`/pets/${petId}`);
}
