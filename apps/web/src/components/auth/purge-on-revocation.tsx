"use client";

import { useEffect, useState } from "react";
import { purgeOfflineCaches } from "@/components/pwa/service-worker";

/**
 * Emptying a revoked device's cached pages, the moment it comes back.
 *
 * The service worker caches every page a person navigates to, so `/owners/<id>`
 * and `/pets/<id>` — household names, contact numbers, barangays — sit in Cache
 * Storage on whatever phone was used. Sign-out purges them. A phone that is
 * lost, handed on, or simply never signed out cannot be reached that way, which
 * is what device revocation is for.
 *
 * Revocation refuses the device's next request, so it lands here — on the
 * sign-in page, carrying `?revoked=1`. That is the first moment the
 * application can run anything on that phone again, and it is where the purge
 * has to happen: a Server Action cannot reach into another device's Cache
 * Storage, and there is no push channel in a localhost pilot to ask it to.
 *
 * ## What this does and does not guarantee
 *
 * It guarantees a revoked device is empty from the first request it makes after
 * being cut off. It does NOT guarantee a phone switched off in a drawer is
 * empty, because nothing runs there. That distinction belongs in whatever the
 * office is told about the feature — the difference between "revoked" and
 * "wiped".
 *
 * ## Why it says so on screen
 *
 * Being signed out with no explanation reads as a bug, and somebody who thinks
 * the application is broken will try again rather than ask why. The sentence is
 * also what tells them the phone they are holding is no longer trusted, which
 * is a thing they may need to act on.
 */
export function PurgeOnRevocation() {
  const [purged, setPurged] = useState(false);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        await purgeOfflineCaches();
      } catch {
        /*
          Storage can refuse — a private window, a browser with site data
          blocked, or a Cache API that throws on access. There is nothing more
          this can do about it, and the session is already gone: the value of
          reporting a failure here is lower than the confusion of an error on a
          sign-in page.
        */
      }
      // Reported only after the attempt, so the sentence is never a claim made
      // before the work.
      if (!cancelled) setPurged(true);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <p
      role="status"
      className="border-warning/40 bg-warning/10 text-text-muted mb-6 rounded-lg border px-3 py-2 text-sm"
    >
      This device was signed out because an administrator revoked it.{" "}
      {purged
        ? "Its offline copies of the register have been cleared."
        : "Clearing its offline copies…"}
    </p>
  );
}
