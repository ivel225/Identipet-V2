"use server";

import { revalidatePath } from "next/cache";
import { getPet, getVaccination } from "@/lib/data/repository";
import {
  createVaccination as createVaccinationRecord,
  correctVaccination as correctVaccinationRecord,
} from "@/lib/data/writes";
// Imported as recordAudit: `record` is already a local variable in this file.
import { actorFrom, diffFields, record as recordAudit } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";
import {
  can,
  fieldErrorsFrom,
  vaccinationCorrectionSchema,
  vaccinationInputSchema,
  type FormState,
} from "@identipet/domain";

/**
 * Vaccination records.
 *
 * The governing rule, from the project's data policy: soft archive and audited
 * corrections, never hard deletion and never a silent overwrite.
 *
 * So a correction does NOT edit the original row. It archives the original
 * with a stated reason and writes a NEW record carrying correctedFromId back
 * to it. The history stays legible: you can see what was recorded, what it was
 * changed to, and why. Overwriting would destroy exactly the evidence an audit
 * needs — and for a rabies vaccination that is not a paperwork problem.
 *
 * Authorization is re-checked inside every action. A Server Action is a
 * callable endpoint; rendering the form only for clinical staff is not a
 * control.
 */

function readForm(formData: FormData) {
  return {
    petId: String(formData.get("petId") ?? ""),
    vaccineName: String(formData.get("vaccineName") ?? ""),
    dateAdministered: String(formData.get("dateAdministered") ?? ""),
    nextDueDate: String(formData.get("nextDueDate") ?? ""),
    dose: String(formData.get("dose") ?? ""),
    manufacturer: String(formData.get("manufacturer") ?? ""),
    batchLot: String(formData.get("batchLot") ?? ""),
    administeredBy: String(formData.get("administeredBy") ?? ""),
    facility: String(formData.get("facility") ?? ""),
    notes: String(formData.get("notes") ?? ""),
  };
}

async function guard(): Promise<
  | { ok: true; viewer: NonNullable<Awaited<ReturnType<typeof getExplicitViewer>>> }
  | { ok: false; state: FormState }
> {
  /*
    getExplicitViewer, not getViewer.

    A Server Action is a POST endpoint. getViewer() falls back to administrator
    when no cookie is set — harmless while rendering a page for someone who has
    just arrived, and not harmless on something that mutates. Two API routes
    were found serving the whole register to anonymous callers for exactly this
    reason; actions are the same shape with writes attached.

    A real browser always has the cookie by the time it can submit anything:
    proxy.ts mints it on the navigation that delivered the form.
  */
  const viewer = await getExplicitViewer();

  if (!viewer || !viewer.active) {
    return {
      ok: false,
      state: { status: "error", message: "Your session is not active. Sign in again." },
    };
  }

  if (!can(viewer, "manage_vaccinations")) {
    return {
      ok: false,
      state: {
        status: "error",
        message: "You do not have permission to change vaccination records.",
      },
    };
  }

  return { ok: true, viewer };
}

export async function createVaccination(
  _prevState: FormState,
  formData: FormData,
): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const parsed = vaccinationInputSchema.safeParse(readForm(formData));
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const input = parsed.data;

  const pet = await getPet(input.petId);
  if (!pet || pet.archivedAt) {
    return { status: "error", message: "That pet record could not be found." };
  }

  const created = await createVaccinationRecord({
    petId: input.petId,
    vaccineName: input.vaccineName,
    // Non-null is guaranteed by the schema's refine; the cast documents that.
    dateAdministered: input.dateAdministered as string,
    nextDueDate: input.nextDueDate,
    dose: input.dose,
    manufacturer: input.manufacturer,
    batchLot: input.batchLot,
    administeredBy: input.administeredBy,
    facility: input.facility,
    notes: input.notes,
  });

  if (!created.ok) {
    return {
      status: "error",
      message: "That vaccination could not be recorded. Check the details and try again.",
    };
  }
  const record = created.value;

  await recordAudit({
    actor: actorFrom(allowed.viewer),
    action: "vaccination.created",
    entityTable: "vaccination_records",
    entityId: record.id,
    changes: diffFields(null, record as unknown as Record<string, unknown>, [
      "vaccineName",
      "dateAdministered",
      "nextDueDate",
      "dose",
      "manufacturer",
      "batchLot",
      "administeredBy",
      "facility",
      "notes",
    ]),
  });

  revalidatePath(`/pets/${input.petId}`);
  revalidatePath("/pets");

  return { status: "success", message: `${input.vaccineName} recorded.` };
}

/**
 * Corrects an existing record.
 *
 * Archives the original and writes a replacement linked back to it. Both rows
 * survive; nothing is edited in place.
 */
export async function correctVaccination(
  originalId: string,
  _prevState: FormState,
  formData: FormData,
): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const reasonParsed = vaccinationCorrectionSchema.safeParse({
    reason: String(formData.get("reason") ?? ""),
  });

  const parsed = vaccinationInputSchema.safeParse(readForm(formData));

  if (!reasonParsed.success || !parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: {
        ...(parsed.success ? {} : fieldErrorsFrom(parsed.error)),
        ...(reasonParsed.success ? {} : fieldErrorsFrom(reasonParsed.error)),
      },
    };
  }

  const input = parsed.data;

  /*
    Read the original BEFORE correcting it, for the audit diff.

    Afterwards it carries the archive timestamp and reason rather than the
    values that were replaced, so a diff taken then would describe the
    correction as changing nothing — which is exactly the entry an auditor
    would be looking for.
  */
  const original = await getVaccination(originalId);
  if (!original) {
    return { status: "error", message: "That vaccination record no longer exists." };
  }

  /*
    Archiving the original and inserting its replacement is ONE operation. The
    backend promises that: in PostgreSQL it is a single function so a failure
    between the two cannot leave a clinical record archived with no
    replacement, which would read as a vaccination that never happened.
  */
  const corrected = await correctVaccinationRecord(originalId, reasonParsed.data.reason, {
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
  });

  if (!corrected.ok) {
    if (corrected.reason === "not_found") {
      return { status: "error", message: "That vaccination record no longer exists." };
    }
    // Correcting a record that was already superseded would fork the history
    // into two competing chains. Point the user at the current one instead.
    return {
      status: "error",
      message: "This record has already been corrected. Correct the current record instead.",
    };
  }

  await recordAudit({
    actor: actorFrom(allowed.viewer),
    action: "vaccination.corrected",
    entityTable: "vaccination_records",
    entityId: original.id,
    reason: reasonParsed.data.reason,
    changes: diffFields(
      original as unknown as Record<string, unknown>,
      input as unknown as Record<string, unknown>,
      [
        "vaccineName",
        "dateAdministered",
        "nextDueDate",
        "dose",
        "manufacturer",
        "batchLot",
        "administeredBy",
        "facility",
        "notes",
      ],
    ),
  });

  revalidatePath(`/pets/${original.petId}`);

  return { status: "success", message: "Correction recorded. The original is retained." };
}
