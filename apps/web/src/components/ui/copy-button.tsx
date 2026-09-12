"use client";

import { useEffect, useState } from "react";

/**
 * Copy a value nobody should have to retype.
 *
 * A tag ID is the obvious one: it is read off a chip, typed into a form, and
 * quoted in a message to whoever is holding the animal. Retyping
 * `CDO-000014` is where a digit gets dropped, and a dropped digit in an ID
 * that exists is worse than one that does not — it points at the wrong
 * animal.
 *
 * The copy is silent hardware, so it says so out loud: the label changes and
 * the change is announced, because a button that does nothing visible reads as
 * a button that did not work.
 */
export function CopyButton({
  value,
  label,
  className = "",
}: {
  value: string;
  /** What is being copied, for the button's accessible name. */
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      data-print="hide"
      aria-label={copied ? `${label} copied` : `Copy ${label}`}
      onClick={() => {
        /*
          `navigator.clipboard` needs a secure origin and can be refused
          outright. A failure leaves the label alone rather than claiming a
          copy that did not happen — the value is on screen and can still be
          selected by hand, which is what somebody will do next.
        */
        void navigator.clipboard
          ?.writeText(value)
          .then(() => setCopied(true))
          .catch(() => setCopied(false));
      }}
      className={`text-text-subtle hover:text-text hover:bg-surface-sunken inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors ${className}`}
    >
      {copied ? (
        <>
          <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4" fill="none">
            <path
              d="m5 13 4 4L19 7"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Copied
        </>
      ) : (
        <>
          <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4" fill="none">
            <path
              d="M9 9V6.5A1.5 1.5 0 0 1 10.5 5h7A1.5 1.5 0 0 1 19 6.5v7a1.5 1.5 0 0 1-1.5 1.5H15M6.5 9h7A1.5 1.5 0 0 1 15 10.5v7A1.5 1.5 0 0 1 13.5 19h-7A1.5 1.5 0 0 1 5 17.5v-7A1.5 1.5 0 0 1 6.5 9Z"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Copy
        </>
      )}
    </button>
  );
}
