"use client";

import { useOffline } from "next/offline";

/**
 * Connectivity banner.
 *
 * Uses the framework's `useOffline` rather than `navigator.onLine`. The
 * distinction is not academic here: `navigator.onLine` reports true for a phone
 * attached to a barangay hall's Wi-Fi with no working upstream, which is
 * precisely the pilot's most common failure. `useOffline` also flips when a
 * navigation or Server Action actually fails to reach the origin, so it
 * reflects whether the server is reachable rather than whether a network
 * interface is up.
 *
 * With `experimental.useOffline` enabled, a failed navigation or Server Action
 * is held pending and retried on reconnect instead of throwing. That is why
 * this says work is queued rather than lost — it is a statement about what the
 * framework is doing, not reassurance.
 *
 * And it says WHERE: in this page. The held submission lives in the page's
 * memory, not in storage — closing the tab, or the phone reclaiming the
 * browser, loses it. It used to say "kept on this device", which promised the
 * field app's durable queue; the forms now also ask before a link or reload
 * would throw a pending save away.
 */
export function OfflineBanner() {
  const isOffline = useOffline();

  if (!isOffline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="border-warning/40 bg-warning-soft text-warning border-b px-4 py-1.5 text-center text-xs font-medium"
    >
      Offline — anything you save waits in this page and is sent when the connection returns. Keep
      this page open.
    </div>
  );
}
