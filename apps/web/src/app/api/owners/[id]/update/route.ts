import { getOwner } from "@/lib/data/repository";
import { updateOwner } from "@/lib/data/writes";
import { actorFrom, diffFields } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import { can, fieldErrorsFrom, ownerInputSchema } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/owners/:id/update — amend a household's record from the field app.
 *
 * The console's edit form, for the device. Same two rules as the pet route: a
 * verified record needs `edit_verified_records`, and the write carries the
 * version it started from so a stale save is refused rather than merged.
 */

export const dynamic = "force-dynamic";

const AUDIT_FIELDS = [
  "firstName",
  "middleName",
  "lastName",
  "contactNumber",
  "email",
  "addressLine",
  "barangayId",
] as const;

const text = (value: unknown) => (typeof value === "string" ? value : "");

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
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
  const existing = await getOwner(id);
  if (!existing || existing.archivedAt) {
    return Response.json(
      { error: "not_found", message: "That owner record no longer exists." },
      { status: 404 },
    );
  }

  if (existing.registrationStatus === "verified" && !can(viewer, "edit_verified_records")) {
    return Response.json(
      {
        error: "forbidden",
        message: "This record is verified. You do not have permission to amend it.",
      },
      { status: 403 },
    );
  }

  const parsed = ownerInputSchema.safeParse({
    firstName: text(body.firstName),
    middleName: text(body.middleName),
    lastName: text(body.lastName),
    contactNumber: text(body.contactNumber),
    email: text(body.email),
    addressLine: text(body.addressLine),
    barangayId: text(body.barangayId),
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

  const baseVersion = Number(body.baseVersion);
  if (!Number.isInteger(baseVersion)) {
    return Response.json(
      { error: "invalid", message: "That edit is missing the version it started from." },
      { status: 400 },
    );
  }

  const input = parsed.data;
  const result = await updateOwner(id, baseVersion, input, {
    actor: actorFrom(viewer),
    action: "owner.updated",
    changes: diffFields(
      existing as unknown as Record<string, unknown>,
      input as unknown as Record<string, unknown>,
      AUDIT_FIELDS,
    ),
  });

  if (!result.ok) {
    if (result.reason === "not_found") {
      return Response.json(
        { error: "not_found", message: "That owner record no longer exists." },
        { status: 404 },
      );
    }
    if (result.reason === "refused") {
      return Response.json(
        { error: "refused", message: "That change could not be saved. Check the details." },
        { status: 422 },
      );
    }
    return Response.json(
      {
        error: "conflict",
        message:
          "Someone else changed this record while you were editing. Open it again before saving.",
        currentVersion: result.currentVersion,
      },
      { status: 409 },
    );
  }

  return Response.json(
    { message: "Household updated.", version: result.value.version },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
