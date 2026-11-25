import "server-only";

import { cookies, headers } from "next/headers";
import { createClient as createPublicClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { DEVICE_COOKIE, DEVICE_COOKIE_OPTIONS, DEVICE_NOTICE_COOKIE } from "./device-cookie";
export { DEVICE_COOKIE } from "./device-cookie";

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
 * The worker serves a public offline shell and assets. Revocation still
 * purges older browser caches that may hold pages from before this policy.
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

/** Read only the revocation bit after the browser's Auth session has ended. */
export async function browserDeviceWasRevoked(): Promise<boolean> {
  const token = (await cookies()).get(DEVICE_NOTICE_COOKIE)?.value;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!token || !/^[0-9a-f-]{36}$/i.test(token) || !url || !key) return false;
  const client = createPublicClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.rpc("browser_device_was_revoked", { p_notice: token });
  return !error && data === true;
}

async function rememberNotice(deviceId: string) {
  const client = await createClient();
  const jar = await cookies();
  const { data } = await client.rpc("issue_browser_device_notice", { p_device: deviceId });
  if (typeof data === "string") jar.set(DEVICE_NOTICE_COOKIE, data, DEVICE_COOKIE_OPTIONS);
  else jar.delete(DEVICE_NOTICE_COOKIE);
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

    if (data) {
      await rememberNotice(data.id);
      return;
    }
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

  jar.set(DEVICE_COOKIE, data.id, DEVICE_COOKIE_OPTIONS);
  await rememberNotice(data.id);
}

/** Forget the device cookie. Used when a revoked device is turned away. */
export async function clearDeviceCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(DEVICE_COOKIE);
  jar.delete(DEVICE_NOTICE_COOKIE);
}
