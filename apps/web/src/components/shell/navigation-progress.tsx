"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/** Quick page changes finish before this and show nothing, so nothing flickers. */
const SHOW_AFTER_MS = 150;

/** A navigation something else cancelled would otherwise leave the bar up for good. */
const MAX_VISIBLE_MS = 12_000;

/**
 * A thin bar across the top while the next page loads.
 *
 * Every route is rendered on the server per request, so a tap on a link used
 * to leave the old page sitting there, apparently ignoring it, until the new
 * one arrived — on a field connection, long enough to tap again.
 *
 * NOT a route-level `loading.tsx`. That was tried: it makes every page stream,
 * and a streamed response has already sent its 200 before the page can decide
 * the record does not exist, so a missing record stopped answering 404 and the
 * offline cache could keep an error page as a URL's copy. This watches the
 * click instead and changes nothing about how a page is sent.
 *
 * The bar belongs to the address it was started FROM, so it disappears by
 * itself the moment the address changes; the back button clears it, since a
 * return to that address would otherwise bring it back.
 */
export function NavigationProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const here = `${pathname}?${searchParams.toString()}`;

  const [pendingFrom, setPendingFrom] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    function clearTimer() {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
    }

    function onClick(event: MouseEvent) {
      /*
        No `defaultPrevented` test. Next's <Link> cancels the browser's own
        navigation in order to do its client-side one, so every in-app link
        click arrives prevented — the first version of this checked it and
        never showed at all. The listener runs in the capture phase, ahead of
        that, and a click cancelled for some other reason is covered by
        MAX_VISIBLE_MS.
      */
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;

      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) {
        return;
      }

      const from = `${window.location.pathname}?${new URLSearchParams(window.location.search).toString()}`;
      clearTimer();
      timer.current = window.setTimeout(() => {
        setPendingFrom(from);
        timer.current = window.setTimeout(() => setPendingFrom(null), MAX_VISIBLE_MS);
      }, SHOW_AFTER_MS);
    }

    function onPopState() {
      clearTimer();
      setPendingFrom(null);
    }

    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState);
    return () => {
      clearTimer();
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  if (pendingFrom !== here) return null;

  return (
    <div
      role="progressbar"
      aria-label="Loading the next page"
      data-testid="navigation-progress"
      data-print="hide"
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden"
    >
      <div className="bg-primary-solid h-full w-full origin-left animate-[identipet-progress_6s_cubic-bezier(0.16,1,0.3,1)_forwards]" />
    </div>
  );
}
