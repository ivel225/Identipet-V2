import { revalidatePath } from "next/cache";
import { getPet } from "@/lib/data/repository";
import { createVaccination } from "@/lib/data/writes";
import { actorFrom, diffFields } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import { can, fieldErrorsFrom, vaccinationInputSchema } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/pets/:id/vaccinations — record a vaccination from the field app.
 *
 * The device counterpart of the console's "Add vaccination", and the same
 * rules: `manage_vaccinations`, the shared `vaccinationInputSchema`, the same
 * write, and the same audit entry. A new record only — corrections archive the
 * original and stay console work.
 */

export const dynamic = "force-dynamic";

const AUDIT_FIELDS = [
  "vaccineName",
  "dateAdministered",
  "nextDueDate",
  "dose",
  "manufacturer",
  "batchLot",
  "administeredBy",
  "facility",
  "notes",
] as const;

const text = (value: unknown) => (typeof value === "string" ? value : "");

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "manage_vaccinations")) {
    return Response.json(
      { error: "forbidden", message: "You do not have permission to record vaccinations." },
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

  const parsed = vaccinationInputSchema.safeParse({
    petId: id,
    vaccineName: text(body.vaccineName),
    dateAdministered: text(body.dateAdministered),
    nextDueDate: text(body.nextDueDate),
    dose: text(body.dose),
    manufacturer: text(body.manufacturer),
    batchLot: text(body.batchLot),
    administeredBy: text(body.administeredBy),
    facility: text(body.facility),
    notes: text(body.notes),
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

  const input = parsed.data;
  const pet = await getPet(input.petId);
  if (!pet || pet.archivedAt) {
    return Response.json(
      { error: "not_found", message: "That pet record could not be found." },
      { status: 404 },
    );
  }

  const writeInput = {
    petId: input.petId,
    vaccineName: input.vaccineName,
    dateAdministered: input.dateAdministered as string,
    nextDueDate: input.nextDueDate,
    dose: input.dose,
    manufacturer: input.manufacturer,
    batchLot: input.batchLot,
    administeredBy: input.administeredBy,
    facility: input.facility,
    notes: input.notes,
  };

  const created = await createVaccination(writeInput, {
    actor: actorFrom(viewer),
    action: "vaccination.created",
    changes: diffFields(null, writeInput as unknown as Record<string, unknown>, AUDIT_FIELDS),
  });

  if (!created.ok) {
    return Response.json(
      {
        error: "failed",
        message: "That vaccination could not be recorded. Check the details and try again.",
      },
      { status: 422 },
    );
  }

  revalidatePath(`/pets/${input.petId}`);
  revalidatePath("/pets");

  return Response.json(
    { message: `${input.vaccineName} recorded.` },
    { status: 201, headers: { "Cache-Control": "no-store, private" } },
  );
}
