import { getActiveTagForPet, getOwner, getPet } from "@/lib/data/repository";
import { deactivateTag, setArchiveState } from "@/lib/data/writes";
import { actorFrom } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import { archiveSchema, can, fieldErrorsFrom } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/pets/:id/archive — archive or restore an animal, from the device.
 *
 * Archiving is this project's substitute for deletion: the row stays, its
 * history keeps pointing at it, and it leaves every search.
 *
 * The reason is OPTIONAL, which this route does not get to decide — it is the
 * console's rule, argued out in `archiveSchema`: a clerk made to write
 * something to get past a form writes "duplicate" whether or not it is one,
 * and a trail full of that is less honest than one that says nobody gave a
 * reason. Blank is stored as NULL rather than as an invented phrase.
 *
 * Archiving also revokes any live collar tag, because a tag that still
 * resolves to a record nobody can find is the worse of the two states. That is
 * the console's behaviour too, down to the wording of the reason it records.
 */

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "edit_verified_records")) {
    return Response.json(
      { error: "forbidden", message: "You do not have permission to archive records." },
      { status: 403 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "invalid_json", message: "Request body must be JSON." },
      { status: 400 },
    );
  }

  const { id } = await context.params;
  const archive = body.archived !== false;

  const parsed = archiveSchema.safeParse({
    reason: typeof body.reason === "string" ? body.reason : "",
  });
  if (!parsed.success) {
    return Response.json(
      {
        error: "invalid",
        message: "Check the highlighted fields.",
        fieldErrors: fieldErrorsFrom(parsed.error),
      },
      { status: 400 },
    );
  }

  const pet = await getPet(id);
  if (!pet) {
    return Response.json(
      { error: "not_found", message: "That pet record could not be found." },
      { status: 404 },
    );
  }

  if (!archive) {
    if (!pet.archivedAt) {
      return Response.json(
        { error: "not_archived", message: "That record is not archived." },
        { status: 422 },
      );
    }

    /*
      Restoring into an archived household would recreate the orphan the
      household archive guard exists to prevent: an animal findable by scan
      whose household appears nowhere.
    */
    const owner = await getOwner(pet.ownerId);
    if (owner?.archivedAt) {
      return Response.json(
        {
          error: "owner_archived",
          message: "This animal's household is archived. Restore the household first.",
        },
        { status: 422 },
      );
    }

    const restored = await setArchiveState("pets", id, false, null, {
      actor: actorFrom(viewer),
      /*
        The restore CLEARS the reason, so the entry carries it: afterwards
        there is nothing left on the row to say why the animal was ever put
        away.
      */
      action: "pet.restored",
      reason: `Previously archived: ${pet.archiveReason ?? "no reason recorded"}`,
      changes: [{ field: "archivedAt", before: "archived", after: null }],
    });

    if (!restored.ok) {
      return Response.json(
        {
          error: restored.reason,
          message:
            restored.reason === "not_found"
              ? "That pet record could not be found."
              : "That record is not archived.",
        },
        { status: restored.reason === "not_found" ? 404 : 422 },
      );
    }

    return Response.json(
      { message: "Restored. The record appears in searches again." },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  }

  const archived = await setArchiveState("pets", id, true, parsed.data.reason, {
    actor: actorFrom(viewer),
    action: "pet.archived",
    reason: parsed.data.reason,
    changes: [{ field: "archivedAt", before: null, after: "archived" }],
  });

  if (!archived.ok) {
    return Response.json(
      {
        error: archived.reason,
        message:
          archived.reason === "not_found"
            ? "That pet record could not be found."
            : "That record is already archived.",
      },
      { status: archived.reason === "not_found" ? 404 : 422 },
    );
  }

  const liveTag = await getActiveTagForPet(id);
  let tagDeactivated = false;
  if (liveTag) {
    // "Pet archived" IS why the tag went inactive, recorded whether or not
    // anybody explained the archive itself — but never invented beyond that.
    const tagReason = parsed.data.reason ? `Pet archived: ${parsed.data.reason}` : "Pet archived";
    const outcome = await deactivateTag(liveTag.id, tagReason, {
      actor: actorFrom(viewer),
      action: "tag.deactivated",
      reason: tagReason,
      changes: [{ field: "status", before: "active", after: "revoked" }],
    });
    tagDeactivated = outcome.ok;
  }

  return Response.json(
    {
      message: tagDeactivated
        ? "Archived, and its collar tag deactivated so it no longer resolves."
        : "Archived. The record is retained and still referenced by its history.",
    },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
