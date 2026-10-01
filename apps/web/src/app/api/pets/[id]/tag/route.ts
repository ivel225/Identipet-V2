import { assignTagToPet } from "@/lib/data/writes";
import { actorFrom } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import { can, parseTagLabel } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/pets/:id/tag — link a stock tag to this animal by its printed ID.
 *
 * The console's "link a tag" on a pet record, for the field app. The device
 * could number and write a blank tag but never link one it had put in the bag
 * earlier, so the second half of the job needed a browser.
 *
 * The refusals are the console's, word for word: the database decides, and it
 * refuses a tag that was never scanned back, one already linked, one replaced
 * or deactivated, and an animal that already holds a live tag.
 */

export const dynamic = "force-dynamic";

const MESSAGES: Record<string, string> = {
  not_found: "No tag has that ID. Check the number printed on the tag.",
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

  const parsed = parseTagLabel(body.label);
  if (!parsed.ok) {
    return Response.json({ error: "invalid", message: parsed.message }, { status: 400 });
  }
  if (!parsed.label) {
    return Response.json(
      { error: "invalid", message: "Enter the ID printed on the tag, for example CDO-000001." },
      { status: 400 },
    );
  }

  const { id } = await context.params;

  const result = await assignTagToPet(parsed.label, id, {
    actor: actorFrom(viewer),
    action: "tag.assigned",
    changes: [
      { field: "petId", before: null, after: id },
      { field: "label", before: parsed.label, after: parsed.label },
    ],
  });

  if (result !== "linked") {
    return Response.json(
      { error: result, message: MESSAGES[result] ?? MESSAGES.not_found },
      { status: result === "pet_not_found" || result === "not_found" ? 404 : 422 },
    );
  }

  return Response.json(
    { label: parsed.label, message: `Tag ${parsed.label} linked.` },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
