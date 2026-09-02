/**
 * Mobile design tokens.
 *
 * Values are kept in step with the web app's CSS custom properties in
 * apps/web/src/app/globals.css. They are duplicated rather than shared because
 * the two platforms have genuinely different styling systems — Tailwind CSS
 * variables cannot be consumed by React Native's StyleSheet — and inventing an
 * abstraction over both would cost more than it saves at this size.
 *
 * If these drift far enough to matter, the fix is a design-token package that
 * generates both, not a runtime shim.
 */

import { Platform } from "react-native";
export const theme = {
  color: {
    surface: "#f8fafc",
    surfaceRaised: "#ffffff",
    surfaceSunken: "#f1f5f9",
    border: "#e2e8f0",
    borderStrong: "#cbd5e1",

    text: "#0f172a",
    textMuted: "#475569",
    textSubtle: "#64748b",

    primary: "#0f766e",
    primaryFg: "#ffffff",
    primarySoft: "#ccfbf1",

    success: "#15803d",
    successSoft: "#dcfce7",
    warning: "#b45309",
    warningSoft: "#fef3c7",
    danger: "#b91c1c",
    dangerSoft: "#fee2e2",
  },
  space: (n: number) => n * 4,
  radius: { sm: 8, md: 12, lg: 16 },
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
