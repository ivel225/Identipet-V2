import { getVaccination } from "@/lib/data/repository";
import { correctVaccination } from "@/lib/data/writes";
import { actorFrom, diffFields } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import {
  can,
  fieldErrorsFrom,
  vaccinationCorrectionSchema,
  vaccinationInputSchema,
} from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/vaccinations/:id/correction — correct a vaccination, from the device.
 *
 * A correction does NOT edit the original row. It archives the original with a
 * stated reason and writes a NEW record pointing back at it, in one operation,
 * so the history stays legible: what was recorded, what it was changed to, and
 * why. For a rabies vaccination an overwrite would destroy exactly the
 * evidence an audit needs.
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
      { error: "forbidden", message: "You do not have permission to change vaccination records." },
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

  /*
    Read the original BEFORE correcting it, for the audit diff. Afterwards it
    carries the archive timestamp rather than the values that were replaced, so
    a diff taken then would describe the correction as changing nothing.
  */
  const original = await getVaccination(id);
  if (!original) {
    return Response.json(
      { error: "not_found", message: "That vaccination record no longer exists." },
      { status: 404 },
    );
  }

  const reasonParsed = vaccinationCorrectionSchema.safeParse({ reason: text(body.reason) });
  const parsed = vaccinationInputSchema.safeParse({
    petId: original.petId,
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

  if (!reasonParsed.success || !parsed.success) {
    return Response.json(
      {
        error: "invalid",
        message: "Check the highlighted fields.",
        fieldErrors: {
          ...(parsed.success ? {} : fieldErrorsFrom(parsed.error)),
          ...(reasonParsed.success ? {} : fieldErrorsFrom(reasonParsed.error)),
        },
      },
      { status: 400 },
    );
  }

  const input = parsed.data;
  const writeInput = {
    petId: "",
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

  const corrected = await correctVaccination(id, reasonParsed.data.reason, writeInput, {
    actor: actorFrom(viewer),
    action: "vaccination.corrected",
    reason: reasonParsed.data.reason,
    changes: diffFields(
      original as unknown as Record<string, unknown>,
      writeInput as unknown as Record<string, unknown>,
      AUDIT_FIELDS,
    ),
  });

  if (!corrected.ok) {
    return Response.json(
      {
        error: corrected.reason,
        message:
          corrected.reason === "not_found"
            ? "That vaccination record no longer exists."
            : "That correction could not be saved. Check the details and try again.",
      },
      { status: corrected.reason === "not_found" ? 404 : 422 },
    );
  }

  return Response.json(
    { message: `${input.vaccineName} corrected. The original is kept and marked as corrected.` },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
