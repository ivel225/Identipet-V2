"use server";

import { revalidatePath } from "next/cache";
import { store } from "@/lib/data/store";
import { actorFrom, record } from "@/lib/audit/record";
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

  const owner = store().owners.find((o) => o.id === ownerId);
  if (!owner) return { status: "error", message: "That owner record could not be found." };
  if (owner.archivedAt) return { status: "error", message: "That record is already archived." };

  // Referential integrity, mirroring `on delete restrict` on pets.owner_id.
  // An archived owner with live pets leaves those animals attached to a
  // household that no longer appears anywhere — findable by scan, but with no
  // reachable owner record.
  const livePets = store().pets.filter((p) => p.ownerId === ownerId && !p.archivedAt);
  if (livePets.length > 0) {
    return {
      status: "error",
      message: `This household still has ${livePets.length} registered ${
        livePets.length === 1 ? "animal" : "animals"
      }. Archive or reassign ${livePets.length === 1 ? "it" : "them"} first.`,
    };
  }

  owner.archivedAt = new Date().toISOString();
  owner.archiveReason = parsed.data.reason;
  owner.updatedAt = owner.archivedAt;
  owner.version += 1;

  await record({
    actor: actorFrom(allowed.viewer),
    action: "owner.archived",
    entityTable: "owners",
    entityId: ownerId,
    reason: parsed.data.reason,
    changes: [{ field: "archivedAt", before: null, after: "archived" }],
  });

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

  const owner = store().owners.find((o) => o.id === ownerId);
  if (!owner) return { status: "error", message: "That owner record could not be found." };
  if (!owner.archivedAt) return { status: "error", message: "That record is not archived." };

  const previousReason = owner.archiveReason;
  owner.archivedAt = null;
  owner.archiveReason = null;
  owner.updatedAt = new Date().toISOString();
  owner.version += 1;

  await record({
    actor: actorFrom(allowed.viewer),
    action: "owner.restored",
    entityTable: "owners",
    entityId: ownerId,
    reason: `Previously archived: ${previousReason ?? "no reason recorded"}`,
    changes: [{ field: "archivedAt", before: "archived", after: null }],
  });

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

  const pet = store().pets.find((p) => p.id === petId);
  if (!pet) return { status: "error", message: "That pet record could not be found." };
  if (pet.archivedAt) return { status: "error", message: "That record is already archived." };

  pet.archivedAt = new Date().toISOString();
  pet.archiveReason = parsed.data.reason;
  pet.updatedAt = pet.archivedAt;
  pet.version += 1;

  // A live tag on an archived animal would still resolve and open a record
  // nobody can find. Revoke it as part of the same action rather than leaving
  // it to be noticed later.
  const liveTag = store().tags.find(
    (t) => t.petId === petId && (t.status === "issued" || t.status === "active"),
  );
  if (liveTag) {
    liveTag.status = "revoked";
    liveTag.revokedAt = pet.archivedAt;
    liveTag.revokedReason = `Pet archived: ${parsed.data.reason}`;

    await record({
      actor: actorFrom(allowed.viewer),
      action: "tag.deactivated",
      entityTable: "nfc_tags",
      entityId: liveTag.id,
      reason: `Pet archived: ${parsed.data.reason}`,
      changes: [{ field: "status", before: "active", after: "revoked" }],
    });
  }

  await record({
    actor: actorFrom(allowed.viewer),
    action: "pet.archived",
    entityTable: "pets",
    entityId: petId,
    reason: parsed.data.reason,
    changes: [
      { field: "archivedAt", before: null, after: "archived" },
      { field: "activeTag", before: liveTag ? "revoked" : null, after: null },
    ],
  });

  revalidatePath("/pets");
  revalidatePath(`/pets/${petId}`);
  revalidatePath(`/owners/${pet.ownerId}`);

  return {
    status: "success",
    message: liveTag
      ? "Archived, and its collar tag deactivated so it no longer resolves."
      : "Archived. The record is retained and still referenced by its history.",
  };
}

export async function restorePet(petId: string): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const pet = store().pets.find((p) => p.id === petId);
  if (!pet) return { status: "error", message: "That pet record could not be found." };
  if (!pet.archivedAt) return { status: "error", message: "That record is not archived." };

  // Restoring into an archived household would recreate the orphan the archive
  // guard exists to prevent.
  const owner = store().owners.find((o) => o.id === pet.ownerId);
  if (owner?.archivedAt) {
    return {
      status: "error",
      message: "This animal's household is archived. Restore the household first.",
    };
  }

  const previousReason = pet.archiveReason;
  pet.archivedAt = null;
  pet.archiveReason = null;
  pet.updatedAt = new Date().toISOString();
  pet.version += 1;

  await record({
    actor: actorFrom(allowed.viewer),
    action: "pet.restored",
    entityTable: "pets",
    entityId: petId,
    reason: `Previously archived: ${previousReason ?? "no reason recorded"}`,
    changes: [{ field: "archivedAt", before: "archived", after: null }],
  });

  revalidatePath("/pets");
  revalidatePath(`/pets/${petId}`);

  return {
    status: "success",
    // Restoring does not un-revoke the tag: that collar may be on another
    // animal by now, so a new one must be issued deliberately.
    message: "Restored. Its previous collar tag stays revoked — issue a new one if needed.",
  };
}
