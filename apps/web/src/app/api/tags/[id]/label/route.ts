import { getTag } from "@/lib/data/repository";
import { renameTagLabel } from "@/lib/data/writes";
import { actorFrom } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import { can, parseTagLabel } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * PATCH /api/tags/:id/label — change the ID printed on a tag.
 *
 * The console's tag-ID editor, for the field app. The chip is NOT touched: the
 * ID was never written to it, so a rename needs no rewrite and no fresh
 * read-back. Normalised by the shared rule, so cdo-000001 and CDO-000001 are
 * one tag.
 */

export const dynamic = "force-dynamic";

const MESSAGES: Record<string, string> = {
  not_found: "No tag has that ID.",
  taken: "Another tag already has that ID.",
  inactive: "That tag has been replaced or deactivated, so its ID cannot change.",
};

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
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
      { error: "invalid", message: "Enter the new ID, for example CDO-000042." },
      { status: 400 },
    );
  }

  const { id } = await context.params;
  const tag = await getTag(id);
  if (!tag) {
    return Response.json({ error: "not_found", message: MESSAGES.not_found }, { status: 404 });
  }

  const result = await renameTagLabel(id, parsed.label, {
    actor: actorFrom(viewer),
    action: "tag.label_changed",
    changes: [{ field: "label", before: tag.label, after: parsed.label }],
  });

  if (result === "renamed" || result === "unchanged") {
    return Response.json(
      {
        label: parsed.label,
        message: result === "renamed" ? `ID changed to ${parsed.label}.` : "The ID is unchanged.",
      },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  }

  return Response.json(
    { error: result, message: MESSAGES[result] ?? MESSAGES.not_found },
    { status: result === "taken" ? 409 : 422 },
  );
}
