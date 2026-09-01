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
      Offline — anything you save is kept on this device and sent when the connection returns.
    </div>
  );
}
