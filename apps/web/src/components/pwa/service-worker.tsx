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

    // Never register in development. A cached shell across HMR reloads produces
    // baffling "my change didn't apply" symptoms.
    if (process.env.NODE_ENV !== "production") return;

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
