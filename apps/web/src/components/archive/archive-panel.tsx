"use client";

import { useState, useTransition } from "react";
import { useKeptFormAction } from "@/components/forms/use-kept-form-action";
import { archiveOwner, archivePet, restoreOwner, restorePet } from "@/app/actions/archive";
import { FormMessage } from "@/components/forms/fields";
import { Card } from "@/components/ui/primitives";
import { IDLE_FORM_STATE, pilotDateOf, type FormState } from "@identipet/domain";

/**
 * Archive and restore.
 *
 * Deliberately not styled as a delete button. It is not one — the record is
 * kept, its history stays intact, and it can be brought back. Presenting it as
 * destruction would make people hesitate to use it correctly and panic when
 * they do.
 */
export function ArchivePanel({
  kind,
  id,
  name,
  archivedAt,
  archiveReason,
  canArchive,
}: {
  kind: "owner" | "pet";
  id: string;
  name: string;
  archivedAt: string | null;
  archiveReason: string | null;
  canArchive: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [restoring, startRestore] = useTransition();
  const [restoreState, setRestoreState] = useState<FormState>(IDLE_FORM_STATE);

  const action = kind === "owner" ? archiveOwner.bind(null, id) : archivePet.bind(null, id);
  const { state, formAction, pending, formRef, onSubmit } = useKeptFormAction(action);

  if (archivedAt) {
    return (
      <Card className="border-warning/40 mt-6">
        <h2 className="text-sm font-semibold">This record is archived</h2>
        <p className="text-text-muted mt-1 text-sm">
          Archived {pilotDateOf(archivedAt) ?? archivedAt}. It does not appear in searches, but it
          is retained and still referenced by its scan and audit history.
        </p>
        {archiveReason ? (
          <p className="mt-1 text-sm">
            <span className="text-text-subtle">Reason: </span>
            {archiveReason}
          </p>
        ) : null}

        {/*
          Both messages render here. On success the component switches to this
          branch, so a message left only in the other one is discarded — and
          the archive result carries something worth reading: whether a live
          collar tag was deactivated as part of the same action.
        */}
        <FormMessage status={state.status} message={state.message} />
        <FormMessage status={restoreState.status} message={restoreState.message} />

        {canArchive ? (
          <button
            type="button"
            disabled={restoring}
            onClick={() =>
              startRestore(async () => {
                setRestoreState(kind === "owner" ? await restoreOwner(id) : await restorePet(id));
              })
            }
            className="border-border-strong hover:bg-surface-sunken mt-3 inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium disabled:opacity-60"
          >
            {restoring ? "Restoring…" : "Restore"}
          </button>
        ) : null}
      </Card>
    );
  }

  if (!canArchive) return null;

  /*
    A hairline above, and only here.

    The trigger is one bordered button sitting under a stack of cards, so
    without a rule the page stopped rather than ended — the control read as
    something left behind rather than as the last thing on the record. The rule
    is `--border`, the decorative token, because it separates regions; it is
    not a control boundary and must not borrow that weight.

    Still no heading, and no danger styling. Archiving is not deletion: the
    record is kept, its history stays intact, and it can be brought back.
    Dressing it in red would make people hesitate to use it correctly and panic
    when they do.
  */
  return (
    <section aria-labelledby="archive" className="border-border-base mt-8 border-t pt-6">
      <h2 id="archive" className="sr-only">
        Archive
      </h2>

      <FormMessage status={restoreState.status} message={restoreState.message} />

      {open ? (
        <Card className="border-warning/40">
          <h3 className="text-sm font-semibold">Archive {name}</h3>
          <p className="text-text-muted mt-1 text-sm">
            The record stops appearing in searches. It is <strong>not deleted</strong> — its
            vaccination, tag and scan history all reference it, and it can be restored.
            {kind === "pet" ? " Any live collar tag is deactivated at the same time." : ""}
          </p>

          <form ref={formRef} action={formAction} onSubmit={onSubmit} className="mt-3 space-y-3">
            <FormMessage status={state.status} message={state.message} />

            <div>
              <label htmlFor={`archive-reason-${id}`} className="mb-1 block text-sm font-medium">
                Reason <span className="text-text-subtle font-normal">(optional)</span>
              </label>
              <textarea
                id={`archive-reason-${id}`}
                name="reason"
                rows={2}
                aria-invalid={state.fieldErrors?.reason ? true : undefined}
                className="border-border-strong bg-surface-raised w-full rounded-lg border p-3 text-sm"
              />
              {state.fieldErrors?.reason ? (
                <p className="text-danger mt-1 text-xs">{state.fieldErrors.reason.join(" ")}</p>
              ) : null}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={pending}
                className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium disabled:opacity-60"
              >
                {pending ? "Archiving…" : "Archive"}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium"
              >
                Cancel
              </button>
            </div>
          </form>
        </Card>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="border-border-strong hover:bg-surface-sunken text-text-muted inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium"
        >
          Archive this {kind}
        </button>
      )}
    </section>
  );
}
