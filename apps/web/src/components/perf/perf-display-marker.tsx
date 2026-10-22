"use client";

import { useEffect } from "react";
import { afterPaint, complete, takeOver } from "@/lib/perf/client";

/**
 * Closes a performance-testing attempt once a pet's record is on screen.
 *
 * Rendered by the pet page alongside the record, so it mounts only when the
 * record's data has arrived and been rendered. The RECORD retrieval span is
 * the page's data request as the browser's resource timing measured it (sent
 * to fully received), and the frame after this mounts is painted ends the
 * RESPONSE. With testing off, or for a
 * pet opened any other way, there is no attempt waiting and this does nothing.
 */
export function PerfDisplayMarker({ petId }: { petId: string }) {
  useEffect(() => {
    const waiting = takeOver(petId);
    if (!waiting) return;
    const { attempt, request } = waiting;
    afterPaint(() => {
      // The response ends at this paint, even if the request is still arriving.
      const displayedAt = performance.now();
      void request.then((timing) => {
        // The data request as the browser timed it; none if the page came from cache.
        attempt.setRecordSpan(timing?.start ?? null, timing?.end ?? null);
        complete(attempt, "success", null, displayedAt);
      });
    });
  }, [petId]);

  return null;
}
