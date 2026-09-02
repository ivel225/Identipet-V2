"use client";

import { useEffect } from "react";

/**
 * Registers the service worker, and exposes the purge hook.
 *
 * Registration is deliberately deferred until after load: a service worker
 * competing with the first paint for bandwidth makes the app feel slower on
 * exactly the connections this is meant to help.
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;

    /*
      In development, actively TEAR DOWN any service worker rather than merely
      declining to register one.

      Declining is not enough, and this cost real time to work out. A service
      worker outlives the server that registered it: it is scoped to the origin,
      not to the build. Run a production build once on localhost:3000 — to check
      something, to take a screenshot — and it installs a worker that caches
      `/_next/static/` cache-first. Switch that port back to `next dev` and the
      worker is still there, still answering, still serving the production
      chunks it cached.

      The symptom is a hydration error whose diff shows the CLIENT holding older
      markup than the server, surviving a server restart and surviving
      `rm -rf .next`, because neither of those touches the Cache API. It looks
      like a stale build and it is a stale worker.

      Cache-first is right in production, where every asset name carries a
      content hash. Turbopack's development chunk names are stable, so the same
      strategy pins the first version the browser ever saw, permanently.
    */
    if (process.env.NODE_ENV !== "production") {
      void (async () => {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((registration) => registration.unregister()));

        // Unregistering stops the worker but leaves its caches, and those are
        // what hold the stale chunks.
        if ("caches" in window) {
          const names = await caches.keys();
          await Promise.all(
            names
              .filter((name) => name.startsWith("identipet-"))
              .map((name) => caches.delete(name)),
          );
        }
      })();
      return;
    }

    const register = () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
        // A failed registration must not break the app — it only means no
        // offline support on this device.
      });
    };

    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });

    return () => window.removeEventListener("load", register);
  }, []);

  return null;
}

/**
 * Clears every cache this app owns.
 *
 * Call on sign-out and on device revocation. Without it a revoked device keeps
 * whatever pages it had already visited, which is the situation revocation
 * exists to prevent.
 */
export async function purgeOfflineCaches(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;

  const registration = await navigator.serviceWorker.getRegistration();
  registration?.active?.postMessage({ type: "identipet:purge" });

  // Belt and braces: if the worker is not controlling this page yet, clear
  // directly rather than assuming the message was delivered.
  if (typeof caches !== "undefined") {
    const names = await caches.keys();
    await Promise.all(names.map((name) => caches.delete(name)));
  }
}
