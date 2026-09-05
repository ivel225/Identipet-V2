import { redirect } from "next/navigation";
import { DATA_SOURCE } from "@/lib/data/source";
import { getViewer } from "@/lib/session/viewer";
import { SignInForm } from "@/components/auth/sign-in-form";
import { PurgeOnRevocation } from "@/components/auth/purge-on-revocation";

export const metadata = { title: "Sign in" };

/**
 * Dynamic, like every other route.
 *
 * The CSP nonce requires it, and this page in particular must never be cached:
 * a statically rendered sign-in form would be served to somebody who is
 * already signed in.
 */
export const dynamic = "force-dynamic";

/**
 * Sign in.
 *
 * Exists only in Supabase mode. With fixtures there is a development session
 * and a role switcher instead, and offering a sign-in form that authenticates
 * nothing would be worse than not offering one — it would look like security.
 */
export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  if (DATA_SOURCE !== "supabase") {
    /*
      Fixture mode has no accounts to sign in to. Sending someone to the
      dashboard is the honest answer: the banner there already says the session
      is a local development stand-in.
    */
    redirect("/");
  }

  // Already signed in? The form would be a dead end.
  const viewer = await getViewer();
  if (viewer) redirect("/");

  /*
    Sent here by the layout when the device carrying the session has been
    revoked. The flag only decides what is SAID and what is purged — it grants
    nothing, and a hand-typed `?revoked=1` shows a sentence and empties that
    browser's own caches, which is not a thing worth guarding against.
  */
  const revoked = (await searchParams).revoked === "1";

  return (
    <main className="mx-auto flex min-h-[100dvh] w-full max-w-md flex-col justify-center px-4 py-12">
      {revoked ? <PurgeOnRevocation /> : null}

      <div className="mb-8">
        <p className="text-text-subtle mb-1.5 text-[0.6875rem] font-semibold tracking-[0.14em] uppercase">
          City Veterinary Office
        </p>
        <h1 className="text-2xl leading-[1.15] font-semibold tracking-tight sm:text-[1.75rem]">
          IdentiPet
        </h1>
        <p className="text-text-muted mt-1.5 text-sm leading-relaxed">
          Sign in with the account the office issued you.
        </p>
      </div>

      <SignInForm />

      <p className="text-text-subtle mt-6 text-xs leading-relaxed">
        Accounts are created by an administrator. There is no self-registration: this register holds
        household addresses, and who may open it is a decision the office makes.
      </p>
    </main>
  );
}
