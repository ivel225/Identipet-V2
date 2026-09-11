"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { restoreOwner, restorePet } from "@/app/actions/archive";

/**
 * Restore, from the Archive page.
 *
 * The same actions as the Restore on a record's own page, so the same rules:
 * `edit_verified_records`, an audit entry that keeps the reason the record had
 * been archived, and an animal refused while its household is still archived.
 * A refusal is said beside the button that caused it.
 */
export function ArchiveRestoreButton({
  kind,
  id,
  name,
}: {
  kind: "owner" | "pet";
  id: string;
  name: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function restore() {
    setError(null);
    startTransition(async () => {
      const result = kind === "owner" ? await restoreOwner(id) : await restorePet(id);
      if (result.status !== "success") {
        setError(result.message ?? "That record could not be restored.");
        return;
      }
      router.refresh();
    });
  }

  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      {error ? (
        <span role="alert" className="text-danger text-xs">
          {error}
        </span>
      ) : null}
      <button
        type="button"
        onClick={restore}
        disabled={pending}
        aria-label={`Restore ${name}`}
        className="text-primary min-h-11 text-sm font-medium hover:underline disabled:opacity-60"
      >
        {pending ? "Restoring…" : "Restore"}
      </button>
    </span>
  );
}
