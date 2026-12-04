import { findTagByTokenHash, getPet } from "@/lib/data/repository";
import { markTagVerified } from "@/lib/data/writes";
import { assignTagByIdToPet } from "@/lib/sync/tag-link";
import { actorFrom } from "@/lib/audit/record";
import { hashTagToken } from "@/lib/tags/token";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import { can, parseTagPayload, toTagPayload } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/tags/confirm — a stock tag was written and read back.
 *
 * This is the step that makes `active` mean something: a tag is live only once
 * a chip has been read carrying its code. The device sends the payload it just
 * READ, never a typed one — typing proves somebody has the code, not that a
 * collar carries it.
 *
 * `petId` is the animal chosen while writing, if any. It is linked here, after
 * the confirmation, so a choice made for one tag cannot land on another.
 */

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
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

  const payload = typeof body.payload === "string" ? body.payload : "";
  const parsed = parseTagPayload(toTagPayload(payload));
  if (!parsed.ok) {
    return Response.json({ error: "invalid", message: parsed.detail }, { status: 400 });
  }

  const tag = await findTagByTokenHash(hashTagToken(parsed.token));
  if (!tag || tag.petId !== null) {
    return Response.json(
      { error: "not_stock", message: "That is not an unlinked tag." },
      { status: 404 },
    );
  }

  const alreadyConfirmed = tag.status === "active";
  if (!alreadyConfirmed) {
    if (tag.status !== "issued") {
      return Response.json(
        { error: "inactive", message: "That tag has been replaced or deactivated." },
        { status: 422 },
      );
    }
    const verified = await markTagVerified(tag.id, {
      actor: actorFrom(viewer),
      action: "tag.verified",
      changes: [{ field: "status", before: "issued", after: "active" }],
    });
    if (!verified.ok) {
      return Response.json(
        { error: "failed", message: "That tag could not be confirmed. Scan it again." },
        { status: 422 },
      );
    }
  }

  const confirmed = alreadyConfirmed ? "This tag is confirmed." : "Written and confirmed.";
  const petId = typeof body.petId === "string" && body.petId.length > 0 ? body.petId : null;

  if (!petId || !tag.label) {
    return Response.json(
      { label: tag.label, linked: false, message: confirmed },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  }

  const pet = await getPet(petId);
  const linked = await assignTagByIdToPet(tag.id, petId, actorFrom(viewer));
  const finalLabel = linked.label ?? tag.label;

  if (linked.result === "unavailable") {
    return Response.json(
      {
        error: "unavailable",
        message: `${confirmed} Linking is temporarily unavailable. Try again.`,
        label: finalLabel,
        linked: false,
      },
      { status: 503 },
    );
  }

  if (linked.result !== "linked") {
    return Response.json(
      {
        error: linked.result,
        message: `${confirmed} It could not be linked to that animal — link it from the pet's record.`,
        label: finalLabel,
        linked: false,
      },
      { status: 422 },
    );
  }

  return Response.json(
    {
      label: finalLabel,
      linked: true,
      message: `${confirmed} Linked to ${pet?.name ?? "the animal"}.`,
    },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
