"use client";

import { useEffect } from "react";
import type { ServerSplit } from "@identipet/domain";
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
export function PerfDisplayMarker({
  petId,
  serverTiming,
}: {
  petId: string;
  /**
   * The page's own account of loading the record: its time up to the data
   * being ready, and the database's share. Rendering and streaming after that
   * fall into the network share, which is said so in the overview.
   */
  serverTiming?: ServerSplit;
}) {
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
        // Only a request that was made can be split; a cached page has none.
        if (timing && serverTiming) attempt.setServerSplit("record", serverTiming);
        complete(attempt, "success", null, displayedAt);
      });
    });
  }, [petId, serverTiming]);

  return null;
}
