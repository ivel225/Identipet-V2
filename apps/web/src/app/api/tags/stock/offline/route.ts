import { revalidatePath } from "next/cache";
import { registerOfflineTag } from "@/lib/data/writes";
import { actorFrom } from "@/lib/audit/record";
import { hashTagToken } from "@/lib/tags/token";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import {
  REGISTRATION_FORBIDDEN_MESSAGE,
  can,
  parseTagLabel,
  parseTagPayload,
  toTagPayload,
} from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/tags/stock/offline — a blank tag numbered on a phone with no signal.
 *
 * The phone generated the chip code, proposed an ID, wrote the chip and (if
 * `confirmed`) read it back, all offline. This registers it as stock, the same
 * kind of tag `POST /api/tags/stock` numbers online, with one difference: the
 * ID was proposed by the phone, and is kept only if no tag has it.
 *
 * First to sync wins. A phone whose proposed ID another phone synced first is
 * given the next free number, and told (`renumbered`) so it can tell its user
 * to write the new ID on that tag. The chip is not involved — the ID was never
 * on it — so the tag scans exactly as it would have.
 *
 * Safe to retry: `operationId` is the phone's id for this numbering, and the
 * same id with the same chip returns the tag the first attempt made (200,
 * `replayed`) instead of a second one. The same id with a different chip is a
 * client fault and refused (409).
 *
 * The payload is hashed here and never stored, logged or returned. Offline
 * numbering requires both `register_records` and `manage_tags`.
 */

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "register_records")) {
    return Response.json(
      { error: "forbidden", message: REGISTRATION_FORBIDDEN_MESSAGE },
      { status: 403 },
    );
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

  const operationId = typeof body.operationId === "string" ? body.operationId : "";
  if (!UUID.test(operationId)) {
    return Response.json(
      { error: "invalid", message: "An offline numbering needs its operation id." },
      { status: 400 },
    );
  }

  const parsed = parseTagPayload(
    toTagPayload(typeof body.payload === "string" ? body.payload : ""),
  );
  if (!parsed.ok) {
    return Response.json({ error: "invalid", message: parsed.detail }, { status: 400 });
  }

  // A malformed ID is refused rather than silently renumbered: the phone checks
  // the same rule before it queues, so one arriving here is a client fault.
  const label = parseTagLabel(body.proposedLabel);
  if (!label.ok || label.label === null) {
    return Response.json(
      { error: "invalid", message: label.ok ? "The tag needs an ID." : label.message },
      { status: 400 },
    );
  }

  const confirmed = body.confirmed === true;

  /*
    A thrown error is the database being unreachable or slow, not an answer
    about this tag: 503, which the phone retries on its next sync. Only a 409
    is final.
  */
  let outcome: Awaited<ReturnType<typeof registerOfflineTag>>;
  try {
    outcome = await registerOfflineTag(
      {
        clientOperationId: operationId,
        tokenHash: hashTagToken(parsed.token),
        proposedLabel: label.label,
        confirmed,
      },
      {
        actor: actorFrom(viewer),
        action: "tag.issued_offline",
        changes: [{ field: "status", before: null, after: confirmed ? "active" : "issued" }],
      },
    );
  } catch {
    return Response.json(
      { error: "unavailable", message: "The register could not be reached. It will try again." },
      { status: 503 },
    );
  }

  if (!outcome.ok) {
    if (outcome.reason === "refused" && outcome.code === "forbidden") {
      return Response.json({ error: "forbidden", message: outcome.message }, { status: 403 });
    }
    const message =
      outcome.reason === "refused" ? outcome.message : "That tag could not be registered.";
    return Response.json({ error: "conflict", message }, { status: 409 });
  }

  const { tagId, label: finalLabel, renumbered, replayed, status } = outcome.value;
  if (!replayed) revalidatePath("/tags");

  return Response.json(
    {
      operationId,
      tagId,
      proposedLabel: label.label,
      label: finalLabel,
      renumbered,
      replayed,
      status,
      message: renumbered
        ? `${label.label} was already taken, so this tag is ${finalLabel}. Write ${finalLabel} on the tag.`
        : `${finalLabel} is registered.`,
    },
    { status: replayed ? 200 : 201, headers: { "Cache-Control": "no-store, private" } },
  );
}
