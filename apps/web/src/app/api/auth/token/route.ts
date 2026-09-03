import { createClient } from "@/lib/supabase/server";
import { DATA_SOURCE } from "@/lib/data/source";
import { getSupabaseViewer } from "@/lib/session/supabase-session";
import {
  AUTH_RATE_LIMIT,
  SlidingWindowRateLimiter,
  capabilitiesFor,
  deviceAuthRequestSchema,
  type DeviceSession,
} from "@identipet/domain";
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
  Keyed by EMAIL, and spent by FAILURES rather than by attempts.

  Keyed by email because the attack worth stopping is somebody working through
  passwords for one account. An IP limit would put the whole office behind a
  single municipal NAT address on one budget — so one person mistyping twice
  locks out the front desk — while an attacker on a phone network moves to a
  new address for free.

  Spent by failures because a shared field phone is signed in and out through a
  shift. Charging every attempt means correct use exhausts the allowance and
  somebody is refused at a doorstep for no reason at all.

  The trade-off this keeps, stated rather than hidden: ten wrong guesses at one
  address will lock that address out for five minutes, so somebody who knows an
  address can deny it to its owner for that long. Against a four-person office
  with guessable addresses, stopping the guessing is worth a five-minute
  nuisance — and the alternative key makes the nuisance office-wide.
*/
const attempts = new SlidingWindowRateLimiter(AUTH_RATE_LIMIT);

/** One message for every failure. See the note above. */
const REFUSED = "That email address and password do not match an account.";

function refuse(status: number, message: string) {
  return Response.json(
    { error: "unauthorized", message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: NextRequest) {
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

  const supabase = await createClient();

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

  /*
    Peeked, not consumed. The budget is spent below, only if the password was
    wrong — but it has to be CONSULTED first, or it is a tally rather than a
    limit and an unlimited number of guesses can be in flight at once.
  */
  const budget = attempts.peek(email, Date.now());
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
    attempts.check(email, Date.now(), 1);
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
