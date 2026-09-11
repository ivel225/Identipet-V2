"use client";

import { useEffect } from "react";
import "./globals.css";

/**
 * The last-resort boundary for failures in the root layout itself.
 *
 * The route-group error boundary cannot catch a root-layout failure because it
 * is rendered inside that layout. Keep this response self-contained and log
 * only Next's opaque digest, never an exception message or stack trace.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Unhandled root application error", error.digest ?? "(no digest)");
  }, [error]);

  return (
    <html lang="en">
      <body className="bg-surface text-text flex min-h-dvh items-center justify-center px-6 font-sans">
        <main className="border-border-base bg-surface-raised shadow-resting w-full max-w-md rounded-xl border p-6 text-center">
          <h1 className="text-xl font-semibold tracking-tight">Something went wrong</h1>
          <p className="text-text-muted mt-2 text-sm leading-relaxed">
            The application could not finish loading. No exception details are shown here. Try
            again, or sign in again if the problem continues.
          </p>
          {error.digest ? (
            <p className="text-text-subtle mt-3 font-mono text-xs">Reference: {error.digest}</p>
          ) : null}
          <button
            type="button"
            onClick={reset}
            className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover mt-5 inline-flex min-h-11 items-center rounded-md px-4 text-sm font-medium"
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
