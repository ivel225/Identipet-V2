"use client";

import { useActionState, useEffect } from "react";
import { createVaccination, correctVaccination } from "@/app/actions/vaccinations";
import { FormMessage, TextAreaField, TextField } from "@/components/forms/fields";
import { IDLE_FORM_STATE, type FormState, type VaccinationRecord } from "@identipet/domain";

/**
 * Records a vaccination, or corrects an existing one.
 *
 * When `correcting` is supplied the fields are pre-filled from the original
 * and a mandatory reason is required. The action archives the original and
 * writes a replacement linked to it — the original row is never edited, so the
 * clinical history stays reconstructable.
 */
export function VaccinationForm({
  petId,
  correcting,
  onDone,
}: {
  petId: string;
  correcting?: VaccinationRecord;
  onDone?: () => void;
}) {
  const isCorrection = Boolean(correcting);

  const action = correcting ? correctVaccination.bind(null, correcting.id) : createVaccination;

  const [state, formAction, pending] = useActionState<FormState, FormData>(action, IDLE_FORM_STATE);

  const errors = state.fieldErrors ?? {};

  // Collapse the form once the server confirms.
  //
  // This MUST be an effect, not a render-phase call. Invoking the parent's
  // state setter during render re-triggers it on every subsequent render, so
  // the page never settles — the table shifts continuously and a tap on
  // "Correct" lands on whatever slid underneath. That reproduced as an
  // intercepted-click failure on the narrower mobile layout while desktop
  // happened to win the race.
  useEffect(() => {
    if (state.status === "success") onDone?.();
  }, [state.status, onDone]);

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <input type="hidden" name="petId" value={petId} />

      <FormMessage status={state.status} message={state.message} />

      {isCorrection ? (
        <div className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-sm">
          <p className="font-medium">Correcting an existing record</p>
          <p className="mt-1">
            The original is kept and marked as corrected. Both remain visible in the history.
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id={`vaccineName-${correcting?.id ?? "new"}`}
          name="vaccineName"
          label="Vaccine"
          required
          defaultValue={correcting?.vaccineName}
          errors={errors.vaccineName}
        />
        <TextField
          id={`dose-${correcting?.id ?? "new"}`}
          name="dose"
          label="Dose"
          defaultValue={correcting?.dose}
          errors={errors.dose}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id={`dateAdministered-${correcting?.id ?? "new"}`}
          name="dateAdministered"
          label="Date administered"
          type="date"
          required
          defaultValue={correcting?.dateAdministered}
          errors={errors.dateAdministered}
        />
        <TextField
          id={`nextDueDate-${correcting?.id ?? "new"}`}
          name="nextDueDate"
          label="Next due"
          type="date"
          hint="Leave blank if no booster is scheduled."
          defaultValue={correcting?.nextDueDate}
          errors={errors.nextDueDate}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id={`manufacturer-${correcting?.id ?? "new"}`}
          name="manufacturer"
          label="Manufacturer"
          defaultValue={correcting?.manufacturer}
          errors={errors.manufacturer}
        />
        <TextField
          id={`batchLot-${correcting?.id ?? "new"}`}
          name="batchLot"
          label="Batch / lot"
          hint="Needed to trace a recalled batch."
          defaultValue={correcting?.batchLot}
          errors={errors.batchLot}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id={`administeredBy-${correcting?.id ?? "new"}`}
          name="administeredBy"
          label="Administered by"
          defaultValue={correcting?.administeredBy}
          errors={errors.administeredBy}
        />
        <TextField
          id={`facility-${correcting?.id ?? "new"}`}
          name="facility"
          label="Facility"
          defaultValue={correcting?.facility}
          errors={errors.facility}
        />
      </div>

      <TextAreaField
        id={`notes-${correcting?.id ?? "new"}`}
        name="notes"
        label="Notes"
        rows={2}
        defaultValue={correcting?.notes}
        errors={errors.notes}
      />

      {isCorrection ? (
        <TextAreaField
          id={`reason-${correcting?.id}`}
          name="reason"
          label="Reason for the correction"
          hint="Required. This is what an audit reads to understand why a clinical record changed."
          rows={2}
          errors={errors.reason}
        />
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={pending}
          className="bg-primary text-primary-fg hover:bg-primary-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Saving…" : isCorrection ? "Record correction" : "Add vaccination"}
        </button>
      </div>
    </form>
  );
}
