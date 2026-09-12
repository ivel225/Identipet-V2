/**
 * Mobile design tokens.
 *
 * Colours live in `palette.ts`, which imports nothing — see the note there.
 * This module holds what depends on the platform, plus the scale tokens that
 * do not change with the lights.
 */

import { Platform } from "react-native";
import { palettes, type Palette, type Scheme } from "./palette";

export { palettes };
export type { Palette, Scheme };

/**
 * Everything that is not a colour, and so is the same in both schemes.
 *
 * Spacing, radius and type scale do not change with the lights.
 */
export const tokens = {
  space: (n: number) => n * 4,

  /**
   * Matches the web's 4 / 6 / 10 / 14 scale, plus `xl`, which is the corner the
   * web redesign gave a card (`rounded-2xl`). 10 is still the working default
   * for controls.
   */
  radius: { xs: 4, sm: 6, md: 10, lg: 14, xl: 16 },

  /**
   * The micro-label voice, shared with the web.
   *
   * `SectionLabel`, field labels and strip labels are one treatment there:
   * small, semibold, widely tracked, uppercase, in the subtle text colour.
   * Restating it here is what stops the two halves of the system looking like
   * two products — it is the single most recognisable thing about either
   * screen.
   */
  label: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 1.3,
    textTransform: "uppercase",
  },

  /**
   * Minimum one-handed touch target.
   *
   * Platform-dependent, and it used to be a flat 44 "matching the web app".
   * That is the iOS figure. Android's minimum is 48dp, and this app's only
   * real deployment target IS Android — Web NFC and the NFC dev build both
   * require it, so the field phones running this are Android phones.
   *
   * The web app's 44px is separately correct and is NOT what this should match:
   * the web target-size rule is WCAG's, which is a different standard with a
   * different number. Copying one platform's minimum to another because it is
   * tidy is how a control ends up 4dp too small for the thumb of somebody
   * holding a dog with their other hand.
   */
  touchTarget: Platform.OS === "ios" ? 44 : 48,
} as const;

/**
 * The light theme, as a plain object.
 *
 * Kept because a few things are read outside React — and because `touchTarget`
 * is asserted by `tests/theme.test.ts`, which mocks `react-native` down to
 * `Platform` alone and would break if this module reached for a hook. Anything
 * rendering should use `useTheme()` instead, so it follows the system setting.
 */
export const theme = {
  ...tokens,
  color: palettes.light,
} as const;

export type Theme = typeof tokens & { color: Palette; scheme: Scheme };
