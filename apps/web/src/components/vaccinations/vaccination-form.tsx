"use client";

import { useEffect, useMemo, useState } from "react";
import { useKeptFormAction } from "@/components/forms/use-kept-form-action";
import { createVaccination, correctVaccination } from "@/app/actions/vaccinations";
import { FormMessage, TextAreaField, TextField } from "@/components/forms/fields";
import {
  OTHER_VACCINE,
  proposeNextDueDate,
  vaccineByName,
  vaccinesFor,
  type PetSpecies,
  type VaccinationRecord,
} from "@identipet/domain";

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
  species,
  correcting,
  onDone,
}: {
  petId: string;
  species: PetSpecies;
  correcting?: VaccinationRecord;
  onDone?: () => void;
}) {
  const isCorrection = Boolean(correcting);

  const catalog = useMemo(() => vaccinesFor(species), [species]);

  /*
    A record being corrected may name a vaccine that is not in the catalog —
    either recorded free-hand originally, or listed for a different species
    before the pet's species was itself corrected. Falling back to "Other" with
    the original text preserved keeps the correction honest; silently blanking
    it would make the clinician retype what was already known.
  */
  const initial = correcting?.vaccineName ?? "";
  const initialMatch = initial ? vaccineByName(initial) : undefined;
  const initialInCatalog = initialMatch && catalog.some((v) => v.code === initialMatch.code);

  const [choice, setChoice] = useState<string>(
    initial ? (initialInCatalog ? initialMatch.code : OTHER_VACCINE) : "",
  );
  const [administered, setAdministered] = useState(correcting?.dateAdministered ?? "");
  const [nextDue, setNextDue] = useState(correcting?.nextDueDate ?? "");

  /*
    Whether the value currently in "Next due" was put there by us.

    The proposal is a convenience, and a convenience that overwrites a date a
    clinician typed is a defect. We only ever replace a value we ourselves
    proposed, so an edit — including deliberately clearing the field — survives
    any later change of vaccine or date.
  */
  const [proposedDue, setProposedDue] = useState<string | null>(correcting ? null : "");

  function repropose(nextChoice: string, nextAdministered: string) {
    if (nextDue !== proposedDue) return;

    const vaccine = catalog.find((v) => v.code === nextChoice);
    const value = proposeNextDueDate(nextAdministered, vaccine) ?? "";
    setProposedDue(value);
    setNextDue(value);
  }

  const action = correcting ? correctVaccination.bind(null, correcting.id) : createVaccination;

  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(action, {
    warnOnLeave: true,
    timeSaves: true,
  });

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
    <form ref={formRef} action={formAction} onSubmit={onSubmit} className="space-y-4" noValidate>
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
        <div>
          <label
            htmlFor={`vaccineChoice-${correcting?.id ?? "new"}`}
            className="mb-1 block text-sm font-medium"
          >
            Vaccine{" "}
            <span className="text-danger" aria-hidden="true">
              *
            </span>
          </label>
          <select
            id={`vaccineChoice-${correcting?.id ?? "new"}`}
            /*
              When "Other" is chosen this select stops being the submitted
              field and the free-text input below takes the name instead. Two
              inputs sharing a name would submit both values; disabling one
              would leave a control the clinician cannot change back.
            */
            name={choice === OTHER_VACCINE ? "vaccineChoice" : "vaccineName"}
            required
            value={choice}
            onChange={(event) => {
              setChoice(event.target.value);
              repropose(event.target.value, administered);
            }}
            aria-invalid={errors.vaccineName ? true : undefined}
            aria-describedby={
              errors.vaccineName ? `vaccineName-error-${correcting?.id ?? "new"}` : undefined
            }
            className="border-border-strong bg-surface-raised text-text min-h-11 w-full rounded-lg border px-3 text-sm"
          >
            <option value="" disabled>
              Select a vaccine
            </option>
            {catalog.map((vaccine) => (
              /*
                The catalog stores the NAME, not the code, because that is what
                every existing record and every export already contains.
              */
              <option key={vaccine.code} value={vaccine.code}>
                {vaccine.name}
              </option>
            ))}
            <option value={OTHER_VACCINE}>Other (type the name)</option>
          </select>
          {choice !== OTHER_VACCINE && choice !== "" ? (
            <input
              type="hidden"
              name="vaccineName"
              value={catalog.find((v) => v.code === choice)?.name ?? ""}
            />
          ) : null}
          {choice === OTHER_VACCINE ? (
            <div className="mt-2">
              <label
                htmlFor={`vaccineName-${correcting?.id ?? "new"}`}
                className="mb-1 block text-sm font-medium"
              >
                Vaccine name{" "}
                <span className="text-danger" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                id={`vaccineName-${correcting?.id ?? "new"}`}
                name="vaccineName"
                required
                aria-required
                defaultValue={initialInCatalog ? "" : initial}
                placeholder="Exactly what was administered"
                className="border-border-strong bg-surface-raised text-text min-h-11 w-full rounded-lg border px-3 text-sm"
              />
            </div>
          ) : null}

          {errors.vaccineName ? (
            <p
              id={`vaccineName-error-${correcting?.id ?? "new"}`}
              className="text-danger mt-1 text-xs"
            >
              {errors.vaccineName.join(" ")}
            </p>
          ) : null}
        </div>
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
          value={administered}
          onChange={(event) => {
            setAdministered(event.target.value);
            repropose(choice, event.target.value);
          }}
          errors={errors.dateAdministered}
        />
        <TextField
          id={`nextDueDate-${correcting?.id ?? "new"}`}
          name="nextDueDate"
          label="Next due"
          type="date"
          hint={
            nextDue && nextDue === proposedDue
              ? "Proposed from the routine schedule. Change it if the clinic decided otherwise."
              : "Leave blank if no booster is scheduled."
          }
          value={nextDue}
          onChange={(event) => setNextDue(event.target.value)}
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
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Saving…" : isCorrection ? "Record correction" : "Add vaccination"}
        </button>
      </div>
    </form>
  );
}
