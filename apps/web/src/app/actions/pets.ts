"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { newId, store, updateWithVersion } from "@/lib/data/store";
import { can } from "@identipet/domain";
import { fieldErrorsFrom, petInputSchema, type FormState } from "@identipet/domain";
import { actorFrom, diffFields, record } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";
import type { Pet } from "@identipet/domain";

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

  // Referential integrity, which the database FK will enforce for real.
  const owner = store().owners.find((o) => o.id === input.ownerId && !o.archivedAt);
  if (!owner) {
    return {
      status: "error",
      message: "That owner record could not be found.",
      fieldErrors: { ownerId: ["Select an existing owner"] },
    };
  }

  const now = new Date().toISOString();

  const pet: Pet = {
    id: newId(),
    ownerId: input.ownerId,
    name: input.name,
    species: input.species,
    breed: input.breed,
    sex: input.sex,
    color: input.color,
    // Stored as a date only. Age is derived at read time, never persisted.
    birthDate: input.birthDate,
    distinguishingMarks: input.distinguishingMarks,
    photoPath: null,
    registrationStatus: can(viewer, "edit_verified_records") ? "pending" : "draft",
    createdAt: now,
    updatedAt: now,
    version: 1,
    archivedAt: null,
    archiveReason: null,
  };

  store().pets.push(pet);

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

  const existing = store().pets.find((p) => p.id === petId);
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

  const result = updateWithVersion(store().pets, petId, baseVersion, (current) => ({
    ...current,
    ownerId: input.ownerId,
    name: input.name,
    species: input.species,
    breed: input.breed,
    sex: input.sex,
    color: input.color,
    birthDate: input.birthDate,
    distinguishingMarks: input.distinguishingMarks,
    updatedAt: new Date().toISOString(),
  }));

  if (!result.ok) {
    if (result.reason === "not_found") {
      return { status: "error", message: "That pet record no longer exists." };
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
