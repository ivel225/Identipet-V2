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
 * surface, which was `#ffffff` here; and the accents were a different colour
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
    surface: "#f3f6fb",
    /** Not `#ffffff`. Nothing in this system is a pure neutral. */
    surfaceRaised: "#fcfdfe",
    surfaceSunken: "#e8edf5",

    /** A divider. Deliberately light — it is not a control boundary. */
    border: "#d9dee8",
    /** A control boundary, and it must clear 3:1 for WCAG 1.4.11. */
    borderStrong: "#7c8799",

    text: "#131a2b",
    textMuted: "#505869",
    textSubtle: "#586172",

    primary: "#295fd4",
    primaryHover: "#1c4dba",
    primaryFg: "#fafcff",
    primarySoft: "#e1ecff",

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
    surface: "#070b19",
    surfaceRaised: "#0e1526",
    surfaceSunken: "#172137",

    border: "#232d43",
    borderStrong: "#69758d",

    text: "#f0f4f9",
    textMuted: "#b6becc",
    textSubtle: "#9ca5b5",

    /*
      The solid accent a light label sits on, as on the web's buttons. The web
      draws link TEXT in a lighter blue on the dark ground; this app uses the
      accent as a fill, so it carries the solid shade here.
    */
    primary: "#2b63e0",
    primaryHover: "#1e52c6",
    /** Light ink on the solid accent — near-white, never pure white. */
    primaryFg: "#f8fafe",
    primarySoft: "#1a2b56",

    success: "#66da85",
    successSoft: "#0e371d",
    warning: "#fbba4a",
    warningSoft: "#452902",
    danger: "#fe7f78",
    dangerSoft: "#531b19",
    info: "#8bb9fd",
    infoSoft: "#163056",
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
