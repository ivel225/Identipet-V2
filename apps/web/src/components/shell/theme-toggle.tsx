"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";

/**
 * Light / Dark / System, as three radio buttons in a segmented control.
 *
 * ## Why System is one of the three and not the absence of a choice
 *
 * Following the operating system was the behaviour before this control
 * existed, and it is the right default — somebody who dims their laptop at
 * dusk expects the register to follow. A two-state toggle would take that away
 * the first time anybody touched it, with no way back. So the preference has
 * three values and "system" is a value, not a gap.
 *
 * ## How the choice is applied
 *
 * `light` and `dark` stamp `data-theme` on `<html>`; `system` REMOVES the
 * attribute. That asymmetry is the whole design. With no attribute, the
 * `@media (prefers-color-scheme: dark)` rule in globals.css decides — which
 * means the page keeps following the operating system if it changes while the
 * tab is open, with no `matchMedia` listener to maintain. Stamping a resolved
 * value instead would freeze the theme at whatever the setting was on load.
 *
 * The first paint is handled elsewhere: an inline script in the document head
 * (see `src/app/layout.tsx`) stamps the stored choice before the browser
 * paints. Doing it here, in an effect, would show the wrong theme for a frame
 * on every navigation.
 */

export const THEME_STORAGE_KEY = "identipet-theme";

/** Static: this control is rendered once, in the header. */
const LEGEND_ID = "colour-theme-label";

export type ThemeChoice = "light" | "dark" | "system";

const CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

function isThemeChoice(value: string | null): value is ThemeChoice {
  return value === "light" || value === "dark" || value === "system";
}

/** Read the stored choice. `system` for anything unset or unrecognised. */
export function storedChoice(): ThemeChoice {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    return isThemeChoice(raw) ? raw : "system";
  } catch {
    // Private browsing, or site data blocked. Following the system is a fine
    // answer and is what the page already does with no attribute stamped.
    return "system";
  }
}

/**
 * Subscribers to the stored choice.
 *
 * `useSyncExternalStore` needs something to subscribe TO, and localStorage
 * emits nothing to the tab that wrote it — the `storage` event fires only in
 * OTHER tabs. So writes are announced here, and the `storage` event is listened
 * for as well, which makes a change in one tab move the control in the rest.
 */
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

/**
 * Put the choice on the document. No persistence, no notification.
 *
 * Separate from `apply` because the dev-remount repair below has to re-stamp
 * what is already stored, and persisting it again there would be a write for
 * no reason.
 */
function stamp(choice: ThemeChoice): void {
  const root = document.documentElement;

  if (choice === "system") {
    root.removeAttribute("data-theme");
  } else {
    root.dataset.theme = choice;
  }
}

export function apply(choice: ThemeChoice): void {
  stamp(choice);

  try {
    localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    /*
      The theme still changes; it just will not survive a reload. Refusing to
      apply it because it cannot be remembered would be the worse trade.
    */
  }

  for (const notify of listeners) notify();
}

export function ThemeToggle() {
  /*
    `useSyncExternalStore`, not an effect, and the same pattern the scan
    panel's NFC check uses.

    The stored choice lives in localStorage, which the server cannot see, so
    the server snapshot is `system` and the client resolves the real value on
    its first render — no cascading setState, and no frame where the wrong
    button reads as pressed. The VISIBLE theme is already right by then: the
    head script stamped it before paint.
  */
  const choice = useSyncExternalStore<ThemeChoice>(subscribe, storedChoice, () => "system");

  /*
    Re-stamp the attribute after React's development remount.

    Strict Mode remounts once to surface bugs, and on that remount React resets
    `<html>` to only the attributes it manages from JSX — clearing the one the
    head script set. The page then renders in the wrong theme in development
    only, which is the worst place for it: it looks like the feature is broken
    while production is fine.

    `useLayoutEffect`, not `useEffect`, so the repair lands before paint rather
    than as a visible flip. A no-op in production, where nothing clears it.
  */
  useLayoutEffect(() => {
    stamp(choice);
  }, [choice]);

  return (
    /*
      `role="radiogroup"` stated, not inferred.

      A <fieldset> full of radios is exposed as a plain `group`, which is the
      correct default for a fieldset and the wrong description of this: it is
      one choice among three, and a screen reader should say so. The name comes
      from `aria-labelledby` rather than the legend, because legend-names-
      fieldset is a fieldset-specific mapping and does not survive overriding
      the role.
    */
    <fieldset
      role="radiogroup"
      aria-labelledby={LEGEND_ID}
      className="border-border-strong flex items-center rounded-lg border p-0.5"
    >
      <legend id={LEGEND_ID} className="sr-only">
        Colour theme
      </legend>

      {CHOICES.map(({ value, label }) => {
        const active = choice === value;
        return (
          <label
            key={value}
            className={`has-[:focus-visible]:outline-ring relative flex min-h-9 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 ${
              active
                ? "bg-primary text-primary-fg"
                : "text-text-muted hover:bg-surface-sunken hover:text-text"
            }`}
          >
            {/*
              A real radio input, made invisible rather than removed — and
              stretched over the whole label rather than left at `sr-only`.

              Keeping the browser's own radio semantics means arrow-key
              navigation and the pressed state come for free, instead of being
              reimplemented on a styled div. But `sr-only` collapses the input
              to one clipped pixel UNDER its own label, so the label swallows
              every pointer event aimed at it: nothing could click the control
              directly, which is also exactly what the end-to-end test hit.

              `absolute inset-0 opacity-0` makes the input the hit target it
              already appears to be. The visible ring is drawn on the label via
              `has-[:focus-visible]`, since the input itself has nothing to
              show.
            */}
            <input
              type="radio"
              name="colour-theme"
              value={value}
              checked={active}
              onChange={() => apply(value)}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
            {label}
          </label>
        );
      })}
    </fieldset>
  );
}
