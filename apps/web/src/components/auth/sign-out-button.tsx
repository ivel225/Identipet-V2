"use client";

import { signOut } from "@/app/actions/auth";
import { clearActivityOnSignOut } from "./recent-activity";
import { purgeOfflineCaches } from "@/components/pwa/service-worker";
import { Icon } from "@/components/shell/icons";

/**
 * Sign out.
 *
 * A form posting to a Server Action rather than a link, because signing out
 * changes state. A GET that ends a session is a session any prefetcher, link
 * scanner or over-eager browser can end for you — and Next prefetches links in
 * the viewport by default, so a sign-out link in the header would be a
 * sign-out that happens on hover.
 *
 * Rendered only for a real session; the fixture-backed development session has
 * the role switcher in this position instead, and nothing to sign out of.
 *
 * ## Why this clears the offline caches
 *
 * The service worker caches every page a person NAVIGATES to, network-first.
 * On a staff tool that means `/owners/<id>` and `/pets/<id>` — household names,
 * contact numbers, barangays — sitting in the browser's Cache Storage.
 *
 * Ending the session does not touch them. The cookie goes, the server refuses
 * the next request, and the cached copies stay exactly where they were; offline,
 * the worker serves them. On a shared field phone, which is the device this
 * application was written for, that is the previous officer's register still
 * readable by whoever picks it up next.
 *
 * `purgeOfflineCaches` was written for this and documented as "call on sign-out
 * and on device revocation" — and then never called from anywhere. This is the
 * sign-out half. The revocation half needs the `trusted_devices` table, which
 * exists in the schema with a policy and no code; see HANDOFF.md §10.9.
 *
 * ## Why it is a client component now
 *
 * Caches live in the browser, so nothing the Server Action does can clear them.
 * The purge has to run here, before the form posts.
 *
 * It runs BEFORE the action, deliberately. The action redirects, and work
 * started in a handler that is about to navigate is work that may not finish.
 * Awaiting it first costs a few milliseconds on a button that is already
 * changing pages, and means the caches are gone whether or not the redirect
 * beats them.
 *
 * A failure to purge must not strand somebody signed in — being unable to sign
 * out is worse than a cache that outlives the session — so the sign-out
 * proceeds either way, and the catch says so rather than swallowing silently.
 */
export function SignOutButton({ inMenu = false }: { inMenu?: boolean } = {}) {
  async function handleSignOut() {
    clearActivityOnSignOut();
    try {
      await purgeOfflineCaches();
    } catch {
      /*
        Storage can refuse — a private window, a browser with site data
        blocked. Signing out still has to work.
      */
    }
    await signOut();
  }

  return (
    <form action={handleSignOut}>
      <button
        type="submit"
        className={
          inMenu
            ? "hover:bg-surface-sunken text-text flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left font-sans text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
            : "border-border-strong hover:bg-surface-sunken flex min-h-11 items-center rounded-lg border px-3 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
        }
      >
        {inMenu ? <Icon name="logout" className="text-text-subtle size-4.5" /> : null}
        Sign out
      </button>
    </form>
  );
}
