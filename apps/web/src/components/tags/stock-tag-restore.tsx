"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { restoreStockTag } from "@/app/actions/tags";

/**
 * Putting a removed tag back into storage.
 *
 * The other half of "Remove". A removal is a deactivation, so it can be
 * undone as an audited correction rather than by recreating anything: the tag
 * comes back with its ID and the code already on its chip, and both the
 * removal and the restore stay in the audit log.
 */
export function StockTagRestore({ tagId, label }: { tagId: string; label: string | null }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function restore() {
    setError(null);
    startTransition(async () => {
      const result = await restoreStockTag(tagId);
      if (result.status !== "success") {
        setError(result.message);
        return;
      }
      router.refresh();
    });
  }

  return (
    <span className="flex items-center gap-2">
      {error ? (
        <span role="alert" className="text-danger text-xs">
          {error}
        </span>
      ) : null}
      <button
        type="button"
        onClick={restore}
        disabled={pending}
        aria-label={`Restore ${label ?? "this tag"}`}
        className="text-primary min-h-11 text-sm font-medium hover:underline disabled:opacity-60"
      >
        {pending ? "Restoring…" : "Restore"}
      </button>
    </span>
  );
}
