"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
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

export async function signIn(_previous: FormState, formData: FormData): Promise<FormState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    return { status: "error", message: "Enter your email address and password." };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    /*
      One message for every failure, deliberately.

      "No account with that email" and "wrong password" are separately useful
      to somebody signing in, and jointly useful to somebody working out which
      of the office's addresses exist. The staff list is small and the emails
      are guessable from names, so that enumeration is cheap and worth denying.

      The specific reason is still in the auth service's log, for whoever is
      actually administering the system.
    */
    return {
      status: "error",
      message: "That email address and password do not match an account.",
    };
  }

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
