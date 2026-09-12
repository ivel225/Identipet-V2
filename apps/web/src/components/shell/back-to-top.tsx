"use client";

import { useEffect, useState } from "react";
import { Icon } from "./icons";

/**
 * Back to the top of a long list.
 *
 * The registers page fifty rows at a time and the audit log is longer than
 * that, so the controls at the top — search, filters, the way up — are a long
 * thumb-drag away once somebody has read to the bottom. On a phone that drag
 * is the whole screen several times over.
 *
 * Appears only once there is something to go back to. A button that is always
 * there on a short page is a permanent piece of furniture earning nothing.
 */

/** Roughly one screen on a phone. Below this, the top is already in reach. */
const APPEARS_AFTER = 700;

export function BackToTop() {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    function onScroll() {
      setShown(window.scrollY > APPEARS_AFTER);
    }
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  if (!shown) return null;

  return (
    <button
      type="button"
      data-print="hide"
      data-testid="back-to-top"
      onClick={() => {
        /*
          Honours the motion preference rather than always smooth-scrolling.
          A page that flies past somebody who has asked for less motion is the
          exact complaint that setting exists to make.
        */
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
      }}
      aria-label="Back to top"
      /*
        Clear of the bottom bar on a phone — it is fixed over the foot of the
        viewport — and of the home-indicator inset beneath it. On a desktop
        there is no bar, so it sits where any floating control would.
      */
      className="border-border-strong bg-surface-raised text-text-muted hover:text-text hover:bg-surface-sunken shadow-lifted fixed right-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-40 grid size-11 place-items-center rounded-full border transition-colors lg:right-6 lg:bottom-6"
    >
      <Icon name="chevron-down" className="size-5 rotate-180" />
    </button>
  );
}
