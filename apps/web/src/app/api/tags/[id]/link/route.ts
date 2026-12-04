import { actorFrom } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import { assignTagByIdToPet } from "@/lib/sync/tag-link";
import { can } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/tags/:id/link — link a verified stock tag by its permanent tag ID.
 *
 * Delayed links from offline phones resolve by permanent ID rather than printed
 * label so renaming or reusing a label elsewhere never attaches the wrong
 * collar, and repeating the same link to the same pet is idempotent.
 */

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MESSAGES: Record<string, string> = {
  not_found: "No tag matches that ID.",
  already_linked: "That tag is already linked to another pet.",
  not_verified:
    "That tag has not been scanned back yet, so it may never have been written. Tap it on the Scan tab, then link it.",
  inactive: "That tag has been replaced or deactivated and cannot be linked.",
  pet_not_found: "That pet record could not be found.",
  pet_has_tag: "This pet already has a live tag. Replace or deactivate it first.",
};

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "manage_tags")) {
    return Response.json(
      { error: "forbidden", message: "You do not have permission to manage collar tags." },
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

  const petId = typeof body.petId === "string" ? body.petId.trim() : "";
  if (!UUID.test(petId)) {
    return Response.json(
      { error: "invalid", message: "Choose a valid animal record to link this tag to." },
      { status: 400 },
    );
  }

  const { id } = await context.params;
  if (!UUID.test(id)) {
    return Response.json({ error: "not_found", message: MESSAGES.not_found }, { status: 404 });
  }

  const { result, label } = await assignTagByIdToPet(id, petId, actorFrom(viewer));

  if (result === "unavailable") {
    return Response.json(
      {
        error: "unavailable",
        message:
          "The tag could not be linked right now. Try again when the connection is available.",
      },
      { status: 503 },
    );
  }

  if (result !== "linked") {
    return Response.json(
      { error: result, message: MESSAGES[result] ?? MESSAGES.not_found },
      { status: result === "pet_not_found" || result === "not_found" ? 404 : 422 },
    );
  }

  return Response.json(
    {
      tagId: id,
      label,
      message: label ? `Tag ${label} linked.` : "Tag linked.",
    },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
