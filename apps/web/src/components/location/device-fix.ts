"use client";

/**
 * Asking the device where it is, once.
 *
 * Shared by the capture panel on a household's record and by the optional
 * location section on the registration form, because the interesting part of
 * this is not the call — it is telling three refusals apart, and having that
 * logic in two places is how they drift into disagreeing.
 *
 * ## Why a refusal has three kinds rather than one
 *
 * The browser reports all three as `PERMISSION_DENIED`, and the remedy for
 * each is different — so collapsing them into one message means at least two
 * thirds of the people who see it are told to do something that cannot work.
 *
 *   * `insecure`  — the page is not on a secure origin. Chrome refuses
 *     geolocation outright and reports it as a denial, with no prompt ever
 *     shown. This is not hypothetical here: the NFC step of this pilot has to
 *     be run from a physical Android phone, which reaches a dev server as
 *     `http://<lan-ip>:3000`. Telling that person to "allow it for this site"
 *     sends them into browser settings to look for a switch that does not
 *     exist.
 *   * `blocked`   — the permission is denied in site settings. The browser
 *     will not prompt again, so pressing the button harder does nothing; it
 *     has to be changed from the address bar.
 *   * `dismissed` — the prompt was declined or closed this once. Pressing the
 *     button again really does ask again.
 *
 * One-shot rather than a watch: this records where a house is, which does not
 * move, so continuous tracking would be surveillance with no purpose.
 */

export type DeviceFix =
  | { kind: "got"; longitude: number; latitude: number; accuracyM: number }
  | { kind: "insecure" }
  | { kind: "blocked" }
  | { kind: "dismissed" }
  | { kind: "unavailable"; message: string };

async function permissionIsBlocked(): Promise<boolean> {
  try {
    if (!navigator.permissions?.query) return false;
    const status = await navigator.permissions.query({ name: "geolocation" });
    return status.state === "denied";
  } catch {
    return false;
  }
}

export function requestDeviceFix(): Promise<DeviceFix> {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    return Promise.resolve({
      kind: "unavailable",
      message: "This device or browser cannot report a location.",
    });
  }

  /*
    Checked before asking, not after being refused. On an insecure origin the
    call is refused with no prompt, and the refusal is indistinguishable from a
    real denial — so the reason has to be established here, where it is still
    knowable.
  */
  if (typeof window !== "undefined" && !window.isSecureContext) {
    return Promise.resolve({ kind: "insecure" });
  }

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          kind: "got",
          longitude: position.coords.longitude,
          latitude: position.coords.latitude,
          accuracyM: Math.round(position.coords.accuracy),
        }),
      (error) => {
        if (error.code === error.PERMISSION_DENIED) {
          void permissionIsBlocked().then((blocked) =>
            resolve({ kind: blocked ? "blocked" : "dismissed" }),
          );
          return;
        }

        resolve({
          kind: "unavailable",
          message:
            error.code === error.TIMEOUT
              ? "Getting a fix took too long. Try again outdoors, or enter the coordinates below by hand."
              : "No location fix was available. Try again, or enter the coordinates below by hand.",
        });
      },
      // High accuracy matters here: a 500m fix is not a household.
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  });
}
