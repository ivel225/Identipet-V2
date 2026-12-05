"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getOwner, getPet, listUnassignedTags } from "@/lib/data/repository";
import {
  assignTagToPet,
  createPet as createPetRecord,
  updatePet as updatePetRecord,
} from "@/lib/data/writes";
import { REGISTRATION_FORBIDDEN_MESSAGE, can, parseTagLabel } from "@identipet/domain";
import { fieldErrorsFrom, petInputSchema, type FormState } from "@identipet/domain";
import { actorFrom, diffFields } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";

/** See the note in owners.ts — authorization is re-checked inside the action. */

function readPetForm(formData: FormData) {
  return {
    ownerId: String(formData.get("ownerId") ?? ""),
    name: String(formData.get("name") ?? ""),
    species: String(formData.get("species") ?? ""),
    breed: String(formData.get("breed") ?? ""),
    // No default: a missing choice fails validation with "Choose Male or Female."
    sex: String(formData.get("sex") ?? ""),
    color: String(formData.get("color") ?? ""),
    birthDate: String(formData.get("birthDate") ?? ""),
    distinguishingMarks: String(formData.get("distinguishingMarks") ?? ""),
  };
}

const PET_AUDIT_FIELDS = [
  "name",
  "species",
  "breed",
  "sex",
  "color",
  "birthDate",
  "distinguishingMarks",
  "ownerId",
] as const;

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

  if (!can(viewer, "register_records")) {
    return { status: "error", message: REGISTRATION_FORBIDDEN_MESSAGE };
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

  /*
    The optional collar tag from storage, checked BEFORE the animal exists: a
    tag that is no longer available is a field error on a form still holding
    everything typed, not an animal saved without the tag somebody chose.
  */
  const tagChoice = parseTagLabel(formData.get("tagLabel"));
  if (!tagChoice.ok) {
    return {
      status: "error",
      message: tagChoice.message,
      fieldErrors: { tagLabel: [tagChoice.message] },
    };
  }
  const tagLabel = tagChoice.label;
  if (tagLabel) {
    if (!can(viewer, "manage_tags")) {
      return {
        status: "error",
        message: "You do not have permission to manage collar tags.",
        fieldErrors: { tagLabel: ["Leave the collar tag empty"] },
      };
    }
    const available = await listUnassignedTags();
    if (!available.some((tag) => tag.label === tagLabel && tag.status === "active")) {
      return {
        status: "error",
        message: "That tag is no longer in storage.",
        fieldErrors: { tagLabel: ["Choose another tag, or leave it empty"] },
      };
    }
  }

  // Every record is verified on save — the office retired the draft/pending
  // review step, which was never built (see migration 044). The insert policy
  // accepts nothing else.
  const registrationStatus = "verified" as const;

  const created = await createPetRecord(input, registrationStatus, {
    actor: actorFrom(viewer),
    action: "pet.created",
    changes: diffFields(null, input as unknown as Record<string, unknown>, PET_AUDIT_FIELDS),
  });
  if (!created.ok) {
    return {
      status: "error",
      message: "That animal could not be saved. Check the details and try again.",
    };
  }
  const pet = created.value;

  if (tagLabel) {
    /*
      Its own audited step. Should it lose a race — the tag linked elsewhere
      between the check above and now — the animal is still registered, and its
      record offers "Link a tag", which is the honest place to try again.
    */
    await assignTagToPet(tagLabel, pet.id, {
      actor: actorFrom(viewer),
      action: "tag.assigned",
      changes: [
        { field: "petId", before: null, after: pet.id },
        { field: "label", before: tagLabel, after: tagLabel },
      ],
    });
    revalidatePath("/tags");
  }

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

  if (!can(viewer, "edit_verified_records")) {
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

  const result = await updatePetRecord(petId, baseVersion, input, {
    actor: actorFrom(viewer),
    action: "pet.updated",
    changes: diffFields(
      existing as unknown as Record<string, unknown>,
      input as unknown as Record<string, unknown>,
      PET_AUDIT_FIELDS,
    ),
  });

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

  revalidatePath("/pets");
  revalidatePath(`/pets/${petId}`);
  redirect(`/pets/${petId}`);
}
