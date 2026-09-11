"use client";

import { useEffect } from "react";
import { Card } from "@/components/ui/primitives";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Client-side reporting hook. Deliberately logs only the digest — never the
    // message, which can contain record identifiers or other PII.
    console.error("Unhandled application error", error.digest ?? "(no digest)");
  }, [error]);

  return (
    <Card className="border-danger/40 text-center">
      <div aria-hidden="true" className="text-3xl">
        ⚠️
      </div>
      <h1 className="mt-2 text-base font-semibold">Something went wrong</h1>
      <p className="text-text-muted mx-auto mt-1 max-w-prose text-sm">
        The page could not be loaded. Nothing you entered has been lost — unsaved work stays queued
        on this device.
      </p>
      {error.digest ? (
        <p className="text-text-subtle mt-2 font-mono text-xs">Reference: {error.digest}</p>
      ) : null}
      <button
        type="button"
        onClick={reset}
        className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover mt-3 rounded-lg px-3.5 py-2 text-sm font-medium"
      >
        Try again
      </button>
    </Card>
  );
}
