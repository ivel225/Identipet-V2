import { OfflineMark } from "@/components/ui/icons";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Offline" };

/**
 * Rendered per request, not prerendered.
 *
 * `src/proxy.ts` attaches a Content Security Policy with a per-request nonce,
 * and Next stamps that nonce onto its own inline and chunk scripts as it
 * renders. A page built once at compile time has no nonce to stamp, so every
 * script on it is refused by the policy and the page arrives with no
 * JavaScript at all.
 *
 * That is precisely what happened: this was the only statically prerendered
 * page in the app, and it was the only one broken. The end-to-end suite did
 * not notice, because the content here is server-rendered and reads correctly
 * with scripts dead — the failure was invisible in the markup and obvious in
 * the console.
 *
 * The service worker is unaffected either way: it fetches this page over the
 * network at install time, so the copy it caches carries a policy and a nonce
 * that already agree.
 */
export const dynamic = "force-dynamic";

/**
 * The offline fallback.
 *
 * Served by the service worker when a navigation cannot reach the network and
 * no cached copy of that route exists. It sits OUTSIDE the (app) route group
 * on purpose: the app shell reads the session and the data store, and neither
 * is reachable when this page is the only thing available.
 *
 * The wording is deliberately specific about what survives. "You are offline"
 * alone leaves a field officer wondering whether the household they just
 * recorded is gone.
 */
export default function OfflinePage() {
  return (
    <main
      id="main"
      className="mx-auto flex min-h-[100dvh] max-w-md flex-col justify-center px-6 py-16"
    >
      <div className="bg-warning-soft text-warning grid size-12 place-items-center rounded-full">
        <OfflineMark size={24} />
      </div>

      <h1 className="mt-4 text-xl font-semibold tracking-tight">You are offline</h1>

      <p className="text-text-muted mt-2 text-sm leading-relaxed">
        This screen needs a connection and has not been opened on this device before, so there is no
        saved copy to show you.
      </p>

      <div className="border-border-base bg-surface-raised mt-5 rounded-xl border p-4">
        <h2 className="text-sm font-semibold">What is safe</h2>
        <ul className="text-text-muted mt-2 space-y-1.5 text-sm">
          <li>
            Registrations you captured are stored on this device and will send themselves once you
            have signal.
          </li>
          <li>Screens you have already opened still work while offline.</li>
          <li>Nothing you entered has been lost.</li>
        </ul>
      </div>

      <p className="text-text-subtle mt-5 text-xs">
        Move somewhere with a signal and this page will recover on its own. You do not need to
        re-enter anything.
      </p>
    </main>
  );
}
