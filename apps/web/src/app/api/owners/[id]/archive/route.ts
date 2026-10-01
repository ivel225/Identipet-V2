import { getOwner, listPetsForOwner } from "@/lib/data/repository";
import { setArchiveState } from "@/lib/data/writes";
import { actorFrom } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import { archiveSchema, can, fieldErrorsFrom } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/owners/:id/archive — archive or restore a household, from the device.
 *
 * A household with live animals may not be archived. Those animals would stay
 * findable by scan while their household appeared nowhere — and for a rabies
 * programme that is the one lookup that must not fail: somebody has been
 * bitten, the collar resolves, and there is no household to contact. The
 * database enforces it too; this check is what turns the refusal into a
 * sentence naming how many animals are in the way.
 *
 * The reason is optional, as it is in the console. See the pet route for why.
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

  const owner = await getOwner(id);
  if (!owner) {
    return Response.json(
      { error: "not_found", message: "That owner record could not be found." },
      { status: 404 },
    );
  }

  if (!archive) {
    const restored = await setArchiveState("owners", id, false, null, {
      actor: actorFrom(viewer),
      action: "owner.restored",
      reason: `Previously archived: ${owner.archiveReason ?? "no reason recorded"}`,
      changes: [{ field: "archivedAt", before: "archived", after: null }],
    });

    if (!restored.ok) {
      return Response.json(
        {
          error: restored.reason,
          message:
            restored.reason === "not_found"
              ? "That owner record could not be found."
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

  const livePets = await listPetsForOwner(id);
  if (livePets.length > 0) {
    return Response.json(
      {
        error: "has_pets",
        message: `This household still has ${livePets.length} registered ${
          livePets.length === 1 ? "animal" : "animals"
        }. Archive or reassign ${livePets.length === 1 ? "it" : "them"} first.`,
      },
      { status: 422 },
    );
  }

  const archived = await setArchiveState("owners", id, true, parsed.data.reason, {
    actor: actorFrom(viewer),
    action: "owner.archived",
    reason: parsed.data.reason,
    changes: [{ field: "archivedAt", before: null, after: "archived" }],
  });

  if (!archived.ok) {
    return Response.json(
      {
        error: archived.reason,
        message:
          archived.reason === "not_found"
            ? "That owner record could not be found."
            : "That record is already archived.",
      },
      { status: archived.reason === "not_found" ? 404 : 422 },
    );
  }

  return Response.json(
    { message: "Archived. The record is retained and still referenced by its history." },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
