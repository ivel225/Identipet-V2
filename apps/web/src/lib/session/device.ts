import "server-only";

import { cookies, headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";

/**
 * Which device a browser session is being carried on, and whether it still may.
 *
 * `public.trusted_devices` has been a complete table since migration 003 and
 * nothing read or wrote it. Its own comment says "Revoking a device is what
 * forces its local protected cache to be purged", and the service worker has a
 * purge handler built for exactly that — so the two ends of device revocation
 * existed and the middle did not, which HANDOFF §10.9 recorded as worse than an
 * obvious gap, because the schema read as though the feature was there.
 *
 * ## What a device is for, in a register like this one
 *
 * The worker caches every page a person navigates to, so `/owners/<id>` and
 * `/pets/<id>` — household names, contact numbers, barangays — sit in Cache
 * Storage on whatever phone was used. On a shared field phone that is the
 * previous officer's register. Signing out purges it; a phone that is lost,
 * handed on, or simply not signed out cannot be reached that way, and cutting
 * off its session is the only remaining lever.
 *
 * ## Enforced on the device's NEXT REQUEST
 *
 * There is no push channel here and there will not be one in a localhost pilot,
 * so a revoked device that is switched off stays as it is until it is opened
 * again. What is guaranteed is that the first request it makes afterwards is
 * refused and its caches are purged — not that the caches vanish while it sits
 * in a drawer. That distinction belongs in whatever the office is told about
 * this feature; it is the difference between "revoked" and "wiped".
 *
 * The cost is one extra query per request, which is the price of the guarantee
 * being about the next request rather than about the next hour.
 */

/**
 * The cookie naming this browser's registered device.
 *
 * Unsigned, and it does not need to be. It carries a row id and grants
 * nothing: `device_is_trusted` checks that the row belongs to `auth.uid()`, so
 * pasting somebody else's device id makes a request LESS trusted rather than
 * more — the check fails and the session is refused. The value that
 * authenticates is still the Supabase session cookie beside it.
 */
export const DEVICE_COOKIE = "identipet_device";

/**
 * A year, and deliberately longer than a session.
 *
 * The point of the row is to outlive sign-ins so an administrator can revoke a
 * PHONE rather than a login. A cookie that expired with the session would mint
 * a new device row on every sign-in, and the device list would become a list of
 * sessions nobody can act on.
 */
const DEVICE_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

/** The device id this request carries, if any. */
export async function currentDeviceId(): Promise<string | null> {
  const value = (await cookies()).get(DEVICE_COOKIE)?.value;
  if (!value) return null;
  // A malformed cookie is not a device. Checked here so a mangled value cannot
  // reach the database as a failed uuid cast on every request.
  return /^[0-9a-f-]{36}$/i.test(value) ? value : null;
}

/**
 * Whether this request's device may still carry a session.
 *
 * ## Cookie sessions only
 *
 * A device is a BROWSER, and this must not be asked about a bearer-token
 * caller. `createClient` already says the rule for the other direction — "a
 * bearer request presents no cookie session, and must not inherit one" — and
 * the first version of this broke it in reverse: it read the device cookie on
 * every request, so `/api/auth/token` verifying a freshly minted session for
 * one person checked a device belonging to whoever the browser's cookies came
 * from. Two people, one answer, and the route refused a correct password with
 * the same message it gives a wrong one.
 *
 * `getSupabaseViewer` therefore asks this only when the session came from
 * cookies. The field app has no cookie jar and no device row, and a browser's
 * cookie cannot speak for a token session.
 *
 * ## No device cookie is trusted
 *
 * A person who has never signed in through this browser has no row yet, and
 * treating that as untrusted would refuse every first visit to buy nothing.
 * The enforcement that matters is that a device which HAS been registered and
 * then revoked stops working.
 */
export async function deviceIsTrusted(): Promise<boolean> {
  const deviceId = await currentDeviceId();
  if (!deviceId) return true;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("device_is_trusted", { p_device: deviceId });

  /*
    An error is treated as UNTRUSTED, which is the opposite of how the location
    gate fails and is the right direction here.

    Failing closed on a privacy gate hides an address; failing closed here signs
    somebody out, which is visible, recoverable and something they can report.
    Failing open would mean a transient fault silently restores a revoked
    phone — a security control that stops working exactly when the system is
    unhealthy.
  */
  if (error) return false;
  return data === true;
}

/**
 * WHICH state this browser's device row is in, for what the interface may say.
 *
 * Not a gate, and not a second opinion on one: trust is decided by
 * `deviceIsTrusted` above, which collapses every untrusted reason into one
 * answer on purpose. This exists because the SENTENCE on the sign-in page was
 * being chosen from evidence that could not support it — the mere presence of
 * a device cookie was read as "an administrator revoked this device", so a
 * lapsed session, a cookie from another environment, and a local database
 * reset out from under a signed-in browser all accused an administrator of
 * something nobody had done.
 *
 * Answers only about the caller's own devices; anything else reads as
 * `unknown`. See migration 042.
 */
export type DeviceState = "trusted" | "revoked" | "expired" | "unknown";

export async function deviceState(): Promise<DeviceState> {
  const deviceId = await currentDeviceId();
  if (!deviceId) return "unknown";

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("device_state", { p_device: deviceId });

  /*
    An error reads as `unknown`, which is the cautious direction for a claim:
    the gate has already decided whether this request is allowed, and all that
    is left to decide is whether to accuse somebody of a revocation. Saying
    nothing is the safe way to be wrong.
  */
  if (error || typeof data !== "string") return "unknown";
  return data === "revoked" || data === "expired" || data === "trusted" ? data : "unknown";
}

/**
 * A readable name for a device, from what the browser says about itself.
 *
 * A user agent string is not identity and is not treated as any: it is a label
 * so an administrator looking at a list of four rows can tell which one is the
 * shared field tablet. It is stored verbatim as well, because a summary that
 * guessed wrong would be worse than the raw string beside it.
 */
export function labelFor(userAgent: string | null): string {
  if (!userAgent) return "Unknown device";

  const platform = /Android/i.test(userAgent)
    ? "Android"
    : /iPhone|iPad|iPod/i.test(userAgent)
      ? "iOS"
      : /Windows/i.test(userAgent)
        ? "Windows"
        : /Macintosh|Mac OS/i.test(userAgent)
          ? "macOS"
          : /Linux/i.test(userAgent)
            ? "Linux"
            : "Unknown platform";

  const browser = /Edg\//i.test(userAgent)
    ? "Edge"
    : /Chrome\//i.test(userAgent)
      ? "Chrome"
      : /Firefox\//i.test(userAgent)
        ? "Firefox"
        : /Safari\//i.test(userAgent)
          ? "Safari"
          : "browser";

  return `${platform} · ${browser}`;
}

/**
 * Register this browser as a device, and remember which row it is.
 *
 * Called after a successful sign-in. Re-uses the row this browser already has
 * — a person signing in twice on one phone is one device, and a list with a
 * row per sign-in is a list nobody can act on. A revoked row is NOT re-used:
 * signing in again after a revocation registers a new device, so the revocation
 * stays on the record instead of being undone by a login.
 */
export async function registerDevice(profileId: string): Promise<void> {
  const supabase = await createClient();
  const jar = await cookies();
  const userAgent = (await headers()).get("user-agent");

  const existing = await currentDeviceId();
  if (existing) {
    const { data } = await supabase
      .from("trusted_devices")
      .update({ last_seen_at: new Date().toISOString() })
      .eq("id", existing)
      .eq("profile_id", profileId)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle();

    if (data) return;
  }

  const { data, error } = await supabase
    .from("trusted_devices")
    .insert({
      profile_id: profileId,
      label: labelFor(userAgent),
      user_agent: userAgent,
      last_seen_at: new Date().toISOString(),
    })
    .select("id")
    .maybeSingle();

  /*
    A sign-in is not failed because the device could not be recorded.

    The session is already valid at this point, and refusing to let somebody in
    because a bookkeeping row did not write would be a worse outcome than an
    unlisted device — the person is standing at a desk trying to work. The
    device simply is not registered, which `deviceIsTrusted` reads as "no
    device cookie" and allows, exactly as it does for a first sign-in.
  */
  if (error || !data) return;

  jar.set(DEVICE_COOKIE, data.id, {
    httpOnly: true,
    sameSite: "lax",
    // Matches the session cookies: this is a localhost pilot served over http,
    // and a Secure cookie would simply never be set.
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: DEVICE_COOKIE_MAX_AGE,
  });
}

/** Forget the device cookie. Used when a revoked device is turned away. */
export async function clearDeviceCookie(): Promise<void> {
  (await cookies()).delete(DEVICE_COOKIE);
}
