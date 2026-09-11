"use client";

import { useSyncExternalStore } from "react";

/**
 * Whether this page can use Web NFC, and if not, why not.
 *
 * `"NDEFReader" in window` alone cannot answer the second half. Chrome only
 * exposes `NDEFReader` to a secure context, so a phone in Chrome that reaches a
 * development server as `http://<lan-ip>:3000` sees exactly what a desktop
 * browser sees: no NFC. Both screens used to tell that person "this needs
 * Chrome on Android" while they were holding Chrome on Android — which is how
 * the first physical tag test stalled, and the same mistake the location form
 * already had to be taught not to make for geolocation.
 *
 *   * `insecure`    — not a secure origin. The browser may well support NFC;
 *                     it is withholding it from this page. Remedy: HTTPS.
 *   * `unsupported` — a secure page with no Web NFC. Remedy: another device.
 *   * `checking`    — the server render, before the browser can be asked.
 *
 * `useSyncExternalStore` rather than an effect: the server snapshot renders
 * "checking", the client resolves the real answer on its first render, and
 * there is no flash of the wrong message. Nothing here changes mid-session, so
 * the subscription is inert.
 */
export type NfcSupport = "checking" | "supported" | "insecure" | "unsupported";

const NEVER_CHANGES = () => () => {};

export function nfcSupportOf(view: { isSecureContext: boolean } & object): NfcSupport {
  if ("NDEFReader" in view) return "supported";
  return view.isSecureContext ? "unsupported" : "insecure";
}

export function useNfcSupport(): NfcSupport {
  return useSyncExternalStore<NfcSupport>(
    NEVER_CHANGES,
    () => nfcSupportOf(window),
    () => "checking",
  );
}

/**
 * Whether this site already holds NFC permission.
 *
 * Chrome lets a page start scanning without a tap only once permission has
 * been granted; the very first scan needs the button, because that press is
 * what asks. A browser that does not know the "nfc" permission answers false.
 */
export async function nfcPermissionGranted(): Promise<boolean> {
  try {
    const status = await navigator.permissions.query({ name: "nfc" as PermissionName });
    return status.state === "granted";
  } catch {
    return false;
  }
}
