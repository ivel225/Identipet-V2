/**
 * How good a GPS fix has to be before it is worth recording against a
 * household.
 *
 * This lives here because the web app and the mobile app were each carrying
 * their own copy of the number — `accuracyM > 100` appeared in
 * `location-capture.tsx` and again in `LocationCaptureScreen.tsx`. Two copies
 * of a threshold is two thresholds: the next person to decide that 100 m is
 * too lenient changes one of them, and the same household is then recorded as
 * a good fix by the phone in the field and a poor one by the desk in the
 * office.
 *
 * The wording travels with the number for the same reason. If only the
 * constant were shared, the two apps could still agree that a fix is poor and
 * disagree about what to tell the person holding the phone.
 */

/**
 * Fixes worse than this are reported as poor.
 *
 * 100 m is chosen against what the location is FOR, not against what a phone
 * can do. These coordinates exist so a field officer can find a specific
 * household again, and so the map can show which barangay it sits in. A
 * hundred-metre circle in a dense barangay covers a lot of houses, which makes
 * it useless for the first purpose while still being fine for the second — so
 * it is the point where the reading stops being worth much, and the right
 * place to say so.
 *
 * A consumer-grade phone outdoors with a clear view settles around 5-15 m.
 * Readings past 100 m almost always mean the fix came from wifi or cell
 * triangulation rather than satellites, which is what happens indoors — hence
 * the advice to step outside rather than to give up.
 */
export const POOR_FIX_ACCURACY_M = 100;

export type LocationQuality = "usable" | "poor";

/** Whether a reading is good enough to pin a specific house. */
export function classifyAccuracy(accuracyM: number | null | undefined): LocationQuality | null {
  if (accuracyM == null || !Number.isFinite(accuracyM)) return null;
  return accuracyM > POOR_FIX_ACCURACY_M ? "poor" : "usable";
}

/**
 * What to tell the person who just took the reading.
 *
 * Returns null when there is nothing worth saying, so a caller can render the
 * warning conditionally without repeating the threshold check.
 *
 * The advice is deliberately actionable. "Poor accuracy" tells someone their
 * reading is bad; "retry outdoors" tells them the one thing that usually
 * fixes it, and it is nearly always the right thing, because a reading this
 * coarse is a reading taken under a roof.
 */
export function accuracyAdvice(accuracyM: number | null | undefined): string | null {
  return classifyAccuracy(accuracyM) === "poor"
    ? `Anything over about ${POOR_FIX_ACCURACY_M} m covers several households. ` +
        "Step outside and take the reading again."
    : null;
}
