"use client";

import Link from "next/link";
import { createPet, updatePet } from "@/app/actions/pets";
import { searchOwnerSuggestions } from "@/app/actions/owner-suggestions";
import { FormMessage, SelectField, TextAreaField, TextField } from "./fields";
import { ComboField } from "./combo-field";
import { useKeptFormAction } from "./use-kept-form-action";
import { PET_SEX_CHOICES, isPetSexChoice, petSexLabel } from "@identipet/domain";
import type { Owner, Pet } from "@identipet/domain";

const SPECIES = [
  { value: "dog", label: "Dog" },
  { value: "cat", label: "Cat" },
  { value: "other", label: "Other" },
];

// Male or Female only. A pet saved as "unknown" before this rule opens with
// nothing chosen, so saving it means picking one.
const SEX = PET_SEX_CHOICES.map((value) => ({ value, label: petSexLabel(value) }));

export function PetForm({
  pet,
  owners,
  defaultOwnerId,
  stockTagLabels = [],
}: {
  pet?: Pet;
  owners: Owner[];
  defaultOwnerId?: string;
  /** IDs of stock tags ready to link, offered when registering. Empty hides the field. */
  stockTagLabels?: string[];
}) {
  const isEdit = Boolean(pet);
  const action = pet ? updatePet.bind(null, pet.id, pet.version) : createPet;

  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(action, {
    warnOnLeave: true,
    timeSaves: true,
  });

  const errors = state.fieldErrors ?? {};

  return (
    <form ref={formRef} action={formAction} onSubmit={onSubmit} className="space-y-4" noValidate>
      <FormMessage status={state.status} message={state.message} />

      {state.conflict ? (
        <div
          data-leave-ok
          className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-sm"
        >
          <p className="font-medium">This record changed while you were editing</p>
          <p className="mt-1">
            You loaded version {state.conflict.yourVersion}; it is now version{" "}
            {state.conflict.currentVersion}. Nothing was overwritten.
          </p>
          <p className="mt-1">
            <Link href={`/pets/${pet?.id}`} className="underline">
              Open the current version
            </Link>{" "}
            and reapply your edit.
          </p>
        </div>
      ) : null}

      <fieldset className="space-y-4" disabled={pending}>
        <legend className="sr-only">Pet details</legend>

        <ComboField
          id="ownerId"
          name="ownerId"
          label="Owner"
          required
          placeholder="Type or choose the owner"
          defaultValue={pet?.ownerId ?? defaultOwnerId}
          options={owners.map((o) => ({ value: o.id, label: o.fullName }))}
          searchOptions={searchOwnerSuggestions}
          errors={errors.ownerId}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id="name"
            name="name"
            label="Pet name"
            required
            defaultValue={pet?.name}
            errors={errors.name}
            autoComplete="off"
          />
          <SelectField
            id="species"
            name="species"
            label="Species"
            required
            placeholder="Select a species"
            defaultValue={pet?.species}
            options={SPECIES}
            errors={errors.species}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <TextField
            id="breed"
            name="breed"
            label="Breed"
            hint="Aspin and Puspin are valid answers"
            defaultValue={pet?.breed}
            errors={errors.breed}
            autoComplete="off"
          />
          <SelectField
            id="sex"
            name="sex"
            label="Sex"
            required
            placeholder="Choose…"
            defaultValue={pet && isPetSexChoice(pet.sex) ? pet.sex : ""}
            options={SEX}
            errors={errors.sex}
          />
          <TextField
            id="color"
            name="color"
            label="Colour"
            defaultValue={pet?.color}
            errors={errors.color}
            autoComplete="off"
          />
        </div>

        <TextField
          id="birthDate"
          name="birthDate"
          label="Birth date"
          type="date"
          hint="Leave blank if unknown — age is calculated from this, never stored."
          defaultValue={pet?.birthDate}
          errors={errors.birthDate}
        />

        <TextAreaField
          id="distinguishingMarks"
          name="distinguishingMarks"
          label="Distinguishing marks"
          hint="Scars, notched ears, unusual colouring — whatever identifies this animal if its tag is missing."
          rows={4}
          defaultValue={pet?.distinguishingMarks}
          errors={errors.distinguishingMarks}
        />

        {/*
          A tag from storage, straight onto the new animal. Registration only:
          an existing animal links a tag from its own record, where its current
          tag is visible.
        */}
        {!isEdit && stockTagLabels.length > 0 ? (
          <SelectField
            id="tagLabel"
            name="tagLabel"
            label="Collar tag (optional)"
            placeholder="No tag yet"
            options={stockTagLabels.map((label) => ({ value: label, label }))}
            errors={errors.tagLabel}
          />
        ) : null}
      </fieldset>

      <p className="text-text-subtle text-xs">
        A collar tag can also be linked or issued from the pet&rsquo;s record after it exists.
      </p>

      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={pending}
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Saving…" : isEdit ? "Save changes" : "Register pet"}
        </button>
        <Link
          href={pet ? `/pets/${pet.id}` : "/pets"}
          className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium"
        >
          Cancel
        </Link>
      </div>
    </form>
  );
}
