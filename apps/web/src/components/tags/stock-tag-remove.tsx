"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { removeStockTag } from "@/app/actions/tags";

/**
 * Taking a tag out of storage.
 *
 * Not a delete, and it says so. The brief rules out hard deletion — "soft
 * archive/deactivate and audited corrections" — and a tag is exactly the kind
 * of record that has to stay explainable: its code may still be on a chip in a
 * drawer, and a scan of it should say "deactivated" rather than "never heard
 * of it". So removal deactivates the tag, the audit trail keeps it, and it can
 * never be linked to an animal afterwards.
 *
 * The reason is optional, and is now genuinely absent when it is left empty.
 * It used to be stored as the sentence "no reason given", because the database
 * refused a deactivated tag without one; migration 041 dropped that, so the
 * trail records nothing rather than a phrase indistinguishable from one a
 * clerk typed.
 */
export function StockTagRemove({ tagId, label }: { tagId: string; label: string | null }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => {
          setConfirming(true);
          setError(null);
        }}
        className="text-danger min-h-11 text-sm hover:underline"
      >
        Remove
        <span className="sr-only"> {label ?? "this tag"} from storage</span>
      </button>
    );
  }

  function remove() {
    startTransition(async () => {
      const result = await removeStockTag(tagId, reason);
      if (result.status !== "success") {
        setError(result.message);
        return;
      }
      router.refresh();
    });
  }

  const fieldId = `remove-reason-${tagId}`;

  return (
    <div className="border-border-base w-full space-y-2 rounded-lg border p-3">
      <p className="text-sm font-medium">Remove {label ?? "this tag"} from storage?</p>
      <label htmlFor={fieldId} className="block text-sm">
        Reason <span className="text-text-subtle">(optional)</span>
      </label>
      <input
        id={fieldId}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder="e.g. Damaged chip, will not read"
        autoComplete="off"
        className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
      />
      <p className="text-text-subtle text-xs">
        The tag is deactivated, not erased: the audit log keeps it, and it can never be linked to a
        pet.
      </p>
      {error ? (
        <p role="alert" className="text-danger text-xs">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={remove}
          disabled={pending}
          className="border-danger/40 bg-danger-soft text-danger inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Removing…" : "Remove tag"}
        </button>
        <button
          type="button"
          onClick={() => {
            setConfirming(false);
            setReason("");
            setError(null);
          }}
          className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
