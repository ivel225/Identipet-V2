/**
 * The colour palette, in both schemes.
 *
 * Its own module, and deliberately free of any `react-native` import. The
 * palette is data — reading it should not require a platform to be present,
 * and `tests/palette.test.ts` checks these values as they are actually written
 * down rather than through a mock standing in for one.
 *
 * Values are the web app's, converted. `apps/web/src/app/globals.css` declares
 * everything in OKLCH; React Native's StyleSheet does not understand that
 * syntax, so each token here is the exact sRGB rendering of the same colour.
 * They are duplicated rather than shared because Tailwind CSS variables cannot
 * be consumed from a StyleSheet, and an abstraction over both would cost more
 * than it saves at this size. If they drift far enough to matter, the fix is a
 * token package that generates both, not a runtime shim.
 *
 * They were previously stock Tailwind slate and teal — close enough to look
 * deliberate in a screenshot and wrong in the two ways that matter. The web
 * palette carries a slate hue through every neutral including the raised
 * surface, which was `#ffffff` here; and the accents were a different teal
 * entirely, so the two halves of one municipal system did not agree on their
 * own brand colour.
 *
 * ## Both schemes, because the web has both
 *
 * There was no dark palette at all. Field personnel use this at doorsteps in
 * daylight and in a clinic back office at night, and a phone honouring the
 * system setting everywhere except the one app the office issued reads as an
 * unfinished product. The dark values are the web's dark theme, not a
 * mechanical inversion: an inverted palette gets the greys right and every
 * accent wrong, because a colour that carries on white is too dark to read on
 * near-black.
 */

/**
 * The two palettes, keyed by scheme.
 *
 * Contrast is inherited rather than re-derived: every pair here is one the
 * web's `pnpm check:contrast` already computes against WCAG AA in both themes.
 * Changing a value on one platform without the other is what silently drops a
 * label to 3.9:1.
 */
export const palettes = {
  light: {
    surface: "#f5f7fa",
    /** Not `#ffffff`. Nothing in this system is a pure neutral. */
    surfaceRaised: "#fcfdff",
    surfaceSunken: "#eceff3",

    /** A divider. Deliberately light — it is not a control boundary. */
    border: "#dce0e5",
    /** A control boundary, and it must clear 3:1 for WCAG 1.4.11. */
    borderStrong: "#838c95",

    text: "#18202b",
    textMuted: "#58616d",
    textSubtle: "#5f6772",

    primary: "#027369",
    primaryHover: "#006057",
    primaryFg: "#f6fefc",
    primarySoft: "#d4f5ef",

    success: "#12773d",
    successSoft: "#e0f7e5",
    warning: "#88570c",
    warningSoft: "#ffeed3",
    danger: "#b32e2f",
    dangerSoft: "#feebe9",
    info: "#2460b7",
    infoSoft: "#e8f1fe",
  },
  dark: {
    surface: "#0e131b",
    surfaceRaised: "#161c26",
    surfaceSunken: "#080c13",

    border: "#2b313a",
    borderStrong: "#68717e",

    text: "#e7ecf0",
    textMuted: "#a7afb7",
    textSubtle: "#858d96",

    /*
      Lighter and more saturated than the light theme's teal, not the same
      colour on a dark ground. `#027369` on `#161c26` is 1.6:1 — legible as a
      shape and unreadable as text.
    */
    primary: "#37d5c1",
    primaryHover: "#74e9d6",
    /** Dark ink ON the accent, which is now the lighter of the two. */
    primaryFg: "#001613",
    primarySoft: "#023933",

    success: "#69d98d",
    successSoft: "#12361e",
    warning: "#f3b94c",
    warningSoft: "#432a08",
    danger: "#f97770",
    dangerSoft: "#521d1b",
    info: "#80b3fd",
    infoSoft: "#183053",
  },
} as const;

export type Scheme = keyof typeof palettes;

/**
 * The token set every palette must provide.
 *
 * Keys come from the light palette so a token added there and forgotten in the
 * dark one is a compile error rather than a colour that renders as
 * `undefined` — which React Native draws as transparent, i.e. as a card with
 * no background at all. Values widen to `string`: `as const` gives each hex a
 * literal type, and a literal type would make the dark palette unassignable to
 * the light one purely because the colours differ, which is the entire point
 * of having two.
 */
export type Palette = Record<keyof (typeof palettes)["light"], string>;

/*
  Parity between the two, checked at compile time.

  A token present in one palette and missing from the other is a colour that
  arrives as `undefined`, which React Native draws as transparent rather than
  throwing — a card with no background, in one theme only, on one screen
  somebody eventually notices. This assignment costs nothing at runtime and
  turns that into a build error.
*/
const _paletteParity: Record<Scheme, Palette> = palettes;
void _paletteParity;
