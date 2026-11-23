"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { mayAttemptSignIn, recordFailedSignIn } from "@/lib/auth/attempts";
import { getSupabaseViewer } from "@/lib/session/supabase-session";
import { registerDevice } from "@/lib/session/device";
import type { FormState } from "@identipet/domain";

/**
 * Sign in and sign out.
 *
 * Server Actions rather than a client-side call to Supabase, so the session
 * cookies are written by the server on a request that is allowed to write
 * them. A browser-side `signInWithPassword` would keep the tokens where a
 * Server Component cannot read them, and every page would then be unable to
 * tell who was asking.
 */

/**
 * One message for every failure, shared with the device route word for word.
 *
 * "No account with that email" and "wrong password" are separately useful to
 * somebody signing in, and jointly useful to somebody working out which of the
 * office's addresses exist. The staff list is small and the addresses are
 * guessable from names, so that enumeration is cheap and worth denying. The
 * specific reason is still in the auth service's log.
 */
const REFUSED = "That email address and password do not match an account.";

export async function signIn(_previous: FormState, formData: FormData): Promise<FormState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    return { status: "error", message: "Enter your email address and password." };
  }

  /*
    The same budget the field app's sign-in route spends.

    This action had no limit at all while that route had one, which made the
    limit decorative: anybody working through passwords would simply use this
    form. Keyed by email, so it follows the account rather than the door.

    A refusal wears the SAME message as a wrong password. "Too many attempts
    for this account" would confirm the account exists, which is the one thing
    the single message below is for.
  */
  if (!(await mayAttemptSignIn(email)).allowed) {
    return { status: "error", message: REFUSED };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });

  if (error || !data.session || !data.user) {
    // Spent on failure only, so signing in and out all day costs nothing.
    await recordFailedSignIn(email);
    return { status: "error", message: REFUSED };
  }

  const viewer = await getSupabaseViewer(data.session.access_token);
  if (!viewer?.active) {
    await supabase.auth.signOut({ scope: "local" });
    return { status: "error", message: REFUSED };
  }

  /*
    Record which device this is, so an administrator can cut it off later.

    After the sign-in rather than before, because a device row for a failed
    attempt is a device nobody is using — and it is the phone in somebody's
    hand that needs revoking, not every browser that tried a password.

    It cannot fail the sign-in: `registerDevice` swallows its own errors, and
    the reason is in that file. The session is already valid here, and refusing
    to let somebody in because a bookkeeping row would not write is a worse
    outcome than an unlisted device for a person standing at a desk.
  */
  await registerDevice(viewer.profile.id);

  /*
    Revalidate before redirecting. The layout renders the signed-in staff
    member's name, and without this the first page after sign-in can be served
    from a cache populated while nobody was signed in.
  */
  revalidatePath("/", "layout");
  redirect("/");
}

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();

  /*
    Clear the cached shell as well as the session. A signed-out browser showing
    the previous person's name — even briefly, even with no data behind it — is
    the kind of thing that ends a pilot's trust.
  */
  revalidatePath("/", "layout");
  redirect("/sign-in");
}
