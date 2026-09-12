"use server";

import { revalidatePath } from "next/cache";
import { getActiveTagForPet, getOwner, getPet, listPetsForOwner } from "@/lib/data/repository";
import { deactivateTag, setArchiveState } from "@/lib/data/writes";
import { actorFrom } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";
import { archiveSchema, can, fieldErrorsFrom, type FormState } from "@identipet/domain";

/**
 * Soft archive and restore.
 *
 * Archive, never delete. Audit entries, scan history, vaccination records and
 * tag history all reference these rows; removing one leaves a trail pointing at
 * nothing, which is worse than keeping a row that no longer appears in
 * searches.
 *
 * Requires `edit_verified_records`. Archiving is a heavier action than editing
 * a draft — it removes a household from every list at once — so it sits behind
 * the same permission as amending a verified record rather than being available
 * to anyone who can create one.
 */

async function guard(): Promise<
  | { ok: true; viewer: NonNullable<Awaited<ReturnType<typeof getExplicitViewer>>> }
  | { ok: false; state: FormState }
> {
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
    return { ok: false, state: { status: "error", message: "Your session is not active." } };
  }
  if (!can(viewer, "edit_verified_records")) {
    return {
      ok: false,
      state: {
        status: "error",
        message: "You do not have permission to archive records.",
      },
    };
  }
  return { ok: true, viewer };
}

function readReason(formData: FormData) {
  return archiveSchema.safeParse({ reason: String(formData.get("reason") ?? "") });
}

export async function archiveOwner(
  ownerId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const parsed = readReason(formData);
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  /*
    An archived owner with live pets leaves those animals attached to a
    household that no longer appears anywhere — findable by scan, but with no
    reachable owner record. For a rabies programme that is the one lookup that
    must not fail: somebody has been bitten, the collar resolves to the animal,
    and there is no household to contact.

    This said it was "mirroring `on delete restrict` on pets.owner_id". It was
    not: that constraint governs DELETE, and archiving is an UPDATE of
    `archived_at`, so it never fired and nothing in the schema stood behind
    this check. `archive_keeps_households_whole` is the trigger that now does —
    both directions, since restoring an animal into an archived household
    reaches the same state from the other side.

    This check stays, because it is what turns a constraint violation into a
    sentence naming how many animals are in the way. The trigger is what makes
    it true for a maintenance script that never reads this file.
  */
  const livePets = await listPetsForOwner(ownerId);
  if (livePets.length > 0) {
    return {
      status: "error",
      message: `This household still has ${livePets.length} registered ${
        livePets.length === 1 ? "animal" : "animals"
      }. Archive or reassign ${livePets.length === 1 ? "it" : "them"} first.`,
    };
  }

  /*
    The entry goes IN with the change. Checklist item 22 -- archiving is this
    project's substitute for deletion, so a record vanishing from every search
    with nothing saying who removed it is the event somebody would come looking
    for.
  */
  const archived = await setArchiveState("owners", ownerId, true, parsed.data.reason, {
    actor: actorFrom(allowed.viewer),
    action: "owner.archived",
    reason: parsed.data.reason,
    changes: [{ field: "archivedAt", before: null, after: "archived" }],
  });
  if (!archived.ok) {
    if (archived.reason === "not_found") {
      return { status: "error", message: "That owner record could not be found." };
    }
    return { status: "error", message: "That record is already archived." };
  }

  revalidatePath("/owners");
  revalidatePath(`/owners/${ownerId}`);

  return {
    status: "success",
    message: "Archived. The record is retained and still referenced by its history.",
  };
}

export async function restoreOwner(ownerId: string): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  // Read first for the audit entry, which records the reason the record HAD
  // been archived — the restore clears it, so afterwards there is nothing left
  // to say why it was ever put away.
  const owner = await getOwner(ownerId);
  const previousReason = owner?.archiveReason ?? null;

  const restored = await setArchiveState("owners", ownerId, false, null, {
    actor: actorFrom(allowed.viewer),
    action: "owner.restored",
    reason: `Previously archived: ${previousReason ?? "no reason recorded"}`,
    changes: [{ field: "archivedAt", before: "archived", after: null }],
  });
  if (!restored.ok) {
    if (restored.reason === "not_found") {
      return { status: "error", message: "That owner record could not be found." };
    }
    return { status: "error", message: "That record is not archived." };
  }

  revalidatePath("/owners");
  revalidatePath(`/owners/${ownerId}`);

  return { status: "success", message: "Restored. The record appears in searches again." };
}

export async function archivePet(
  petId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const parsed = readReason(formData);
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const pet = await getPet(petId);
  if (!pet) return { status: "error", message: "That pet record could not be found." };

  const archivedPet = await setArchiveState("pets", petId, true, parsed.data.reason, {
    actor: actorFrom(allowed.viewer),
    action: "pet.archived",
    reason: parsed.data.reason,
    changes: [{ field: "archivedAt", before: null, after: "archived" }],
  });
  if (!archivedPet.ok) {
    if (archivedPet.reason === "not_found") {
      return { status: "error", message: "That pet record could not be found." };
    }
    return { status: "error", message: "That record is already archived." };
  }

  // A live tag on an archived animal would still resolve and open a record
  // nobody can find. Revoke it as part of the same action rather than leaving
  // it to be noticed later.
  const liveTag = await getActiveTagForPet(petId);
  let tagDeactivated = false;
  if (liveTag) {
    /*
      "Pet archived" IS the reason the tag went inactive, so it is recorded
      whether or not somebody explained the archive itself. What is not done
      is inventing one: with no reason given the entry says "Pet archived" and
      stops there, rather than "Pet archived: null".
    */
    const tagReason = parsed.data.reason ? `Pet archived: ${parsed.data.reason}` : "Pet archived";
    const tagOutcome = await deactivateTag(liveTag.id, tagReason, {
      actor: actorFrom(allowed.viewer),
      action: "tag.deactivated",
      reason: tagReason,
      changes: [{ field: "status", before: "active", after: "revoked" }],
    });
    tagDeactivated = tagOutcome.ok;
  }

  revalidatePath("/pets");
  revalidatePath(`/pets/${petId}`);
  revalidatePath(`/owners/${pet.ownerId}`);

  return {
    status: "success",
    message: tagDeactivated
      ? "Archived, and its collar tag deactivated so it no longer resolves."
      : "Archived. The record is retained and still referenced by its history.",
  };
}

export async function restorePet(petId: string): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const pet = await getPet(petId);
  if (!pet) return { status: "error", message: "That pet record could not be found." };
  if (!pet.archivedAt) return { status: "error", message: "That record is not archived." };

  // Restoring into an archived household would recreate the orphan the archive
  // guard exists to prevent.
  const owner = await getOwner(pet.ownerId);
  if (owner?.archivedAt) {
    return {
      status: "error",
      message: "This animal's household is archived. Restore the household first.",
    };
  }

  const previousReason = pet.archiveReason;

  const restoredPet = await setArchiveState("pets", petId, false, null, {
    actor: actorFrom(allowed.viewer),
    action: "pet.restored",
    reason: `Previously archived: ${previousReason ?? "no reason recorded"}`,
    changes: [{ field: "archivedAt", before: "archived", after: null }],
  });
  if (!restoredPet.ok) {
    if (restoredPet.reason === "not_found") {
      return { status: "error", message: "That pet record could not be found." };
    }
    return { status: "error", message: "That record is not archived." };
  }

  revalidatePath("/pets");
  revalidatePath(`/pets/${petId}`);

  return {
    status: "success",
    // Restoring does not un-revoke the tag: that collar may be on another
    // animal by now, so a new one must be issued deliberately.
    message: "Restored. Its previous collar tag stays revoked — issue a new one if needed.",
  };
}
