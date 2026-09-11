"use client";

import { useId, useLayoutEffect, useSyncExternalStore } from "react";
import { Icon, type Glyph } from "./icons";

/**
 * Light / Dark / System, as three radio buttons.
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
 * tab is open, with no `matchMedia` listener to maintain.
 *
 * The first paint is handled elsewhere: an inline script in the document head
 * (see `src/app/layout.tsx`) stamps the stored choice before the browser
 * paints.
 *
 * ## Two looks, one control
 *
 * `tiles` is the sidebar's Appearance panel on a desktop: an icon over each
 * label. `compact` is the phone's account menu: icons only, with the label
 * kept for screen readers and for the radio's accessible name. The control can
 * be on the page twice (one of them hidden by the breakpoint), so its ids and
 * its radio group name come from `useId` rather than a constant.
 */

export const THEME_STORAGE_KEY = "identipet-theme";

export type ThemeChoice = "light" | "dark" | "system";

const CHOICES: { value: ThemeChoice; label: string; glyph: Glyph }[] = [
  { value: "light", label: "Light", glyph: "sun" },
  { value: "dark", label: "Dark", glyph: "moon" },
  { value: "system", label: "System", glyph: "monitor" },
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
 * localStorage emits nothing to the tab that wrote it — the `storage` event
 * fires only in OTHER tabs. So writes are announced here, and the `storage`
 * event is listened for as well, which makes a change in one tab move the
 * control in the rest.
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

/** Put the choice on the document. No persistence, no notification. */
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

export function ThemeToggle({ variant = "compact" }: { variant?: "compact" | "tiles" }) {
  const id = useId();
  const legendId = `${id}-label`;

  /*
    `useSyncExternalStore`, not an effect. The stored choice lives in
    localStorage, which the server cannot see, so the server snapshot is
    `system` and the client resolves the real value on its first render.
  */
  const choice = useSyncExternalStore<ThemeChoice>(subscribe, storedChoice, () => "system");

  /*
    Re-stamp the attribute after React's development remount, which resets
    `<html>` to only the attributes React manages. `useLayoutEffect` so the
    repair lands before paint. A no-op in production.
  */
  useLayoutEffect(() => {
    stamp(choice);
  }, [choice]);

  const tiles = variant === "tiles";

  return (
    /*
      `role="radiogroup"` stated, not inferred: a <fieldset> of radios is
      exposed as a plain `group`, and this is one choice among three. The name
      comes from `aria-labelledby`, because legend-names-fieldset does not
      survive overriding the role.
    */
    <fieldset
      role="radiogroup"
      aria-labelledby={legendId}
      className={
        tiles
          ? "border-border-base bg-surface grid grid-cols-3 gap-1 rounded-xl border p-1"
          : "border-border-base bg-surface grid grid-cols-3 gap-1 rounded-full border p-1"
      }
    >
      <legend id={legendId} className="sr-only">
        Colour theme
      </legend>

      {CHOICES.map(({ value, label, glyph }) => {
        const active = choice === value;
        return (
          <label
            key={value}
            className={`has-[:focus-visible]:outline-ring relative flex cursor-pointer items-center justify-center transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 ${
              tiles
                ? "min-h-14 flex-col gap-1 rounded-lg text-[0.6875rem] font-medium"
                : "min-h-10 min-w-11 rounded-full px-2.5"
            } ${
              active
                ? "bg-primary-solid text-primary-fg"
                : "text-text-muted hover:bg-surface-sunken hover:text-text"
            }`}
          >
            {/*
              A real radio input, invisible and stretched over the whole label,
              so arrow-key navigation and the checked state come from the
              browser and the input is the hit target it appears to be. The
              ring is drawn on the label via `has-[:focus-visible]`.
            */}
            <input
              type="radio"
              name={`${id}-theme`}
              value={value}
              checked={active}
              onChange={() => apply(value)}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
            <Icon name={glyph} className="size-4" />
            <span className={tiles ? "" : "sr-only"}>{label}</span>
          </label>
        );
      })}
    </fieldset>
  );
}
