"use client";

import { useEffect } from "react";
import { beginAttempt, handOver } from "@/lib/perf/client";

const PET_PATH = /^\/pets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Times opening a pet from the Pets list, as performance timing.
 *
 * A click on a link to a pet's page starts an "open pet" attempt and hands it
 * to that page, exactly as a collar scan does: the page's data request is the
 * RECORD span, and the response ends when the record is on screen
 * (`PerfDisplayMarker`). A click that opens a new tab or window is left alone —
 * that page is not this one's to time.
 */
export function OpenPetTiming() {
  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank") return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      const petId = url.pathname.match(PET_PATH)?.[1];
      if (!petId) return;

      const attempt = beginAttempt("open_pet");
      if (!attempt) return;
      attempt.startRecord();
      handOver(petId, attempt);
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  return null;
}
