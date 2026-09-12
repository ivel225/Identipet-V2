import { redirect } from "next/navigation";
import { DATA_SOURCE } from "@/lib/data/source";
import { getViewer } from "@/lib/session/viewer";
import { SignInForm } from "@/components/auth/sign-in-form";
import { PurgeOnRevocation } from "@/components/auth/purge-on-revocation";
import { PawMark } from "@/components/shell/paw-mark";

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
    /*
      One panel, centred, on the page's own ground — the same object the rest
      of the application is built from, rather than a column of text floating
      on a dark field. This page used to be the only screen in IdentiPet with
      no card, no mark and no edge, so the first thing anybody saw of the
      system looked like a different, unfinished product.

      `min-h-[100dvh]`, not `h-screen`: on a phone browser the visual viewport
      shrinks as the address bar appears and a screen-height box is then taller
      than the screen, which pushes the button under the chrome.
    */
    <main className="mx-auto flex min-h-[100dvh] w-full max-w-md flex-col justify-center px-4 py-12">
      {revoked ? <PurgeOnRevocation /> : null}

      <div className="border-border-base bg-surface-raised shadow-resting rounded-2xl border p-6 sm:p-8">
        <div className="flex items-center gap-3">
          <span className="bg-primary-solid text-primary-fg grid size-11 shrink-0 place-items-center rounded-xl">
            <PawMark className="size-6" />
          </span>
          <div className="min-w-0">
            <p className="text-text-subtle text-[0.6875rem] font-semibold tracking-[0.14em] uppercase">
              City Veterinary Office
            </p>
            {/*
              The h1 is the product, not the task. "Sign in" is what the button
              says and what the tab title says; a heading repeating it would
              leave the page with no name on it.
            */}
            <h1 className="text-xl leading-tight font-semibold tracking-tight sm:text-2xl">
              IdentiPet
            </h1>
          </div>
        </div>

        <p className="text-text-muted mt-4 text-sm leading-relaxed">
          Sign in with the account the office issued you.
        </p>

        <div className="mt-6">
          <SignInForm />
        </div>
      </div>

      <p className="text-text-subtle mt-5 px-1 text-xs leading-relaxed">
        Accounts are created by an administrator. There is no self-registration: this register holds
        household addresses, and who may open it is a decision the office makes.
      </p>
    </main>
  );
}
