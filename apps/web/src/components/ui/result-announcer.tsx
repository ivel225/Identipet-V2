"use client";

import { useEffect } from "react";

/**
 * Telling a screen reader what a search found.
 *
 * Results that follow the typing change under somebody's cursor with nothing
 * said. A status region dropped in alongside each new list does not fix that:
 * screen readers announce changes to a live region they already know about,
 * and one that arrives with the new content is usually read as nothing at all.
 *
 * So the region is rendered once by the page, outside the results' Suspense
 * boundary, and lives for as long as the page does. Each result list carries an
 * {@link AnnounceResults} that writes its sentence into that region.
 */
export function ResultStatus({ id }: { id: string }) {
  return <p id={id} role="status" aria-live="polite" aria-atomic="true" className="sr-only" />;
}

/**
 * Writes `message` into the {@link ResultStatus} named by `target`.
 *
 * Cleared first and written on the next frame, so the same sentence twice in a
 * row (two searches with the same count) is still a change and still read.
 *
 * Cleared again when these results go away. Emptying the box drops the
 * announcer with the results, and without this the region would go on holding
 * "3 households match “Aqu”" for a search that no longer exists.
 */
export function AnnounceResults({ target, message }: { target: string; message: string }) {
  useEffect(() => {
    const region = document.getElementById(target);
    if (!region) return;
    region.textContent = "";
    const frame = requestAnimationFrame(() => {
      region.textContent = message;
    });
    return () => {
      cancelAnimationFrame(frame);
      region.textContent = "";
    };
  }, [target, message]);
  return null;
}
