import "server-only";

import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { mayAttemptSignIn, recordFailedSignIn } from "@/lib/auth/attempts";

/**
 * Does this person know their own current password?
 *
 * Asked before a password change, because a signed-in session is not proof
 * of who is holding it. A phone left signed in, a revoked device whose session
 * has not expired, a borrowed laptop: any of them could otherwise set a new
 * password and keep the account for good, locking its owner out.
 *
 * The check is a real sign-in on a throwaway client that keeps nothing — no
 * cookies, no stored session, no refresh — so it cannot replace or extend the
 * caller's own session. The session it creates is signed out again at once,
 * locally, so only that one is ended. Wrong answers spend the same budget as
 * the sign-in page, so this cannot become an unlimited place to guess.
 */
export type CurrentPasswordCheck = "correct" | "wrong" | "limited" | "unavailable";

export async function checkCurrentPassword(
  email: string,
  password: string,
): Promise<CurrentPasswordCheck> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return "unavailable";

  const budget = await mayAttemptSignIn(email);
  if (!budget.allowed) return "limited";

  const probe = createSupabaseClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const { error } = await probe.auth.signInWithPassword({ email, password });
  if (error) {
    /*
      Only a refused credential is a guess worth charging. An outage is not,
      and neither is a 400 that names some other cause (a captcha, say); a
      bare 400 with no code is the older auth service's way of saying wrong.
    */
    const refused =
      error.code === "invalid_credentials" || (error.code === undefined && error.status === 400);
    if (!refused) return "unavailable";
    await recordFailedSignIn(email);
    return "wrong";
  }

  await probe.auth.signOut({ scope: "local" });
  return "correct";
}

/**
 * Set the password of whoever `accessToken` belongs to.
 *
 * Straight to the auth service's own endpoint rather than through
 * `auth.updateUser`, because supabase-js only sends that request from a client
 * holding a stored session — and the phone's requests carry a bearer token,
 * not a session, so through the client they failed before leaving the server.
 * One path for both doors: the website passes its session's token, the phone
 * its bearer token, and the auth service decides whose account it is.
 */
export async function setOwnPassword(
  accessToken: string,
  newPassword: string,
): Promise<{ ok: true } | { ok: false; code?: string; message?: string }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return { ok: false };

  try {
    const response = await fetch(`${url}/auth/v1/user`, {
      method: "PUT",
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ password: newPassword }),
      cache: "no-store",
    });
    if (response.ok) return { ok: true };

    const body = (await response.json().catch(() => ({}))) as {
      error_code?: string;
      code?: string | number;
      msg?: string;
      message?: string;
    };
    return {
      ok: false,
      code: body.error_code ?? (typeof body.code === "string" ? body.code : undefined),
      message: body.msg ?? body.message,
    };
  } catch {
    return { ok: false };
  }
}
