import { getPet } from "@/lib/data/repository";
import { updatePet } from "@/lib/data/writes";
import { actorFrom, diffFields } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import { can, fieldErrorsFrom, petInputSchema } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/pets/:id/update — amend an animal's record from the field app.
 *
 * The console's edit form, for the device, with its two rules intact:
 *
 *   * a VERIFIED record needs `edit_verified_records`, because a verified
 *     record is an administrative statement of fact rather than a draft;
 *   * the write carries the version it started from, so a second person
 *     amending the same animal is refused and told to look, instead of
 *     silently overwriting the first.
 *
 * POST rather than PATCH only because the device's other writes are POSTs and
 * one shape is easier to get right than two.
 */

export const dynamic = "force-dynamic";

const AUDIT_FIELDS = [
  "name",
  "species",
  "breed",
  "sex",
  "color",
  "birthDate",
  "distinguishingMarks",
  "ownerId",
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
  const existing = await getPet(id);
  if (!existing || existing.archivedAt) {
    return Response.json(
      { error: "not_found", message: "That pet record no longer exists." },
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

  const parsed = petInputSchema.safeParse({
    ownerId: text(body.ownerId) || existing.ownerId,
    name: text(body.name),
    species: text(body.species),
    breed: text(body.breed),
    sex: text(body.sex),
    color: text(body.color),
    birthDate: text(body.birthDate),
    distinguishingMarks: text(body.distinguishingMarks),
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
  const result = await updatePet(id, baseVersion, input, {
    actor: actorFrom(viewer),
    action: "pet.updated",
    changes: diffFields(
      existing as unknown as Record<string, unknown>,
      input as unknown as Record<string, unknown>,
      AUDIT_FIELDS,
    ),
  });

  if (!result.ok) {
    if (result.reason === "not_found") {
      return Response.json(
        { error: "not_found", message: "That pet record no longer exists." },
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
    { message: `${input.name} updated.`, version: result.value.version },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
