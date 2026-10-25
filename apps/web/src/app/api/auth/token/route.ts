import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { DATA_SOURCE } from "@/lib/data/source";
import { getSupabaseViewer } from "@/lib/session/supabase-session";
import { mayAttemptSignIn, recordFailedSignIn } from "@/lib/auth/attempts";
import { capabilitiesFor, deviceAuthRequestSchema, type DeviceSession } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/auth/token — a session for the field app.
 *
 * The browser signs in through a Server Action, which writes session cookies.
 * A device cannot: Server Actions are a framework mechanism reachable only
 * from a Next.js client, and a phone has no cookie jar the server can read on
 * later requests. So it exchanges credentials for a bearer token here and
 * sends that token on everything afterwards.
 *
 * The receiving side already exists and is not special-cased for devices:
 * `getSupabaseViewer` reads `Authorization: Bearer`, asks the auth server
 * whether the token is live, and loads the profile and grants fresh. The
 * client built for that request still uses the ANON key, so PostgreSQL treats
 * it as `authenticated` and every policy applies exactly as it does for a
 * browser. A service-role path for devices would have made the entire policy
 * matrix decorative for the one caller that is out in the field.
 *
 * ## What this route must never become
 *
 * A way to enumerate the office. The staff list is four people with guessable
 * addresses, so "no such account" and "wrong password" together are a cheap
 * way to learn which addresses are real. One message covers both, matching the
 * browser's sign-in action word for word.
 */

export const dynamic = "force-dynamic";

/*
  The budget lives in `lib/auth/attempts.ts`, shared with the browser's sign-in
  action.

  A limiter owned by this route alone is not a limit, it is a preference:
  somebody working through passwords would use the web form, which had none.
  Keying by email means the budget follows the ACCOUNT rather than the client,
  so ten failures close it however they were spread across the two doors.

  The trade-off per-email keying accepts, stated rather than hidden: ten wrong
  guesses at one address locks that address out for five minutes, so somebody
  who knows an address can deny it to its owner for that long. Against a
  four-person office with guessable addresses, stopping the guessing is worth a
  five-minute nuisance — and keying by IP instead makes the nuisance
  office-wide, since a municipal NAT puts everyone on one budget.
*/

/** One message for every failure. See the note above. */
const REFUSED = "That email address and password do not match an account.";

/** An auth client with no storage: tokens go back in the body, never into cookies. */
function deviceAuthClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;
  return createSupabaseClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function refuse(status: number, message: string) {
  return Response.json(
    { error: "unauthorized", message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: NextRequest) {
  /*
    A browser on another site must not be able to drive this. The phone sends
    no Origin header and passes; a cross-site form post is refused, so no page
    can sign a visitor's browser in as somebody else.
  */
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  /*
    Fixtures mode has no auth service to ask. Saying so plainly beats failing
    inside the Supabase client with a message about a missing URL, which reads
    as a misconfiguration rather than as "this build does not do that".
  */
  if (DATA_SOURCE !== "supabase") {
    return Response.json(
      {
        error: "unavailable",
        message:
          "This server runs on fixture data and has no accounts. Set IDENTIPET_DATA_SOURCE=supabase to sign in.",
      },
      { status: 501, headers: { "Cache-Control": "no-store" } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "invalid_body", message: "Send a JSON body." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = deviceAuthRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "invalid_body", message: "Enter your email address and password." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  /*
    A client that keeps nothing. This route hands tokens to a device in the
    response body; it must never also set browser session cookies, which the
    cookie-backed server client would do on every successful sign-in.
  */
  const supabase = deviceAuthClient();
  if (!supabase) return refuse(503, "Sign-in is not available right now. Try again shortly.");

  if (parsed.data.grant === "refresh") {
    /*
      Not rate limited by the same budget as passwords.

      A refresh is not a guess: the device is presenting a token the server
      issued, and a wrong one fails immediately without revealing anything.
      Putting it on the sign-in budget would mean a phone with a stale token
      could exhaust the limit that a person needs to sign in again.
    */
    const { data, error } = await supabase.auth.refreshSession({
      refresh_token: parsed.data.refreshToken,
    });

    if (error || !data.session || !data.user) {
      return refuse(401, "Your session has expired. Sign in again.");
    }

    return sessionResponse(data.session, data.user.id);
  }

  const email = parsed.data.email.toLowerCase();

  // Consulted, not spent. See `lib/auth/attempts.ts`.
  const budget = await mayAttemptSignIn(email);
  if (!budget.allowed) {
    /*
      A refusal, and deliberately the SAME message as a wrong password.

      "Too many attempts for this account" confirms the account exists, which
      is the thing the single message above exists to withhold. The Retry-After
      header still tells an honest client when to try again.
    */
    return Response.json(
      { error: "unauthorized", message: REFUSED },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(budget.retryAfterSeconds),
        },
      },
    );
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password: parsed.data.password,
  });

  if (error || !data.session || !data.user) {
    // The failure is what the budget is for.
    await recordFailedSignIn(email);
    return refuse(401, REFUSED);
  }

  /*
    A correct password spends nothing, including when the account turns out to
    be deactivated or to have no profile. Neither is a guess, and charging for
    them would lock out exactly the person who most needs to reach somebody
    about it.
  */
  return sessionResponse(data.session, data.user.id);
}

/**
 * Shape a live session for the device.
 *
 * The profile is read through the SAME authenticated client, so
 * `profiles_self_read` decides whether it comes back — a token that is valid
 * but belongs to no staff member gets nothing, rather than a session with an
 * invented role.
 */
async function sessionResponse(
  session: { access_token: string; refresh_token: string; expires_at?: number },
  userId: string,
) {
  /*
    Resolved through the SAME path every other endpoint uses, rather than by
    reading `profiles` here.

    `getSupabaseViewer` verifies the token with the auth server, loads the
    profile, and applies per-person capability exceptions including their
    expiry. Re-implementing any of that here would mean the capabilities a
    device is told it has could differ from the ones its next request is
    granted — and the device would show controls that then refuse.

    It reads the Authorization header, which this request does not carry: the
    caller is signing IN. So the freshly minted token is put there for the
    duration of this resolution.
  */
  const viewer = await getSupabaseViewer(session.access_token);

  if (!viewer || viewer.profile.id !== userId) return refuse(401, REFUSED);
  const profile = viewer.profile;

  /*
    A deactivated account is refused HERE as well as downstream.

    Every endpoint checks `active` too, so this is not the only guard — but
    handing a deactivated person a token and letting each request refuse them
    separately means the app shows a signed-in shell for somebody who can do
    nothing, which reads as the app being broken rather than as their account
    being closed.
  */
  if (!profile.active) {
    return refuse(403, "This account is deactivated. Ask an administrator to reactivate it.");
  }

  const body: DeviceSession = {
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    // Supabase reports seconds; everything on the device is milliseconds.
    expiresAt: (session.expires_at ?? Math.floor(Date.now() / 1000) + 3600) * 1000,
    profileId: profile.id,
    displayName: profile.displayName,
    role: viewer.role,
    // The effective set, exceptions and expiries applied — not the role's
    // defaults, which would refuse anybody holding a granted exception.
    capabilities: [...capabilitiesFor(viewer)],
  };

  return Response.json(body, {
    status: 200,
    // A response carrying two credentials must not sit in any cache.
    headers: { "Cache-Control": "no-store, private" },
  });
}
