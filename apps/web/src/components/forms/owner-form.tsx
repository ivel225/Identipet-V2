"use client";

import Link from "next/link";
import { createOwner, updateOwner } from "@/app/actions/owners";
import { FormMessage, TextField } from "./fields";
import { ComboField } from "./combo-field";
import { OwnerLocationField } from "./owner-location-field";
import { useKeptFormAction } from "./use-kept-form-action";
import type { Barangay, Owner } from "@identipet/domain";

export function OwnerForm({
  owner,
  barangays,
  canCaptureLocation = false,
}: {
  /** Absent when creating. */
  owner?: Owner;
  barangays: Barangay[];
  /*
    Whether to offer a pin while registering.

    Only on creation, and only for somebody entitled to exact locations. An
    edit has the record's own capture panel, which does more than this does —
    a device fix, typed coordinates, and the barangay outline to check against.
    And field personnel earn that entitlement per household through a scan, so
    for a household that does not exist yet there is nothing to earn it on: the
    write would be refused by the database after the form had promised
    otherwise.
  */
  canCaptureLocation?: boolean;
}) {
  const isEdit = Boolean(owner);

  // `bind` carries the id and the base version the user actually loaded, so a
  // concurrent edit is detected rather than silently overwritten. It survives
  // progressive enhancement, unlike a hidden input, and is not user-editable.
  const action = owner ? updateOwner.bind(null, owner.id, owner.version) : createOwner;

  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(action, {
    warnOnLeave: true,
    timeSaves: true,
  });

  const errors = state.fieldErrors ?? {};

  return (
    <form ref={formRef} action={formAction} onSubmit={onSubmit} className="space-y-4" noValidate>
      <FormMessage status={state.status} message={state.message} />

      {!isEdit && state.duplicates && state.duplicates.length > 0 ? (
        <div
          data-testid="duplicate-warning"
          className="border-warning/40 bg-warning-soft rounded-lg border p-3 text-sm"
        >
          <p className="text-warning font-medium">This household may already be registered</p>
          <p className="text-text-muted mt-1">
            A second record splits a household&apos;s animals between two. Open the existing one
            instead, or confirm this is a different household.
          </p>
          <ul className="mt-2 space-y-1">
            {state.duplicates.map((match) => (
              <li key={match.id}>
                <Link href={`/owners/${match.id}`} className="font-medium underline">
                  {match.name}
                </Link>
                {match.detail ? <span className="text-text-muted"> · {match.detail}</span> : null}
              </li>
            ))}
          </ul>
          <label className="mt-3 flex items-center gap-2">
            <input type="checkbox" name="notDuplicate" value="yes" className="size-5" />
            <span>Not the same household — save anyway</span>
          </label>
        </div>
      ) : null}

      {state.conflict ? (
        <div
          data-leave-ok
          className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-3 text-sm"
        >
          <p className="font-medium">This record changed while you were editing</p>
          <p className="mt-1">
            You loaded version {state.conflict.yourVersion}; it is now version{" "}
            {state.conflict.currentVersion}. Your changes were not saved and nothing was
            overwritten.
          </p>
          <p className="mt-1">
            <Link href={`/owners/${owner?.id}`} className="underline">
              Open the current version
            </Link>{" "}
            and reapply your edit.
          </p>
        </div>
      ) : null}

      <fieldset className="space-y-4" disabled={pending}>
        <legend className="sr-only">Owner details</legend>

        <div className="grid gap-4 sm:grid-cols-3">
          <TextField
            id="firstName"
            name="firstName"
            label="First name"
            required
            defaultValue={owner?.firstName}
            errors={errors.firstName}
            autoComplete="off"
          />
          <TextField
            id="middleName"
            name="middleName"
            label="Middle name"
            defaultValue={owner?.middleName}
            errors={errors.middleName}
            autoComplete="off"
          />
          <TextField
            id="lastName"
            name="lastName"
            label="Last name"
            required
            defaultValue={owner?.lastName}
            errors={errors.lastName}
            autoComplete="off"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id="contactNumber"
            name="contactNumber"
            label="Contact number"
            type="tel"
            hint="Include the country or area code, e.g. +63 917 555 0101"
            defaultValue={owner?.contactNumber}
            errors={errors.contactNumber}
            autoComplete="off"
          />
          <TextField
            id="email"
            name="email"
            label="Email"
            type="email"
            defaultValue={owner?.email}
            errors={errors.email}
            autoComplete="off"
          />
        </div>

        <TextField
          id="addressLine"
          name="addressLine"
          label="Street address"
          defaultValue={owner?.addressLine}
          errors={errors.addressLine}
          autoComplete="off"
        />

        <ComboField
          id="barangayId"
          name="barangayId"
          label="Barangay"
          placeholder="Type or choose a barangay"
          defaultValue={owner?.barangayId}
          options={barangays.map((b) => ({ value: b.id, label: b.name }))}
          errors={errors.barangayId}
        />
      </fieldset>

      {canCaptureLocation ? (
        <OwnerLocationField errors={errors} />
      ) : (
        <p className="text-text-subtle text-xs">
          Household location is captured separately, on the owner record, so that consent and
          accuracy can be recorded with it.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={pending}
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Saving…" : isEdit ? "Save changes" : "Register owner"}
        </button>
        <Link
          href={owner ? `/owners/${owner.id}` : "/owners"}
          className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium"
        >
          Cancel
        </Link>
      </div>
    </form>
  );
}
